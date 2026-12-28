import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSavedTakeaway, prepareTakeawaySources, takeawayCacheTag } from './asset-takeaways'
import { buildAssetCashSnapshot } from '../analytics/asset-cash-snapshot'
import { dividendPaymentsPerYear, parseHistoricalStats } from '../market-data/historical-stats'

const example = {
  headline: 'Fund announces lower distribution for this week',
  summary: 'The new per-unit payment is lower than the preceding payment.',
  sourceName: 'Fund issuer',
  sourceUrl: 'https://example.com/distributions',
  publishedAt: new Date('2026-11-30T00:00:00Z'),
}

test('filters option listings and unsafe links and caps evidence', () => {
  const sources = prepareTakeawaySources([
    { ...example, headline: 'CHPY Options - Yahoo Finance' },
    { ...example, sourceUrl: 'https://finance.yahoo.com/quote/CHPY/options/?date=1797523200' },
    { ...example, sourceUrl: 'javascript:alert(0)' },
    ...Array.from({ length: 5 }, (_, index) => ({ ...example, headline: example.headline + index })),
  ])
  assert.equal(sources.length, 4)
  assert.equal(sources[0].headline, example.headline + '0')
})

test('the same evidence reuses the cache and an evidence update changes the key', () => {
  const original = takeawayCacheTag('CHPY', 'US', prepareTakeawaySources([example]))
  assert.equal(original, takeawayCacheTag('CHPY', 'US', prepareTakeawaySources([{ ...example }])))
  assert.notEqual(original, takeawayCacheTag('CHPY', 'US', prepareTakeawaySources([{ ...example, summary: 'revised' }])))
})

test('maps only valid source IDs and caches an explicit insufficient-evidence decision', () => {
  const sources = prepareTakeawaySources([example])
  const finding = {
    change: 'กองทุนประกาศจ่ายต่อหน่วยลดลง',
    impact: 'กระแสเงินสดรอบนี้อาจลดลงตามยอดจ่ายต่อหน่วย',
    watch: 'เทียบยอดจ่ายต่อหน่วยของสองรอบถัดไป',
    sourceNumbers: [1],
  }
  const result = parseSavedTakeaway(JSON.stringify({ finding: { ...finding, sourceUrl: 'https://unverified.example' } }), sources)
  assert.equal(result?.sources[0].sourceUrl, example.sourceUrl)
  assert.equal(parseSavedTakeaway(JSON.stringify({ finding: { ...finding, sourceNumbers: [2] } }), sources), undefined)
  assert.equal(parseSavedTakeaway('{"finding":null}', sources), null)
  assert.equal(parseSavedTakeaway('corrupt log', sources), undefined)
})

test('cash alone offsets price P&L for an uninterrupted holding with recorded payments', () => {
  const asset = { market: 'US', currency: 'USD' }
  const date = new Date('2026-11-30')
  const now = new Date('2026-12-01')
  const buy = { txnType: 'BUY', txnDate: date, totalAmount: 100, asset }
  const receipt = { txnType: 'DIVIDEND', txnDate: date, totalAmount: 6, asset }
  const cash = buildAssetCashSnapshot([buy, receipt], 'US', 'USD', -15.07, now)
  assert.equal(cash?.totalReceived, 6)
  assert.equal(cash?.cashPlusPricePnL?.toFixed(2), '-9.07')
  assert.equal(buildAssetCashSnapshot([buy], 'US', 'USD', -15.07, now)?.totalReceived, null)
  assert.equal(buildAssetCashSnapshot([buy, receipt, { ...buy, txnType: 'SELL' }], 'US', 'USD', -15.07, now)?.cashPlusPricePnL, null)
  assert.equal(buildAssetCashSnapshot([buy, receipt], 'US', 'THB', -15.07, now), null)
  assert.equal(buildAssetCashSnapshot([buy, { ...receipt, txnDate: new Date('2026-12-02') }], 'US', 'USD', -15.07, now)?.receiptCount, 0)
})

test('weekly payments use 52 periods and only historical XD dates enter the comparison', () => {
  const day = 86_400
  const now = Math.floor(Date.now() / 1000)
  const latestDate = now - day
  const payouts = Array.from({ length: 8 }, (_, index) => ({ amount: 1, date: latestDate - index * 7 * day }))
  const stats = parseHistoricalStats({
    events: { dividends: [...payouts, { amount: 2, date: now + day }, { amount: 0, date: latestDate + 1 }] },
  }, 50, [], { shares: 13, avgCost: 50 })

  assert.equal(stats.dividends.frequency, 'Weekly')
  assert.equal(dividendPaymentsPerYear[stats.dividends.frequency], 52)
  assert.equal(stats.dividends.latestPayout?.timestamp, latestDate)
  assert.equal(stats.dividends.previousPayout?.timestamp, latestDate - 7 * day)
  assert.equal(stats.userPositionStats?.perPeriodEstimatedIncome, 2)
})
