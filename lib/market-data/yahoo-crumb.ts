/**
 * lib/market-data/yahoo-crumb.ts
 * Manages cached Yahoo Finance cookie and crumb session for quoteSummary & statistics.
 */

interface YahooAuth {
  cookie: string
  crumb: string
  expiresAt: number
}

let cachedAuth: YahooAuth | null = null

export async function getYahooAuth(): Promise<{ cookie: string; crumb: string } | null> {
  const now = Date.now()
  if (cachedAuth && cachedAuth.expiresAt > now) {
    return { cookie: cachedAuth.cookie, crumb: cachedAuth.crumb }
  }

  try {
    const cookieRes = await fetch('https://fc.yahoo.com', {
      signal: AbortSignal.timeout(3000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      },
    })
    const cookieHeader = cookieRes.headers.get('set-cookie')
    if (!cookieHeader) return null
    const cookie = cookieHeader.split(';')[0]

    const crumbRes = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
      signal: AbortSignal.timeout(3000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Cookie: cookie,
      },
    })
    if (!crumbRes.ok) return null
    const crumb = await crumbRes.text()
    if (!crumb || crumb.includes('html')) return null

    cachedAuth = {
      cookie,
      crumb,
      expiresAt: now + 60 * 60 * 1000, // cache for 1 hour
    }

    return { cookie, crumb }
  } catch (err) {
    console.warn('[YahooAuth] Failed to acquire Yahoo crumb session:', err)
    return null
  }
}

export interface YahooQuoteSummaryData {
  pe: number | null
  forwardPe: number | null
  pb: number | null
  evEbitda: number | null
  marketCap: number | null
  dividendYield: number | null
  payoutRatio: number | null
  revenue: number | null
  revenueGrowth: number | null
  eps: number | null
  freeCashflow: number | null
  roe: number | null
  debtToEquity: number | null
}

const quoteSummaryCache = new Map<string, { data: YahooQuoteSummaryData | null; timestamp: number }>()
const inFlightSummaries = new Map<string, Promise<YahooQuoteSummaryData | null>>()
const SUMMARY_CACHE_TTL = 30 * 60 * 1000 // 30 minutes in-memory cache

const pickPositive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null

const pickFinite = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

export function parseYahooQuoteSummary(summary: any): YahooQuoteSummaryData {
  const detail = summary?.summaryDetail || {}
  const stats = summary?.defaultKeyStatistics || {}
  const financial = summary?.financialData || {}

  const pe = detail.trailingPE?.raw ?? stats.trailingPE?.raw ?? null
  const forwardPe = detail.forwardPE?.raw ?? stats.forwardPE?.raw ?? null
  const pb = stats.priceToBook?.raw ?? null
  const evEbitda = stats.enterpriseToEbitda?.raw ?? null
  const marketCap = detail.marketCap?.raw ?? stats.enterpriseValue?.raw ?? null

  const dividendYieldRaw =
    pickPositive(detail.dividendYield?.raw) ??
    pickPositive(detail.yield?.raw) ??
    pickPositive(detail.trailingAnnualDividendYield?.raw) ??
    pickFinite(detail.dividendYield?.raw) ??
    pickFinite(detail.yield?.raw) ??
    pickFinite(detail.trailingAnnualDividendYield?.raw)

  const payoutRatio = detail.payoutRatio?.raw ?? null

  const revenue = financial.totalRevenue?.raw ?? null
  const revenueGrowth = financial.revenueGrowth?.raw ?? null
  const eps = stats.trailingEps?.raw ?? detail.trailingEps?.raw ?? null
  const freeCashflow = financial.freeCashflow?.raw ?? financial.operatingCashflow?.raw ?? null

  const roeRaw = financial.returnOnEquity?.raw ?? null
  const roe =
    roeRaw !== null && roeRaw !== undefined && Number.isFinite(Number(roeRaw))
      ? Number((Number(roeRaw) * 100).toFixed(2))
      : null

  const deRaw = financial.debtToEquity?.raw ?? null
  const debtToEquity =
    deRaw !== null && deRaw !== undefined && Number.isFinite(Number(deRaw))
      ? Number((Number(deRaw) / 100).toFixed(2))
      : null

  return {
    pe: pe !== null && pe !== undefined ? Number(pe) : null,
    forwardPe: forwardPe !== null && forwardPe !== undefined ? Number(forwardPe) : null,
    pb: pb !== null && pb !== undefined ? Number(pb) : null,
    evEbitda: evEbitda !== null && evEbitda !== undefined ? Number(evEbitda) : null,
    marketCap: marketCap !== null && marketCap !== undefined ? Number(marketCap) : null,
    dividendYield: dividendYieldRaw !== null ? dividendYieldRaw * 100 : null, // percentage
    payoutRatio:
      payoutRatio !== null && payoutRatio !== undefined ? Number(payoutRatio) * 100 : null, // percentage
    revenue: revenue !== null && revenue !== undefined ? Number(revenue) : null,
    revenueGrowth:
      revenueGrowth !== null && revenueGrowth !== undefined ? Number(revenueGrowth) * 100 : null, // percentage
    eps: eps !== null && eps !== undefined ? Number(eps) : null,
    freeCashflow: freeCashflow !== null && freeCashflow !== undefined ? Number(freeCashflow) : null,
    roe,
    debtToEquity,
  }
}

export async function getYahooQuoteSummary(symbol: string): Promise<YahooQuoteSummaryData | null> {
  const rawSymbol = symbol.trim().toUpperCase()
  const now = Date.now()

  // 1. Return from in-memory cache
  const cached = quoteSummaryCache.get(rawSymbol)
  if (cached && now - cached.timestamp < SUMMARY_CACHE_TTL) {
    return cached.data
  }

  // 2. Reuse in-flight request if one is already pending
  const pending = inFlightSummaries.get(rawSymbol)
  if (pending) {
    return pending
  }

  const fetchPromise = (async () => {
    try {
      const auth = await getYahooAuth()
      if (!auth) return null

      const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
        rawSymbol
      )}?crumb=${encodeURIComponent(auth.crumb)}&modules=summaryDetail,defaultKeyStatistics,financialData`

      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
          Cookie: auth.cookie,
        },
        signal: AbortSignal.timeout(4000),
        next: { revalidate: 3600 },
      } as any)

      if (!res.ok) return null
      const json = await res.json()
      const summary = json?.quoteSummary?.result?.[0]
      if (!summary) return null

      const result = parseYahooQuoteSummary(summary)

      quoteSummaryCache.set(rawSymbol, { data: result, timestamp: Date.now() })
      return result
    } catch {
      return null
    } finally {
      inFlightSummaries.delete(rawSymbol)
    }
  })()

  inFlightSummaries.set(rawSymbol, fetchPromise)
  return fetchPromise
}

