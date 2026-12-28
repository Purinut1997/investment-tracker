import type { HoldingItem } from '../analytics/holdings'
import type { RegimeOpportunitiesReport } from '../analytics/regime-opportunities'
import { adviceCacheKey } from './advice-cache-key'
import type { PositionLimit } from './portfolio-position-limit'

export function regimeAlphaContextTag({ limit, totalCash, valuationIssues, baseCurrency, holdings, report }: {
  limit: PositionLimit
  totalCash: number
  valuationIssues: string[]
  baseCurrency: string
  holdings: HoldingItem[]
  report: RegimeOpportunitiesReport | null
}) {
  return `[regime-context:${adviceCacheKey({
    limit, totalCash, valuationIssues, baseCurrency,
    positions: holdings.map(h => [h.assetId, h.quantity, h.currentValueBase, h.avgCost]),
    market: report?.regime,
    candidates: report?.candidates.map(c => [c.ticker, c.currentPrice, c.entryReadiness, c.supportS1, c.resistanceR1, c.totalScore]),
  })}]`
}
