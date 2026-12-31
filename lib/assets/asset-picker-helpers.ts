export type PickerMarket = 'US' | 'TH' | 'CRYPTO'
export type PickerAssetType = 'stock' | 'fund' | 'crypto' | 'bond' | 'gold'

export interface AssetPickerOption {
  ticker: string
  assetName: string
  market: PickerMarket
  assetType: PickerAssetType
  currency: string
  source: 'portfolio' | 'past' | 'system' | 'market'
  quantity?: number
  preferredAccountId?: string
  exchange?: string
}

export interface SystemAssetRow {
  ticker: string
  assetName: string
  market: string
  assetType: string
  currency: string
}

const UNSUPPORTED_QUOTE_TYPES = new Set(['OPTION', 'FUTURE', 'INDEX', 'CURRENCY'])

function normalizeMarket(market?: string, currency?: string): PickerMarket {
  const m = (market || '').toUpperCase()
  if (m === 'TH') return 'TH'
  if (m === 'CRYPTO') return 'CRYPTO'
  if (m === 'US') return 'US'
  return (currency || '').toUpperCase() === 'THB' ? 'TH' : 'US'
}

function normalizeAssetType(assetType?: string): PickerAssetType {
  const t = (assetType || '').toLowerCase()
  if (t === 'fund' || t === 'etf' || t === 'mutualfund') return 'fund'
  if (t === 'crypto' || t === 'cryptocurrency') return 'crypto'
  if (t === 'bond') return 'bond'
  if (t === 'gold') return 'gold'
  return 'stock'
}

function normalizeCurrency(currency?: string, market?: PickerMarket): string {
  const c = (currency || '').toUpperCase()
  if (c === 'THB' || c === 'USD') return c
  return market === 'TH' ? 'THB' : 'USD'
}

function dedupeKey(ticker: string, market: PickerMarket): string {
  const upper = ticker.trim().toUpperCase()
  const base = market === 'TH' ? upper.replace(/\.BK$/i, '') : upper
  return `${base}_${market}`
}

export function normalizeYahooQuoteToOption(quote: any): AssetPickerOption | null {
  if (!quote || typeof quote.symbol !== 'string') return null
  const rawSymbol = quote.symbol.trim().toUpperCase()
  if (!rawSymbol) return null

  const quoteType = String(quote.quoteType || '').toUpperCase()
  if (quoteType && UNSUPPORTED_QUOTE_TYPES.has(quoteType)) return null

  const rawName = String(quote.shortname || quote.longname || '').trim()
  if (!rawName) return null

  const exchange = typeof quote.exchange === 'string' ? quote.exchange.trim() : undefined

  if (quoteType === 'CRYPTOCURRENCY') {
    const cleanTicker = rawSymbol.replace(/-USD$/i, '')
    if (!cleanTicker) return null
    return {
      ticker: cleanTicker,
      assetName: rawName,
      market: 'CRYPTO',
      assetType: 'crypto',
      currency: 'USD',
      source: 'market',
      exchange,
    }
  }

  const isThai = rawSymbol.endsWith('.BK') || exchange === 'SET'
  const cleanTicker = isThai ? rawSymbol.replace(/\.BK$/i, '') : rawSymbol
  const assetType: PickerAssetType =
    quoteType === 'ETF' || quoteType === 'MUTUALFUND' ? 'fund' : 'stock'

  return {
    ticker: cleanTicker,
    assetName: rawName,
    market: isThai ? 'TH' : 'US',
    assetType,
    currency: isThai ? 'THB' : 'USD',
    source: 'market',
    exchange,
  }
}

export interface BuildAssetPickerGroupsParams {
  query: string
  preferredMarket?: PickerMarket
  dividendOnly?: boolean
  portfolioItems: AssetPickerOption[]
  systemAssets: SystemAssetRow[]
  liveSuggestions?: AssetPickerOption[]
}

export interface AssetPickerGroups {
  portfolio: AssetPickerOption[]
  system: AssetPickerOption[]
  market: AssetPickerOption[]
  flatList: AssetPickerOption[]
  hasExactMatch: boolean
}

export function buildAssetPickerGroups({
  query,
  preferredMarket,
  dividendOnly = false,
  portfolioItems,
  systemAssets,
  liveSuggestions = [],
}: BuildAssetPickerGroupsParams): AssetPickerGroups {
  const q = query.trim().toLowerCase()
  const qUpper = query.trim().toUpperCase()
  const seen = new Set<string>()

  const matchesQuery = (item: Pick<AssetPickerOption, 'ticker' | 'assetName' | 'market'>) => {
    if (!q) return true
    const tickerLower = item.ticker.toLowerCase()
    const baseLower =
      item.market === 'TH' ? tickerLower.replace(/\.bk$/i, '') : tickerLower
    return (
      tickerLower.includes(q) ||
      baseLower.includes(q) ||
      item.assetName.toLowerCase().includes(q)
    )
  }

  const allowedByDividend = (assetType: PickerAssetType) => {
    if (!dividendOnly || q.length > 0) return true
    return assetType !== 'gold' && assetType !== 'crypto'
  }

  const rankItems = (items: AssetPickerOption[]): AssetPickerOption[] => {
    if (!q && !preferredMarket) return items
    return items
      .map((item, idx) => {
        const tickerUpper = item.ticker.toUpperCase()
        const baseUpper =
          item.market === 'TH' ? tickerUpper.replace(/\.BK$/i, '') : tickerUpper
        let score = 0
        if (q) {
          if (tickerUpper === qUpper || baseUpper === qUpper) score += 100
          else if (tickerUpper.startsWith(qUpper) || baseUpper.startsWith(qUpper)) score += 50
        }
        if (preferredMarket && item.market === preferredMarket) score += 10
        return { item, score, idx }
      })
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
      .map((entry) => entry.item)
  }

  // 1. Portfolio items (highest priority: active + past)
  const portfolioCandidates: AssetPickerOption[] = []
  for (const item of portfolioItems) {
    if (!item.ticker) continue
    if (!allowedByDividend(item.assetType)) continue
    const key = dedupeKey(item.ticker, item.market)
    if (seen.has(key)) continue
    seen.add(key)
    if (matchesQuery(item)) {
      portfolioCandidates.push(item)
    }
  }
  const portfolio = rankItems(portfolioCandidates)

  // 2. System assets (from prisma.asset)
  const systemCandidates: AssetPickerOption[] = []
  for (const row of systemAssets) {
    if (!row.ticker) continue
    const market = normalizeMarket(row.market, row.currency)
    const assetType = normalizeAssetType(row.assetType)
    if (!allowedByDividend(assetType)) continue
    const key = dedupeKey(row.ticker, market)
    if (seen.has(key)) continue
    seen.add(key)
    const opt: AssetPickerOption = {
      ticker: row.ticker.trim().toUpperCase(),
      assetName: row.assetName?.trim() || row.ticker.trim().toUpperCase(),
      market,
      assetType,
      currency: normalizeCurrency(row.currency, market),
      source: 'system',
    }
    if (matchesQuery(opt)) {
      systemCandidates.push(opt)
    }
  }
  const systemRanked = rankItems(systemCandidates)
  const system = systemRanked.slice(0, q ? 30 : 20)

  // 3. Live market search suggestions
  const marketCandidates: AssetPickerOption[] = []
  for (const item of liveSuggestions) {
    if (!item.ticker) continue
    if (!allowedByDividend(item.assetType)) continue
    const key = dedupeKey(item.ticker, item.market)
    if (seen.has(key)) continue
    seen.add(key)
    if (matchesQuery(item)) {
      marketCandidates.push(item)
    }
  }
  const market = rankItems(marketCandidates)

  const flatList = [...portfolio, ...system, ...market]
  const hasExactMatch =
    qUpper.length > 0 &&
    flatList.some((item) => {
      const t = item.ticker.toUpperCase()
      const base = item.market === 'TH' ? t.replace(/\.BK$/i, '') : t
      return t === qUpper || base === qUpper
    })

  return { portfolio, system, market, flatList, hasExactMatch }
}
