import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { calculateUserHoldings, reconcileHoldingPrice } from '@/lib/analytics/holdings'
import {
  getDividendIntelligence,
  getDividendsRouteCache,
  setDividendsRouteCache,
  AnalyzedDividendData,
} from '@/lib/dividends/dividend-analyzer'
import { syncAssetLivePrice } from '@/lib/market-data/cache-layer'
import { describeValuationRate, getValuationRates } from '@/lib/market-data/frankfurter'

export const maxDuration = 30

export interface PortfolioDividendItem {
  holding: {
    assetId: string
    ticker: string
    assetName: string
    market: 'TH' | 'US'
    currency: string
    quantity: number
    avgCost: number
    currentPrice: number
    currentValue: number
    currentValueBase: number
  }
  dividendData: AnalyzedDividendData
  userMetrics: {
    estimatedNextPayout: number
    estimatedNextPayoutBase: number | null
    annualEstimatedIncome: number
    annualEstimatedIncomeBase: number | null
    yieldOnCostPercent: number
    dividendYieldPercent: number
  }
}

function convertPayout(amount: number, rate: number | null) {
  if (amount === 0) return 0
  return rate === null ? null : Number((amount * rate).toFixed(2))
}

export async function GET(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { searchParams } = new URL(req.url)
  const searchTicker = searchParams.get('search')
  const searchMarket = (searchParams.get('market') || 'US').toUpperCase() as 'TH' | 'US'
  const forceRefresh = searchParams.get('refresh') === 'true'

  try {
    // Case 1: Search for an individual stock (even if not in portfolio)
    if (searchTicker && searchTicker.trim()) {
      const cleanTicker = searchTicker.trim().toUpperCase()
      const [userSettings, analyzed] = await Promise.all([
        prisma.userSettings.findUnique({ where: { userId: session.user.id } }),
        getDividendIntelligence(cleanTicker, searchMarket, forceRefresh),
      ])

      if (!analyzed) {
        return NextResponse.json({ error: `Not found dividend data for ${cleanTicker}` }, { status: 404 })
      }

      const baseCurrency = userSettings?.baseCurrency ?? 'THB'
      const portfolioResult = await calculateUserHoldings(session.user.id, baseCurrency, false)

      const existingHolding = portfolioResult.holdings.find(
        (h) => h.ticker.toUpperCase() === cleanTicker
      )

      let userHoldingMetrics = null
      let valuationIssue: string | null = null
      if (existingHolding) {
        const currency = analyzed.currency.toUpperCase()
        const rate = (await getValuationRates([currency], baseCurrency))[currency]
        const fx = rate?.rate ?? null
        const nextAmt = analyzed.upcomingDividend.estimatedAmount * existingHolding.quantity
        const annualAmt =
          (analyzed.latestDividend?.amount || 0) * analyzed.frequency.timesPerYear * existingHolding.quantity

        if (nextAmt || annualAmt) valuationIssue = describeValuationRate(currency, baseCurrency, rate)
        userHoldingMetrics = {
          quantity: existingHolding.quantity,
          avgCost: existingHolding.avgCost,
          currentValue: existingHolding.currentValue,
          estimatedNextPayout: Number(nextAmt.toFixed(2)),
          estimatedNextPayoutBase: convertPayout(nextAmt, fx),
          annualEstimatedIncome: Number(annualAmt.toFixed(2)),
          annualEstimatedIncomeBase: convertPayout(annualAmt, fx),
          yieldOnCostPercent:
            existingHolding.avgCost > 0
              ? Number(
                  (
                    (((analyzed.latestDividend?.amount || 0) * analyzed.frequency.timesPerYear) /
                      existingHolding.avgCost) *
                    100
                  ).toFixed(2)
                )
              : 0,
        }
      }

      return NextResponse.json({
        data: analyzed,
        userHolding: userHoldingMetrics,
        baseCurrency,
        valuationIssues: valuationIssue ? [valuationIssue] : [],
      })
    }

    // Case 2: Load user's portfolio dividend calendar and XD intelligence
    const userSettings = await prisma.userSettings.findUnique({
      where: { userId: session.user.id },
    })
    const baseCurrency = userSettings?.baseCurrency ?? 'THB'
    const routeCacheKey = `${session.user.id}_${baseCurrency}`

    if (!forceRefresh) {
      const cachedPayload = getDividendsRouteCache(routeCacheKey)
      if (cachedPayload) {
        return NextResponse.json(cachedPayload)
      }
    }

    const portfolioResult = await calculateUserHoldings(session.user.id, baseCurrency, false)

    const stockHoldings = portfolioResult.holdings.filter((h) => {
      // Filter stocks or ETFs with remaining quantity > 0
      const type = (h.assetType || '').toLowerCase()
      return (type === 'stock' || type === 'fund' || type === 'etf' || !type) && h.quantity > 0.0001
    })

    const dividendItems: PortfolioDividendItem[] = []
    let totalPortfolioAnnualIncomeBase = 0
    let totalNextExpectedPayoutBase = 0

    // Fetch and analyze each stock holding in parallel (single Yahoo wave)
    const analysisPromises = stockHoldings.map(async (holding) => {
      const market = holding.market === 'TH' ? 'TH' : 'US'
      const dividendData = await getDividendIntelligence(holding.ticker, market, forceRefresh)
      return { holding, dividendData }
    })

    const results = await Promise.all(analysisPromises)

    const currencies = results.flatMap(({ dividendData }) => dividendData ? [dividendData.currency.toUpperCase()] : [])
    const rates = await getValuationRates(currencies, baseCurrency)
    const valuationIssues = new Set<string>()
    let annualMissingFx = false
    let nextMissingFx = false

    for (const { holding: rawHolding, dividendData } of results) {
      if (!dividendData) continue

      const currency = dividendData.currency.toUpperCase()
      const quoteMatchesHolding = currency === rawHolding.currency.toUpperCase()
      const livePrice =
        forceRefresh && quoteMatchesHolding && dividendData.currentPrice > 0
          ? dividendData.currentPrice
          : rawHolding.currentPrice > 0
          ? rawHolding.currentPrice
          : quoteMatchesHolding ? dividendData.currentPrice : 0

      if (quoteMatchesHolding && dividendData.currentPrice > 0 && (forceRefresh || rawHolding.isStale)) {
        void syncAssetLivePrice(rawHolding.assetId, dividendData.currentPrice, 'yahoo')
      }

      const holding = reconcileHoldingPrice(rawHolding, livePrice)
      const syncedCurrentPrice = holding.currentPrice
      const syncedDividendData: AnalyzedDividendData = {
        ...dividendData,
        currentPrice: syncedCurrentPrice,
      }

      const fxRate = rates[currency]?.rate ?? null
      const nextPayoutPerShare = syncedDividendData.upcomingDividend.estimatedAmount || 0
      const estimatedNextPayout = Number((holding.quantity * nextPayoutPerShare).toFixed(2))
      const estimatedNextPayoutBase = convertPayout(estimatedNextPayout, fxRate)

      const annualPerShare =
        (syncedDividendData.latestDividend?.amount || 0) * syncedDividendData.frequency.timesPerYear
      const annualEstimatedIncome = Number((holding.quantity * annualPerShare).toFixed(2))
      const annualEstimatedIncomeBase = convertPayout(annualEstimatedIncome, fxRate)

      const yieldOnCostPercent =
        holding.avgCost > 0 ? Number(((annualPerShare / holding.avgCost) * 100).toFixed(2)) : 0

      const dividendYieldPercent =
        syncedCurrentPrice > 0 ? Number(((annualPerShare / syncedCurrentPrice) * 100).toFixed(2)) : 0

      if (annualEstimatedIncome || estimatedNextPayout) {
        const issue = describeValuationRate(currency, baseCurrency, rates[currency])
        if (issue) valuationIssues.add(issue)
      }
      annualMissingFx ||= annualEstimatedIncomeBase === null
      totalPortfolioAnnualIncomeBase += annualEstimatedIncomeBase ?? 0

      // Only count next payout if it's within 60 days
      if (syncedDividendData.latestDividend && syncedDividendData.upcomingDividend.daysRemaining >= 0 && syncedDividendData.upcomingDividend.daysRemaining <= 60) {
        nextMissingFx ||= estimatedNextPayoutBase === null
        totalNextExpectedPayoutBase += estimatedNextPayoutBase ?? 0
      }

      dividendItems.push({
        holding: {
          assetId: holding.assetId,
          ticker: holding.ticker,
          assetName: holding.assetName,
          market: holding.market === 'TH' ? 'TH' : 'US',
          currency: holding.currency,
          quantity: holding.quantity,
          avgCost: holding.avgCost,
          currentPrice: syncedCurrentPrice,
          currentValue: holding.currentValue,
          currentValueBase: holding.currentValueBase,
        },
        dividendData: syncedDividendData,
        userMetrics: {
          estimatedNextPayout,
          estimatedNextPayoutBase,
          annualEstimatedIncome,
          annualEstimatedIncomeBase,
          yieldOnCostPercent,
          dividendYieldPercent,
        },
      })
    }

    // Sort by nearest upcoming Ex-Dividend date
    dividendItems.sort(
      (a, b) => a.dividendData.upcomingDividend.daysRemaining - b.dividendData.upcomingDividend.daysRemaining
    )

    const payouts = dividendItems.flatMap(item => item.dividendData.payouts)
    const drops = payouts.flatMap(payout => typeof payout.dropPercent === 'number' && Number.isFinite(payout.dropPercent) ? [payout.dropPercent] : [])
    const recoveries = payouts.flatMap(payout => typeof payout.recoveryDays === 'number' && Number.isFinite(payout.recoveryDays) ? [payout.recoveryDays] : [])
    const average = (samples: number[], decimals: number) => samples.length
      ? Number((samples.reduce((sum, value) => sum + value, 0) / samples.length).toFixed(decimals))
      : null

    const payload = {
      summary: {
        totalPortfolioAnnualIncomeBase: annualMissingFx ? null : Number(totalPortfolioAnnualIncomeBase.toFixed(2)),
        nextPayoutBasis: 'estimated_xd',
        totalNextExpectedPayoutBase: nextMissingFx ? null : Number(totalNextExpectedPayoutBase.toFixed(2)),
        weightedYieldPercent: !annualMissingFx && portfolioResult.totalValueBase > 0
          ? Number((100 * totalPortfolioAnnualIncomeBase / portfolioResult.totalValueBase).toFixed(2)) : null,
        weightedYieldOnCostPercent: !annualMissingFx && portfolioResult.totalCostBase > 0
          ? Number((100 * totalPortfolioAnnualIncomeBase / portfolioResult.totalCostBase).toFixed(2)) : null,
        portfolioAvgRecoveryDays: average(recoveries, 1),
        portfolioAvgDropPercent: average(drops, 2),
        recoverySampleCount: recoveries.length,
        dropSampleCount: drops.length,
        holdingsCount: dividendItems.length,
        baseCurrency,
        usdThbRate: rates.USD?.rate ?? null,
      },
      items: dividendItems,
      valuationIssues: [...valuationIssues],
    }

    setDividendsRouteCache(routeCacheKey, payload)
    return NextResponse.json(payload)
  } catch (error) {
    console.error('[Dividends API]', error)
    return NextResponse.json({ error: 'Failed to process dividend intelligence' }, { status: 500 })
  }
}
