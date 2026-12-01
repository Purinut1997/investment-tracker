import { checkDividendDuplicate, dividendInput, dividendReceipt } from '@/lib/analytics/dividend-receipts'
import { applyLedgerCash, isCoveredByConfirmedCash, latestConfirmedCash } from '@/lib/analytics/transaction-ledger'
import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { invalidateUserHoldingsCache } from '@/lib/analytics/holdings'
import { getTransactionCashDelta, getTransactionNetAmount } from '@/lib/analytics/cash-ledger'

const payload = z.object({
  accountId: z.string().optional(),
  usdAccountId: z.string().optional(),
  thbAccountId: z.string().optional(),
  autoRoute: z.boolean().default(true),
  allowPotentialDuplicate: z.boolean().optional(),
  rows: z.array(z.unknown()).min(1),
})

const decimal = z.union([z.string().trim().regex(/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i).transform(Number), z.number()]).pipe(z.number().nonnegative())
const rowSchema = z.object({
  txnDate: z.string().trim().min(1),
  txnType: z.string().trim().toUpperCase().pipe(z.enum(['BUY', 'SELL', 'DIVIDEND', 'DEPOSIT', 'WITHDRAW', 'FEE'])),
  ticker: z.string().trim().toUpperCase().min(1),
  market: z.string().trim().toUpperCase().optional(),
  quantity: decimal.optional(),
  pricePerUnit: decimal.optional(),
  dividendGrossAmount: decimal.optional(),
  dividendNetAmount: decimal.optional(),
  brokerReference: z.string().trim().max(120).optional(),
  fee: decimal.optional().default(0),
  taxWithheld: decimal.optional().default(0),
  note: z.string().optional(),
})

async function importRow(userId: string, settings: z.infer<typeof payload>, row: z.infer<typeof rowSchema>, txnDate: Date, occurrence: number) {
  const market = row.market === 'TH' || row.ticker.endsWith('.BK') ? 'TH' : 'US'
  const currency = market === 'TH' ? 'THB' : 'USD'
  const specifiedAccount = settings.autoRoute
    ? (currency === 'USD' ? settings.usdAccountId : settings.thbAccountId)
    : settings.accountId
  const { txnType, quantity, pricePerUnit, fee, taxWithheld } = row
  const dividend = txnType === 'DIVIDEND' ? dividendReceipt(row) : null
  const totalAmount = dividend?.totalAmount ?? getTransactionNetAmount(txnType, quantity!, pricePerUnit!, fee, taxWithheld)
  if (!Number.isFinite(totalAmount)) throw new Error('ยอดรายการไม่ถูกต้อง')

  // Serializable isolation keeps simultaneous retries from creating the same row twice.
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async tx => {
        let account = await tx.investmentAccount.findFirst({
          where: { userId, currency, ...(specifiedAccount ? { id: specifiedAccount } : {}) },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        })
        if (!account) {
          if (specifiedAccount || !settings.autoRoute || currency !== 'USD') {
            throw new Error(`เลือกบัญชีลงทุนสกุล ${currency} ที่ตรงกับไฟล์`)
          }
          account = await tx.investmentAccount.create({
            data: { userId, accountName: 'Dime! USD', accountType: 'brokerage', currency, cashBalance: 0 },
          })
        }

        const ticker = market === 'TH' ? row.ticker.replace(/\.BK$/, '') : row.ticker
        const sameMarketTickers = market === 'TH' ? [ticker, ticker + '.BK'] : [ticker]
        const matchingCount = await tx.transaction.count({
          where: {
            userId, accountId: account.id, asset: { ticker: { in: sameMarketTickers }, market },
            txnType, txnDate, quantity: dividend?.quantity ?? quantity, pricePerUnit: dividend?.pricePerUnit ?? pricePerUnit, fee, taxWithheld, totalAmount,
            ...(dividend?.brokerReference && { brokerReference: dividend.brokerReference }),
          },
        })
        if (matchingCount >= occurrence) return null

        const asset = await tx.asset.findFirst({ where: { ticker: { in: sameMarketTickers }, market }, orderBy: { ticker: 'asc' } })
          ?? await tx.asset.create({ data: { ticker, assetName: ticker, assetType: 'stock', market, currency } })
        if (asset.currency !== currency) throw new Error(`ตรวจสกุลเงินของ ${ticker} ก่อนนำเข้า`)

        if (dividend) {
          try {
            await checkDividendDuplicate(tx, { accountId: account.id, asset, txnDate,
              receipt: dividend, allowPotentialDuplicate: settings.allowPotentialDuplicate })
          } catch (error) {
            if (error instanceof Error && 'code' in error && error.code === 'DUPLICATE_DIVIDEND_REFERENCE') return null
            throw error
          }
        }
        const sync = !isCoveredByConfirmedCash(await latestConfirmedCash(tx, account.id), txnDate)
        const delta = sync ? getTransactionCashDelta(txnType, totalAmount) : 0
        await tx.transaction.create({
          data: { userId, accountId: account.id, assetId: asset.id, txnDate, txnType, quantity: quantity ?? 0, pricePerUnit: pricePerUnit ?? 0,
            fee, taxWithheld, totalAmount, ...(dividend ?? {}), cashDeltaApplied: delta, cashSyncEnabled: sync, note: row.note, source: 'csv_import' },
        })
        await applyLedgerCash(tx, account.id, delta)
        return { currency, coveredByCashSnapshot: !sync }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    } catch (error) {
      if (attempt < 2 && error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' || error.code === 'P2002')) continue
      throw error
    }
  }
}

export async function POST(req: NextRequest) {
  const userId = (await auth())?.user?.id
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const input = payload.safeParse(await req.json().catch(() => null))
  if (!input.success) return NextResponse.json({ error: 'ไม่พบรายการข้อมูลในไฟล์หรือข้อมูลนำเข้าไม่ถูกต้อง' }, { status: 400 })
  const settings = input.data
  try {
    if (!await prisma.investmentAccount.findFirst({ where: { userId }, select: { id: true } })) {
      return NextResponse.json({ error: 'ไม่พบบัญชีลงทุนในระบบ กรุณาสร้างบัญชีก่อนนำเข้า' }, { status: 400 })
    }
    const results = { imported: 0, skipped: 0, usdCount: 0, thbCount: 0, coveredByCashSnapshotCount: 0, errors: [] as string[] }
    const occurrences = new Map<string, number>()
    for (const [index, raw] of settings.rows.entries()) {
      const row = rowSchema.safeParse(raw)
      const rawDate = row.success ? row.data.txnDate : ''
      const txnDate = new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(rawDate) ? rawDate + 'Z' : rawDate)
      if (!row.success || !txnDate || !Number.isFinite(txnDate.getTime()) ||
          (row.data.market && !['TH', 'US'].includes(row.data.market)) ||
          (row.data.txnType !== 'DIVIDEND' && (!row.data.quantity || row.data.pricePerUnit === undefined))) {
        results.errors.push(`แถวที่ ${index + 1}: ตรวจวันที่ ตลาด ประเภทธุรกรรม จำนวน ราคา และค่าธรรมเนียม`)
        continue
      }
      const { ticker, market, txnType, quantity, pricePerUnit, fee, taxWithheld } = row.data
      const key = JSON.stringify([ticker.replace(/\.BK$/, ''), market === 'TH' || ticker.endsWith('.BK'), txnType,
        +txnDate, quantity, pricePerUnit, fee, taxWithheld, row.data.dividendGrossAmount, row.data.dividendNetAmount, row.data.brokerReference])
      const occurrence = (occurrences.get(key) ?? 0) + 1
      occurrences.set(key, occurrence)
      try {
        const imported = await importRow(userId, settings, row.data, txnDate, occurrence)
        if (!imported) results.skipped++
        else {
          results.imported++
          if (imported.coveredByCashSnapshot) results.coveredByCashSnapshotCount++
          if (imported.currency === 'USD') results.usdCount++
          else results.thbCount++
        }
      } catch (error) {
        const message = error instanceof Error && !(error instanceof Prisma.PrismaClientKnownRequestError)
          ? error.message : 'บันทึกไม่สำเร็จ กรุณาลองนำเข้าอีกครั้ง'
        results.errors.push(`แถวที่ ${index + 1}: ${message}`)
      }
    }
    if (results.imported) invalidateUserHoldingsCache(userId)
    return NextResponse.json(results)
  } catch (error) {
    console.error('[import-csv]', error)
    return NextResponse.json({ error: 'เกิดข้อผิดพลาดภายในระบบ' }, { status: 500 })
  }
}
