import { createHash } from 'node:crypto'
import { z } from 'zod'
import { parseModelJson } from './model-contracts'

export const assetTakeawayInput = z.object({
  symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9^][A-Z0-9.^=/-]{0,24}$/),
  market: z.enum(['TH', 'US', 'CRYPTO', 'GLOBAL']),
})

const thaiLine = z.string().trim().min(8).max(220).regex(/[ก-๙]/)
const optionsListing = /(?:options (?:chain|data|quotes|pricing)|call and put options? data|\boptions\s*[-|–]\s*yahoo finance)/i
export const assetTakeawayAnswer = z.object({
  finding: z.object({
    change: thaiLine,
    impact: thaiLine,
    watch: thaiLine,
    sourceNumbers: z.array(z.number().int().min(1)).min(1).max(2),
  }).nullable(),
})

type NewsRecord = {
  headline: string
  summary: string | null
  sourceName: string
  sourceUrl: string
  publishedAt: Date
}

export function prepareTakeawaySources(news: NewsRecord[]) {
  return news.flatMap((item) => {
    let url: URL
    try {
      url = new URL(item.sourceUrl)
    } catch {
      return []
    }
    const headline = item.headline.trim()
    if (
      !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      !headline || optionsListing.test(headline) || /\/quote\/[^/]+\/options(?:\/|$)/i.test(url.pathname)
    ) return []

    return [{
      headline: headline.slice(0, 180),
      summary: (item.summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 420),
      sourceName: item.sourceName.trim().slice(0, 80) || url.hostname,
      sourceUrl: url.href,
      publishedAt: item.publishedAt.toISOString(),
    }]
  }).slice(0, 4)
}

type Source = ReturnType<typeof prepareTakeawaySources>[number]
type Finding = NonNullable<z.infer<typeof assetTakeawayAnswer>['finding']>
export type TakeawaySource = Omit<Source, 'summary'>
export type AssetTakeawayReport =
  | { status: 'no_sources' }
  | { status: 'available'; preview: TakeawaySource }
  | { status: 'reviewed'; reviewedAt: string; finding: null | (Omit<Finding, 'sourceNumbers'> & { sources: TakeawaySource[] }) }

export function takeawaySource({ headline, sourceName, sourceUrl, publishedAt }: Source): TakeawaySource {
  return { headline, sourceName, sourceUrl, publishedAt }
}

export function takeawayCacheTag(symbol: string, market: string, sources: Source[]) {
  const fingerprint = createHash('sha256').update(JSON.stringify(sources)).digest('hex')
  return `[asset-takeaways:v1:${market}:${symbol}:${fingerprint}]`
}

export function parseTakeawayFinding(value: unknown, sources: Source[]) {
  const answer = assetTakeawayAnswer.safeParse(value)
  if (!answer.success) return undefined
  const finding = answer.data.finding
  if (!finding) return null

  const { sourceNumbers, ...lines } = finding
  if (sourceNumbers.some((number) => number > sources.length)) return undefined
  return {
    ...lines,
    sources: [...new Set(sourceNumbers)].map((number) => takeawaySource(sources[number - 1])),
  }
}

export function parseSavedTakeaway(response: string, sources: Source[]) {
  try {
    return parseTakeawayFinding(parseModelJson(response), sources)
  } catch {
    return undefined
  }
}
