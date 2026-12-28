/**
 * lib/market-data/price-sync.test.ts
 * Tests for market-aware quote caching, forceRefresh bypass, cache invalidation,
 * and consistent holding price/P&L reconciliation.
 */

import assert from 'assert'
import { YahooFinanceProvider } from './yahoo'
import { CoinGeckoProvider } from './coingecko'
import {
  fetchSingleTickerTechnicalSignal,
  invalidateTechnicalCache,
} from './technical-signals'
import { resolveMarketQuote } from './resolver'
import { invalidatePriceCache } from './cache-layer'
import { getInFlightSummary, getUserSummaryCache, invalidateUserPortfolioCache, reconcileHoldingPrice, setInFlightSummary } from '../analytics/holdings'
import { getDividendIntelligence } from '../dividends/dividend-analyzer'
import { parseYahooQuoteSummary } from './yahoo-crumb'
import { parseHistoricalStats } from './historical-stats'

async function runTests() {
  console.log('🧪 Starting Price Sync & Cache Invalidation Unit Tests...\n')

  const originalFetch = global.fetch

  try {
    // ── Test 1: YahooFinanceProvider separates US vs TH market cache & normalizes .BK ──
    {
      let fetchCalls: string[] = []
      global.fetch = (async (url: string | URL | Request) => {
        const urlStr = String(url)
        fetchCalls.push(urlStr)
        const isThai = urlStr.includes('.BK')
        const price = isThai ? 110.5 : 42.0
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: price,
                    previousClose: price - 1,
                    shortName: isThai ? 'SCB Thailand' : 'SCB US',
                  },
                },
              ],
            },
          }),
          { status: 200 }
        )
      }) as typeof fetch

      const provider = new YahooFinanceProvider()
      const usQuote = await provider.getQuote('SCB', 'US')
      const thQuote = await provider.getQuote('SCB', 'TH')
      const thDotBkQuote = await provider.getQuote('SCB.BK', 'TH')

      assert.strictEqual(usQuote?.price, 42.0, 'US quote should have US price 42.0')
      assert.strictEqual(thQuote?.price, 110.5, 'TH quote should not collide with US cache and should return 110.5')
      assert.strictEqual(thDotBkQuote?.price, 110.5, 'SCB.BK and SCB (TH) should share normalized cache')
      assert.strictEqual(fetchCalls.length, 2, 'Should have fetched once for US and once for TH (.BK shared)')
      console.log('✅ Test 1 Passed: YahooFinanceProvider isolates US vs TH cache and normalizes .BK')
    }

    // ── Test 2: YahooFinanceProvider & CoinGeckoProvider honor forceRefresh=true ──
    {
      let currentYahooPrice = 200
      let currentBtcPrice = 60000

      global.fetch = (async (url: string | URL | Request) => {
        const urlStr = String(url)
        if (urlStr.includes('coingecko')) {
          return new Response(
            JSON.stringify({
              bitcoin: {
                usd: currentBtcPrice,
                usd_24h_change: 2.5,
              },
            }),
            { status: 200 }
          )
        }
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: currentYahooPrice,
                    previousClose: 195,
                    shortName: 'Apple Inc.',
                  },
                },
              ],
            },
          }),
          { status: 200 }
        )
      }) as typeof fetch

      const yf = new YahooFinanceProvider()
      const cg = new CoinGeckoProvider()

      const q1 = await yf.getQuote('AAPL', 'US')
      const c1 = await cg.getQuote('BTC')
      assert.strictEqual(q1?.price, 200)
      assert.strictEqual(c1?.price, 60000)

      // Market prices move
      currentYahooPrice = 215.75
      currentBtcPrice = 64500

      // Cached calls without forceRefresh should still return cached prices
      const qCached = await yf.getQuote('AAPL', 'US', false)
      const cCached = await cg.getQuote('BTC', false)
      assert.strictEqual(qCached?.price, 200, 'Should return cached Yahoo price when forceRefresh=false')
      assert.strictEqual(cCached?.price, 60000, 'Should return cached CoinGecko price when forceRefresh=false')

      // Calls with forceRefresh=true MUST bypass memory cache and return latest price
      const qFresh = await yf.getQuote('AAPL', 'US', true)
      const cFresh = await cg.getQuote('BTC', true)
      assert.strictEqual(qFresh?.price, 215.75, 'forceRefresh=true must fetch new Yahoo price 215.75')
      assert.strictEqual(cFresh?.price, 64500, 'forceRefresh=true must fetch new CoinGecko price 64500')
      console.log('✅ Test 2 Passed: YahooFinanceProvider & CoinGeckoProvider bypass cache on forceRefresh=true')
    }

    // ── Test 3: Technical signals cache invalidation & forceRefresh ──
    {
      let techPrice = 150
      global.fetch = (async () => {
        const closes = Array.from({ length: 30 }, () => techPrice)
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: techPrice,
                    previousClose: techPrice - 2,
                    fiftyTwoWeekHigh: 180,
                    fiftyTwoWeekLow: 120,
                  },
                  indicators: {
                    quote: [
                      {
                        close: closes,
                        high: closes.map((c) => c + 2),
                        low: closes.map((c) => c - 2),
                      },
                    ],
                  },
                },
              ],
            },
          }),
          { status: 200 }
        )
      }) as typeof fetch

      invalidateTechnicalCache()
      const sig1 = await fetchSingleTickerTechnicalSignal('NVDA', 'US')
      assert.strictEqual(sig1.currentPrice, 150)

      techPrice = 168.5
      const sigCached = await fetchSingleTickerTechnicalSignal('NVDA', 'US')
      assert.strictEqual(sigCached.currentPrice, 150, 'Should return cached technical signal')

      invalidateTechnicalCache()
      const sigAfterClear = await fetchSingleTickerTechnicalSignal('NVDA', 'US')
      assert.strictEqual(sigAfterClear.currentPrice, 168.5, 'Should fetch fresh technical signal after cache invalidation')
      console.log('✅ Test 3 Passed: Technical signals cache invalidates properly')
    }

    // ── Test 4: reconcileHoldingPrice keeps currentPrice, currentValue, and P&L % linked ──
    {
      const holding = {
        assetId: 'a1',
        ticker: 'NVDA',
        assetName: 'NVIDIA Corp',
        market: 'US',
        assetType: 'stock',
        currency: 'USD',
        quantity: 10,
        avgCost: 100,
        totalCost: 1000,
        currentPrice: 120,
        currentValue: 1200,
        currentValueBase: 42000,
        unrealizedPnL: 200,
        unrealizedPnLBase: 7000,
        unrealizedPnLPercent: 20,
        allocationPercent: 50,
        isStale: true,
      }

      const updated = reconcileHoldingPrice(holding, 150, 35)
      assert.strictEqual(updated.currentPrice, 150)
      assert.strictEqual(updated.currentValue, 1500)
      assert.strictEqual(updated.currentValueBase, 52500)
      assert.strictEqual(updated.unrealizedPnL, 500)
      assert.strictEqual(updated.unrealizedPnLBase, 17500)
      assert.strictEqual(updated.unrealizedPnLPercent, 50)
      assert.strictEqual(updated.isStale, false)
      console.log('✅ Test 4 Passed: reconcileHoldingPrice updates value, base value, and P&L % consistently')
    }

    // ── Test 5: invalidatePriceCache() clears Yahoo, CoinGecko, Resolver, and Technical caches ──
    {
      let livePrice = 300
      global.fetch = (async () => {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: livePrice,
                    previousClose: 295,
                    shortName: 'Microsoft Corp',
                  },
                },
              ],
            },
          }),
          { status: 200 }
        )
      }) as typeof fetch

      invalidatePriceCache()
      const r1 = await resolveMarketQuote('MSFT', 'stock', 'US')
      assert.strictEqual(r1.quote?.price, 300)

      livePrice = 312.5
      // Without invalidating, resolverCache returns 300
      const rCached = await resolveMarketQuote('MSFT', 'stock', 'US')
      assert.strictEqual(rCached.quote?.price, 300)

      // Calling global invalidatePriceCache() must clear both resolverCache and yahooFinanceProvider cache
      invalidatePriceCache()
      const rFresh = await resolveMarketQuote('MSFT', 'stock', 'US')
      assert.strictEqual(
        rFresh.quote?.price,
        312.5,
        'invalidatePriceCache() must clear resolverCache and provider caches so resolveMarketQuote gets 312.5'
      )
      console.log('✅ Test 5 Passed: invalidatePriceCache() clears all downstream quote & resolver caches')
    }

    // ── Test 6: Weekly Dividend ETF (CHPY ~52 payouts/year) does not trigger infinite loop in analyzeStockDividends ──
    {
      const nowSec = Math.floor(Date.now() / 1000)
      const dividendsMap: Record<string, { amount: number; date: number }> = {}
      const timestamps: number[] = []
      const closes: number[] = []
      const opens: number[] = []

      // Generate 60 weekly dividend events going back 60 weeks from 5 days ago
      for (let w = 60; w >= 0; w--) {
        const ts = nowSec - (w * 7 + 5) * 86400
        dividendsMap[String(ts)] = { amount: 0.35, date: ts }
        timestamps.push(ts)
        closes.push(49.5)
        opens.push(49.2)
      }

      global.fetch = (async () => {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: 49.5,
                    previousClose: 49.2,
                    shortName: 'YieldMax Semiconductor Portfolio Option Income ETF',
                    currency: 'USD',
                  },
                  timestamp: timestamps,
                  indicators: {
                    quote: [
                      {
                        close: closes,
                        open: opens,
                      },
                    ],
                  },
                  events: {
                    dividends: dividendsMap,
                  },
                },
              ],
            },
          }),
          { status: 200 }
        )
      }) as typeof fetch

      const startMs = Date.now()
      const chpyResult = await getDividendIntelligence('CHPY', 'US', true)
      const elapsedMs = Date.now() - startMs

      assert.ok(chpyResult !== null, 'CHPY dividend analysis should return valid data')
      assert.ok(elapsedMs < 500, `CHPY weekly dividend analysis must complete quickly (took ${elapsedMs}ms)`)
      assert.strictEqual(chpyResult?.frequency.timesPerYear, 52, 'Weekly dividend ETF should detect ~52 payouts/year')
      assert.ok(
        (chpyResult?.frequency.typicalPayouts.length ?? 0) <= 12,
        'typicalPayouts should be capped at 12 for UI readability'
      )
      assert.ok(
        (chpyResult?.upcomingDividend.daysRemaining ?? -1) >= 0,
        'Upcoming ex-dividend date must be in the future'
      )
      console.log(`✅ Test 6 Passed: Weekly Dividend ETF (CHPY) analyzed in ${elapsedMs}ms without infinite loop`)
    }

    // ── Test 7: parseYahooQuoteSummary normalizes D/E % to ratio and ETF yield fallback ──
    {
      const nvda = parseYahooQuoteSummary({
        financialData: { debtToEquity: { raw: 14.517 } },
      })
      assert.strictEqual(nvda.debtToEquity, 0.15, 'NVDA D/E 14.517% should convert to 0.15x')

      const delta = parseYahooQuoteSummary({
        financialData: { debtToEquity: { raw: 1.119 } },
      })
      assert.strictEqual(delta.debtToEquity, 0.01, 'DELTA.BK D/E 1.119% should convert to 0.01x')

      const advanc = parseYahooQuoteSummary({
        financialData: { debtToEquity: { raw: 689.648 } },
      })
      assert.strictEqual(advanc.debtToEquity, 6.9, 'ADVANC.BK D/E 689.648% should convert to 6.9x')

      const zeroDebt = parseYahooQuoteSummary({
        financialData: { debtToEquity: { raw: 0 } },
      })
      assert.strictEqual(zeroDebt.debtToEquity, 0, 'Zero D/E should remain 0')

      const missingDebt = parseYahooQuoteSummary({
        financialData: { debtToEquity: {} },
      })
      assert.strictEqual(missingDebt.debtToEquity, null, 'Missing D/E should be null')

      const schd = parseYahooQuoteSummary({
        summaryDetail: {
          dividendYield: {},
          trailingAnnualDividendYield: { raw: 0 },
          yield: { raw: 0.0298 },
        },
      })
      assert.ok(
        schd.dividendYield !== null && Math.abs(schd.dividendYield - 2.98) < 0.001,
        `SCHD ETF yield should fall back to summaryDetail.yield (got ${schd.dividendYield})`
      )

      const tsla = parseYahooQuoteSummary({
        summaryDetail: {
          dividendYield: { raw: 0 },
          yield: {},
        },
      })
      assert.strictEqual(tsla.dividendYield, 0, 'Non-dividend stock TSLA should keep 0 yield')

      console.log('✅ Test 7 Passed: parseYahooQuoteSummary D/E ratio & ETF dividendYield accurate')
    }

    // ── Test 8: parseHistoricalStats guards return5Y when history < 55 months ──
    {
      const makeMonthlyChart = (months: number) => {
        const nowSec = Math.floor(Date.now() / 1000)
        const timestamps: number[] = []
        const closes: number[] = []
        for (let i = months - 1; i >= 0; i--) {
          timestamps.push(nowSec - i * 30 * 86400)
          closes.push(100 + (months - 1 - i))
        }
        return {
          meta: {},
          events: {},
          timestamp: timestamps,
          indicators: { quote: [{ close: closes }] },
        }
      }

      const shortStats = parseHistoricalStats(makeMonthlyChart(24), 124)
      assert.strictEqual(
        shortStats.performance.return5Y,
        null,
        'return5Y should be null when fewer than 55 monthly bars are present'
      )

      const fullStats = parseHistoricalStats(makeMonthlyChart(60), 160, undefined, undefined, null)
      assert.strictEqual(
        typeof fullStats.performance.return5Y,
        'number',
        'return5Y should be a number when 60 monthly bars are present'
      )
      assert.strictEqual(
        fullStats.safety?.payoutRatioLabel,
        'ไม่มีข้อมูล Payout Ratio',
        'Missing payoutRatio should use neutral label instead of ETF assumption'
      )

      console.log('✅ Test 8 Passed: parseHistoricalStats return5Y guard & payoutRatio label accurate')
    }

    console.log('\n🎉 ALL PRICE SYNC UNIT TESTS PASSED!')
    {
      const userId = 'cache-race-fixture'
      let resolveOld!: (value: string) => void
      let resolveNew!: (value: string) => void
      const old = new Promise<string>(resolve => { resolveOld = resolve })
      const current = new Promise<string>(resolve => { resolveNew = resolve })
      setInFlightSummary(userId, 'THB', old)
      invalidateUserPortfolioCache(userId)
      setInFlightSummary(userId, 'THB', current)
      resolveOld('old value')
      await old
      assert.equal(getUserSummaryCache(userId, 'THB'), null)
      assert.equal(getInFlightSummary(userId, 'THB'), current)
      resolveNew('new value')
      await current
      assert.equal(getUserSummaryCache(userId, 'THB'), 'new value')
      invalidateUserPortfolioCache(userId)
    }
  } finally {
    global.fetch = originalFetch
  }
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err)
  process.exit(1)
})
