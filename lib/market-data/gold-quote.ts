import { getObservationTime } from '../ai/advisor-evidence'
import { describeValuationRate, getExchangeRateObservation } from './frankfurter'
import { calculateThai965PricePerBaht } from './gold'
import { stooqProvider } from './stooq'
import { yahooFinanceProvider } from './yahoo'

export async function fetchGoldMarketData(forceRefresh = false) {
  const [yahooQuote, fx] = await Promise.all([
    yahooFinanceProvider.getQuote('XAU', 'GLOBAL', forceRefresh).catch(() => null),
    getExchangeRateObservation('USD', 'THB'),
  ])

  const now = Date.now()
  const xau = yahooQuote && getObservationTime(yahooQuote.observationTimestamp, now) && yahooQuote.price > 0
    ? yahooQuote
    : await stooqProvider.getQuote('GC.F', 'COMMODITY', forceRefresh).catch(() => null)
  const goldObservedAt = getObservationTime(xau?.observationTimestamp, now)
  const xauUsdPerOz = xau && xau.price > 0 && goldObservedAt ? xau.price : null
  const usdThbRate = fx && !describeValuationRate('USD', 'THB', fx) ? fx.rate : null
  const thai965ThbPerBaht = xauUsdPerOz !== null && usdThbRate !== null
    ? calculateThai965PricePerBaht(xauUsdPerOz, usdThbRate) : null

  return {
    xau, xauUsdPerOz, goldObservedAt, usdThbRate, thai965ThbPerBaht,
    fxObservedAt: usdThbRate !== null ? fx?.asOf ?? null : null,
  }
}
