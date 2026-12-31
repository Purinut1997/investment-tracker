export type DividendMarket = 'US' | 'TH' | 'CRYPTO'
export type DividendAssetType = 'stock' | 'fund' | 'crypto' | 'bond' | 'gold'

export interface PortfolioDividendStock {
  assetId: string
  ticker: string
  assetName: string
  market: DividendMarket
  assetType: DividendAssetType
  currency: string
  quantity: number
  preferredAccountId: string
}

export interface TaxRatePreset {
  label: string
  shortLabel: string
  rate: number
}

interface AccountLike {
  id: string
  accountName: string
  currency: string
}

interface HoldingLike {
  assetId?: string
  ticker?: string
  assetName?: string
  market?: string
  assetType?: string
  currency?: string
  quantity?: number
  currentValueBase?: number
}

interface TxnLike {
  assetId?: string
  accountId?: string
  txnType?: string
  asset?: {
    id?: string
    ticker?: string
    assetName?: string
    market?: string
    assetType?: string
    currency?: string
  } | null
  account?: {
    id?: string
    currency?: string
  } | null
}

function normalizeMarket(market?: string, currency?: string): DividendMarket {
  const m = (market || '').toUpperCase()
  if (m === 'TH') return 'TH'
  if (m === 'CRYPTO') return 'CRYPTO'
  if (m === 'US') return 'US'
  return (currency || '').toUpperCase() === 'THB' ? 'TH' : 'US'
}

function normalizeAssetType(assetType?: string): DividendAssetType {
  const t = (assetType || '').toLowerCase()
  if (t === 'fund' || t === 'etf') return 'fund'
  if (t === 'bond') return 'bond'
  if (t === 'gold') return 'gold'
  if (t === 'crypto') return 'crypto'
  return 'stock'
}

function isDividendEligibleAssetType(assetType?: string): boolean {
  const t = normalizeAssetType(assetType)
  return t !== 'gold' && t !== 'crypto'
}

function normalizeCurrency(currency?: string, market?: string): string {
  const c = (currency || '').toUpperCase()
  if (c === 'THB' || c === 'USD') return c
  return normalizeMarket(market) === 'TH' ? 'THB' : 'USD'
}

export function extractPortfolioDividendStocks(
  holdingsData: { holdings?: HoldingLike[]; txns?: TxnLike[] } | null | undefined,
  accounts: AccountLike[]
): { activeStocks: PortfolioDividendStock[]; pastStocks: PortfolioDividendStock[] } {
  const accountById = new Map<string, AccountLike>()
  const firstAccountByCurrency = new Map<string, string>()

  for (const acc of accounts) {
    accountById.set(acc.id, acc)
    const curr = (acc.currency || '').toUpperCase()
    if (curr && !firstAccountByCurrency.has(curr)) {
      firstAccountByCurrency.set(curr, acc.id)
    }
  }

  const holdings = Array.isArray(holdingsData?.holdings) ? holdingsData!.holdings! : []
  const txns = Array.isArray(holdingsData?.txns) ? holdingsData!.txns! : []

  // Track latest matching account per assetId, preferring BUY / DIVIDEND txns
  const latestAnyAccount = new Map<string, string>()
  const latestPreferredAccount = new Map<string, string>()
  const assetMetaFromTxns = new Map<
    string,
    { ticker: string; assetName: string; market: DividendMarket; assetType: DividendAssetType; currency: string }
  >()

  for (const txn of txns) {
    const assetId = txn.assetId || txn.asset?.id
    if (!assetId) continue

    const asset = txn.asset
    const market = normalizeMarket(asset?.market, asset?.currency)
    const assetType = normalizeAssetType(asset?.assetType)
    const currency = normalizeCurrency(asset?.currency, market)

    if (asset?.ticker && !assetMetaFromTxns.has(assetId)) {
      assetMetaFromTxns.set(assetId, {
        ticker: asset.ticker.trim().toUpperCase(),
        assetName: asset.assetName?.trim() || asset.ticker.trim().toUpperCase(),
        market,
        assetType,
        currency,
      })
    }

    const accId = txn.accountId || txn.account?.id
    if (!accId) continue
    const acc = accountById.get(accId)
    if (!acc || (acc.currency || '').toUpperCase() !== currency) continue

    latestAnyAccount.set(assetId, accId)
    const txnType = (txn.txnType || '').toUpperCase()
    if (txnType === 'BUY' || txnType === 'DIVIDEND') {
      latestPreferredAccount.set(assetId, accId)
    }
  }

  const resolvePreferredAccount = (assetId: string, currency: string): string => {
    return (
      latestPreferredAccount.get(assetId) ||
      latestAnyAccount.get(assetId) ||
      firstAccountByCurrency.get(currency) ||
      ''
    )
  }

  const activeIds = new Set<string>()
  const activeStocks: PortfolioDividendStock[] = holdings
    .filter((h) => {
      if (!h.assetId || !h.ticker) return false
      if (!(Number(h.quantity) > 0.000001)) return false
      if (!isDividendEligibleAssetType(h.assetType)) return false
      return true
    })
    .slice()
    .sort((a, b) => (Number(b.currentValueBase) || 0) - (Number(a.currentValueBase) || 0))
    .map((h) => {
      const assetId = h.assetId!
      activeIds.add(assetId)
      const market = normalizeMarket(h.market, h.currency)
      const assetType = normalizeAssetType(h.assetType)
      const currency = normalizeCurrency(h.currency, market)
      return {
        assetId,
        ticker: h.ticker!.trim().toUpperCase(),
        assetName: h.assetName?.trim() || h.ticker!.trim().toUpperCase(),
        market,
        assetType,
        currency,
        quantity: Number(h.quantity) || 0,
        preferredAccountId: resolvePreferredAccount(assetId, currency),
      }
    })

  const pastStocks: PortfolioDividendStock[] = []
  const seenPast = new Set<string>()

  for (const [assetId, meta] of assetMetaFromTxns.entries()) {
    if (activeIds.has(assetId) || seenPast.has(assetId)) continue
    if (!isDividendEligibleAssetType(meta.assetType)) continue
    seenPast.add(assetId)
    pastStocks.push({
      assetId,
      ticker: meta.ticker,
      assetName: meta.assetName,
      market: meta.market,
      assetType: meta.assetType,
      currency: meta.currency,
      quantity: 0,
      preferredAccountId: resolvePreferredAccount(assetId, meta.currency),
    })
  }

  return { activeStocks, pastStocks }
}

export function getDividendTaxPresets(market: string): TaxRatePreset[] {
  const m = (market || '').toUpperCase()
  if (m === 'US') {
    return [
      { label: '15% (W-8BEN)', shortLabel: '15%', rate: 0.15 },
      { label: '30%', shortLabel: '30%', rate: 0.3 },
      { label: '0%', shortLabel: '0%', rate: 0 },
    ]
  }
  if (m === 'TH') {
    return [
      { label: '10%', shortLabel: '10%', rate: 0.1 },
      { label: '0% (ยกเว้น)', shortLabel: '0%', rate: 0 },
    ]
  }
  return [{ label: '0%', shortLabel: '0%', rate: 0 }]
}

export function computeTaxFromGross(gross: number, rate: number): number {
  if (!Number.isFinite(gross) || !Number.isFinite(rate)) return 0
  return gross > 0 && rate >= 0 ? Number((gross * rate).toFixed(2)) : 0
}

export function computeGrossAndTaxFromNet(
  net: number,
  rate: number
): { gross: number; tax: number } {
  if (!Number.isFinite(net) || net <= 0) return { gross: 0, tax: 0 }
  if (!Number.isFinite(rate) || rate <= 0 || rate >= 1) {
    return { gross: Number(Math.max(0, net).toFixed(2)), tax: 0 }
  }
  const gross = Number((net / (1 - rate)).toFixed(2))
  const tax = Number((gross - net).toFixed(2))
  return { gross, tax }
}

export interface DividendPreviewInput {
  mode: 'gross' | 'net' | 'perShare'
  amount: number
  taxWithheld: number
  fee: number
  quantity: number
  pricePerUnit: number
  heldShares: number
}

export interface DividendPreviewResult {
  gross: number | null
  tax: number
  fee: number
  net: number
  effectiveTaxRatePercent: number | null
  impliedPerShare: number | null
}

export function computeDividendPreview(input: DividendPreviewInput): DividendPreviewResult {
  const safeAmount = Number.isFinite(input.amount) && input.amount > 0 ? input.amount : 0
  const safeTax = Number.isFinite(input.taxWithheld) && input.taxWithheld > 0 ? input.taxWithheld : 0
  const safeFee = Number.isFinite(input.fee) && input.fee > 0 ? input.fee : 0
  const safeQty = Number.isFinite(input.quantity) && input.quantity > 0 ? input.quantity : 0
  const safePrice = Number.isFinite(input.pricePerUnit) && input.pricePerUnit > 0 ? input.pricePerUnit : 0
  const safeHeld = Number.isFinite(input.heldShares) && input.heldShares > 0 ? input.heldShares : 0

  if (input.mode === 'net') {
    const net = Number(safeAmount.toFixed(2))
    return {
      gross: null,
      tax: 0,
      fee: 0,
      net,
      effectiveTaxRatePercent: null,
      impliedPerShare: safeAmount > 0 && safeHeld > 0 ? safeAmount / safeHeld : null,
    }
  }

  const gross = input.mode === 'perShare' ? safeQty * safePrice : safeAmount
  const net = Number((gross - safeTax - safeFee).toFixed(2))
  const effectiveTaxRatePercent = gross > 0 && safeTax > 0 ? Number(((safeTax / gross) * 100).toFixed(1)) : null
  const impliedPerShare = gross > 0 && safeHeld > 0 ? gross / safeHeld : null

  return {
    gross: Number(gross.toFixed(2)),
    tax: safeTax,
    fee: safeFee,
    net,
    effectiveTaxRatePercent,
    impliedPerShare,
  }
}
