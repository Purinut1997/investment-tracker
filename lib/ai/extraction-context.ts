import { prisma } from '@/lib/prisma'
import type {
  ExistingTxnSignature,
  ExtractionAccount,
  KnownAssetMeta,
} from './transaction-extraction'

export interface KnownExtractionAsset extends KnownAssetMeta {
  preferredAccountId: string | null
  preferredAccountName: string | null
}

export interface UserExtractionContext {
  accounts: ExtractionAccount[]
  knownAssets: KnownExtractionAsset[]
  knownAssetsByTicker: Record<string, KnownAssetMeta>
  preferredAccountByAssetKey: Record<string, string>
  existingSignatures: ExistingTxnSignature[]
  todayBangkok: {
    isoDate: string
    thaiBuddhistYear: number
    thaiShortYear: string
    yesterdayIsoDate: string
  }
}

const bangkokDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function computeBangkokToday() {
  const now = new Date()
  const isoDate = bangkokDateFmt.format(now)
  const yesterdayIsoDate = bangkokDateFmt.format(new Date(now.getTime() - 86_400_000))
  const gregorianYear = Number(isoDate.slice(0, 4))
  const thaiBuddhistYear = gregorianYear + 543
  const thaiShortYear = String(thaiBuddhistYear).slice(-2)
  return { isoDate, thaiBuddhistYear, thaiShortYear, yesterdayIsoDate }
}

function normalizeMarket(market?: string, currency?: string): KnownAssetMeta['market'] {
  const m = (market || '').toUpperCase()
  if (m === 'TH') return 'TH'
  if (m === 'CRYPTO') return 'CRYPTO'
  if (m === 'US') return 'US'
  return (currency || '').toUpperCase() === 'THB' ? 'TH' : 'US'
}

function normalizeAssetType(assetType?: string): KnownAssetMeta['assetType'] {
  const t = (assetType || '').toLowerCase()
  if (t === 'fund' || t === 'etf') return 'fund'
  if (t === 'crypto') return 'crypto'
  if (t === 'bond') return 'bond'
  if (t === 'gold') return 'gold'
  return 'stock'
}

function normalizeCurrency(currency?: string, market?: string): string {
  const c = (currency || '').toUpperCase()
  if (c === 'THB' || c === 'USD') return c
  return normalizeMarket(market) === 'TH' ? 'THB' : 'USD'
}

export async function loadUserExtractionContext(userId: string): Promise<UserExtractionContext> {
  const [accountsRaw, recentTxns] = await Promise.all([
    prisma.investmentAccount.findMany({
      where: { userId },
      select: { id: true, accountName: true, currency: true, accountType: true },
    }),
    prisma.transaction.findMany({
      where: { userId },
      take: 250,
      orderBy: { txnDate: 'desc' },
      include: {
        asset: {
          select: {
            ticker: true,
            assetName: true,
            market: true,
            assetType: true,
            currency: true,
          },
        },
        account: {
          select: {
            id: true,
            accountName: true,
            currency: true,
          },
        },
      },
    }),
  ])

  const accounts: ExtractionAccount[] = accountsRaw.map((a) => ({
    id: a.id,
    accountName: a.accountName,
    currency: a.currency,
    accountType: a.accountType,
  }))

  const accountById = new Map<string, ExtractionAccount>()
  for (const acc of accounts) {
    accountById.set(acc.id, acc)
  }

  // Track assets (txns are ordered newest-first, so first seen is latest)
  const assetOrder: string[] = []
  const assetMetaMap = new Map<string, KnownAssetMeta>()
  const preferredAccountByAssetKey: Record<string, string> = {}
  const fallbackAccountByAssetKey: Record<string, string> = {}
  const tickerMarkets = new Map<string, Set<string>>()
  const knownAssetsByTicker: Record<string, KnownAssetMeta> = {}
  const existingSignatures: ExistingTxnSignature[] = []

  for (const txn of recentTxns) {
    const asset = txn.asset
    if (!asset?.ticker) continue

    const ticker = asset.ticker.trim().toUpperCase()
    const market = normalizeMarket(asset.market, asset.currency)
    const assetType = normalizeAssetType(asset.assetType)
    const currency = normalizeCurrency(asset.currency, market)
    const baseTicker = market === 'TH' ? ticker.replace(/\.BK$/i, '') : ticker
    const assetKey = `${ticker}_${market}`

    existingSignatures.push({
      id: txn.id,
      ticker,
      market,
      txnType: txn.txnType,
      bangkokDate: bangkokDateFmt.format(new Date(txn.txnDate)),
      totalAmount: Number(txn.totalAmount || 0),
      brokerReference: txn.brokerReference ?? null,
    })

    if (!assetMetaMap.has(assetKey)) {
      const meta: KnownAssetMeta = {
        ticker,
        assetName: asset.assetName?.trim() || ticker,
        market,
        assetType,
        currency,
      }
      assetMetaMap.set(assetKey, meta)
      assetOrder.push(assetKey)

      if (!knownAssetsByTicker[ticker]) knownAssetsByTicker[ticker] = meta
      if (market === 'TH' && !knownAssetsByTicker[baseTicker]) {
        knownAssetsByTicker[baseTicker] = meta
      }
    }

    if (!tickerMarkets.has(baseTicker)) tickerMarkets.set(baseTicker, new Set())
    tickerMarkets.get(baseTicker)!.add(market)

    const accId = txn.accountId
    const acc = accountById.get(accId)
    if (acc && acc.currency.toUpperCase() === currency) {
      if (!fallbackAccountByAssetKey[assetKey]) fallbackAccountByAssetKey[assetKey] = accId
      if (
        !preferredAccountByAssetKey[assetKey] &&
        (txn.txnType === 'BUY' || txn.txnType === 'DIVIDEND')
      ) {
        preferredAccountByAssetKey[assetKey] = accId
      }
    }
  }

  // Merge fallback accounts & unambiguous ticker-only keys
  const resolvedPreferredByAssetKey: Record<string, string> = {}
  for (const key of assetOrder) {
    const accId = preferredAccountByAssetKey[key] || fallbackAccountByAssetKey[key]
    if (!accId) continue
    resolvedPreferredByAssetKey[key] = accId

    const meta = assetMetaMap.get(key)!
    const baseTicker = meta.market === 'TH' ? meta.ticker.replace(/\.BK$/i, '') : meta.ticker
    if (tickerMarkets.get(baseTicker)?.size === 1) {
      if (!resolvedPreferredByAssetKey[meta.ticker]) {
        resolvedPreferredByAssetKey[meta.ticker] = accId
      }
      if (meta.market === 'TH' && !resolvedPreferredByAssetKey[baseTicker]) {
        resolvedPreferredByAssetKey[baseTicker] = accId
      }
    }
  }

  const knownAssets: KnownExtractionAsset[] = assetOrder.slice(0, 60).map((key) => {
    const meta = assetMetaMap.get(key)!
    const prefId = resolvedPreferredByAssetKey[key] ?? null
    const prefName = prefId ? accountById.get(prefId)?.accountName ?? null : null
    return {
      ...meta,
      preferredAccountId: prefId,
      preferredAccountName: prefName,
    }
  })

  return {
    accounts,
    knownAssets,
    knownAssetsByTicker,
    preferredAccountByAssetKey: resolvedPreferredByAssetKey,
    existingSignatures,
    todayBangkok: computeBangkokToday(),
  }
}

export function formatExtractionContextForPrompt(ctx: UserExtractionContext): string {
  const { isoDate, thaiBuddhistYear, thaiShortYear, yesterdayIsoDate } = ctx.todayBangkok

  const accountsBlock =
    ctx.accounts.length > 0
      ? ctx.accounts
          .map(
            (a) =>
              `- "${a.accountName}" (สกุลเงิน: ${a.currency}, ประเภท: ${a.accountType})`
          )
          .join('\n')
      : '- ผู้ใช้ยังไม่มีบัญชีที่บันทึกไว้ในระบบ (สามารถแนะนำชื่อบัญชีจากสลิปได้ เช่น Dime! USD, Dime! Save, InnovestX)'

  const assetsBlock =
    ctx.knownAssets.length > 0
      ? ctx.knownAssets
          .slice(0, 40)
          .map(
            (a) =>
              `- ${a.ticker} (${a.assetName}) | ${a.market}/${a.currency}${
                a.preferredAccountName ? ` | บัญชีหลัก: ${a.preferredAccountName}` : ''
              }`
          )
          .join('\n')
      : '- ยังไม่มีรายการสินทรัพย์ในพอร์ต'

  return [
    `วันปัจจุบันตามเวลาประเทศไทย (Asia/Bangkok): ${isoDate} (พ.ศ. ${thaiBuddhistYear} / ปีสั้น ${thaiShortYear}), เมื่อวาน = ${yesterdayIsoDate}`,
    '',
    'รายชื่อบัญชีลงทุนของผู้ใช้:',
    accountsBlock,
    '',
    'สินทรัพย์ที่ผู้ใช้ถือหรือเคยทำรายการในพอร์ต (ใช้ช่วยจับคู่ชื่อไทย/ชื่อย่อและบัญชีหลัก):',
    assetsBlock,
  ].join('\n')
}
