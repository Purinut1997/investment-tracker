import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { LedgerRequestError } from './ledger-request'

export const dividendInput = {
  dividendGrossAmount: z.number().nonnegative().optional(),
  dividendNetAmount: z.number().nonnegative().optional(),
  brokerReference: z.string().trim().max(120).optional(),
  allowPotentialDuplicate: z.boolean().optional(),
}
export const potentialDividendDuplicate = 'POTENTIAL_DIVIDEND_DUPLICATE'

type DividendAmounts = {
  quantity?: number
  pricePerUnit?: number
  fee: number
  taxWithheld: number
  dividendGrossAmount?: number
  dividendNetAmount?: number
  brokerReference?: string
}

export function dividendReceipt(input: DividendAmounts) {
  const { quantity, pricePerUnit, dividendGrossAmount, dividendNetAmount, fee, taxWithheld } = input
  const netOnly = dividendNetAmount !== undefined && dividendGrossAmount === undefined &&
    !(quantity && pricePerUnit)
  if (!netOnly && dividendGrossAmount === undefined && (!(quantity && quantity > 0) || !(pricePerUnit && pricePerUnit > 0))) {
    throw new LedgerRequestError('ระบุยอดปันผลก่อนหักหรือยอดสุทธิที่รับจริง', 400)
  }
  if (netOnly && (fee || taxWithheld)) {
    throw new LedgerRequestError('หากระบุภาษีหรือค่าธรรมเนียม ให้กรอกยอดก่อนหักด้วย', 400)
  }

  const gross = netOnly ? null : dividendGrossAmount ?? quantity! * pricePerUnit!
  const net = gross === null ? dividendNetAmount! : gross - fee - taxWithheld
  if (net < -1e-8 || !Number.isFinite(net) || (gross === 0 && !netOnly)) {
    throw new LedgerRequestError('ตรวจยอดปันผล ภาษี และค่าธรรมเนียมตามสลิป', 400)
  }
  if (!netOnly && dividendNetAmount !== undefined && Math.abs(dividendNetAmount - net) > 1e-8) {
    throw new LedgerRequestError('ยอดสุทธิไม่ตรงกับยอดก่อนหัก ภาษี และค่าธรรมเนียม', 400)
  }
  return {
    quantity: quantity ?? 0, pricePerUnit: pricePerUnit ?? 0, fee, taxWithheld,
    totalAmount: dividendNetAmount ?? Math.max(0, Number(net.toFixed(12))),
    dividendGrossAmount: gross === null ? null : Number(gross.toFixed(12)),
    dividendNetOnly: netOnly,
    brokerReference: input.brokerReference || null,
  }
}

const bangkokDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
})

export async function checkDividendDuplicate(tx: Prisma.TransactionClient, params: {
  accountId: string
  asset: { id: string; ticker: string; market: string }
  txnDate: Date
  receipt: ReturnType<typeof dividendReceipt>
  allowPotentialDuplicate?: boolean
  excludeId?: string
}) {
  const { accountId, asset, txnDate, receipt, excludeId } = params
  const start = new Date(bangkokDate.format(txnDate) + 'T00:00:00+07:00')
  const baseTicker = asset.ticker.replace(/\.BK$/i, '')
  const assetFilter: Prisma.TransactionWhereInput = asset.market === 'TH'
    ? { asset: { ticker: { in: [baseTicker, baseTicker + '.BK'] }, market: 'TH' } } : { assetId: asset.id }

  if (receipt.brokerReference) {
    const existing = await tx.transaction.findFirst({
      where: { ...assetFilter, accountId, txnType: 'DIVIDEND', brokerReference: receipt.brokerReference, id: { not: excludeId } },
      select: { id: true },
    })
    if (existing) throw new LedgerRequestError('เลขอ้างอิงนี้มีในบัญชีแล้ว', 409, 'DUPLICATE_DIVIDEND_REFERENCE')
  }
  if (params.allowPotentialDuplicate) return
  const existing = await tx.transaction.findFirst({
    where: {
      ...assetFilter, accountId, txnType: 'DIVIDEND', id: { not: excludeId },
      txnDate: { gte: start, lt: new Date(+start + 86_400_000) },
      totalAmount: { gte: Math.max(0, receipt.totalAmount - 0.00000001), lte: receipt.totalAmount + 0.00000001 },
      ...(receipt.brokerReference && { brokerReference: null }),
    },
    select: { id: true },
  })
  if (existing) throw new LedgerRequestError('พบปันผลยอดเดียวกันในบัญชี หุ้น และวันเดียวกัน กรุณาตรวจประวัติก่อนยืนยันว่าเป็นคนละรายการ', 409, potentialDividendDuplicate)
}
