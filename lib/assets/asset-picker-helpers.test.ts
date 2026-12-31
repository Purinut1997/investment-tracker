import assert from 'node:assert/strict'
import {
  buildAssetPickerGroups,
  normalizeYahooQuoteToOption,
  type AssetPickerOption,
} from './asset-picker-helpers'

console.log('🧪 Starting Asset Picker Helpers Unit Tests...\n')

// Test 1: normalizeYahooQuoteToOption
{
  const usStock = normalizeYahooQuoteToOption({
    symbol: 'aapl',
    shortname: 'Apple Inc.',
    quoteType: 'EQUITY',
    exchange: 'NMS',
  })
  assert.deepEqual(usStock, {
    ticker: 'AAPL',
    assetName: 'Apple Inc.',
    market: 'US',
    assetType: 'stock',
    currency: 'USD',
    source: 'market',
    exchange: 'NMS',
  })

  const usEtf = normalizeYahooQuoteToOption({
    symbol: 'SCHD',
    longname: 'Schwab U.S. Dividend Equity ETF',
    quoteType: 'ETF',
    exchange: 'PCX',
  })
  assert.equal(usEtf?.assetType, 'fund')
  assert.equal(usEtf?.market, 'US')

  const thStock = normalizeYahooQuoteToOption({
    symbol: 'SCB.BK',
    shortname: 'SCB X PCL',
    quoteType: 'EQUITY',
    exchange: 'SET',
  })
  assert.deepEqual(thStock, {
    ticker: 'SCB',
    assetName: 'SCB X PCL',
    market: 'TH',
    assetType: 'stock',
    currency: 'THB',
    source: 'market',
    exchange: 'SET',
  })

  const crypto = normalizeYahooQuoteToOption({
    symbol: 'BTC-USD',
    shortname: 'Bitcoin USD',
    quoteType: 'CRYPTOCURRENCY',
    exchange: 'CCC',
  })
  assert.deepEqual(crypto, {
    ticker: 'BTC',
    assetName: 'Bitcoin USD',
    market: 'CRYPTO',
    assetType: 'crypto',
    currency: 'USD',
    source: 'market',
    exchange: 'CCC',
  })

  assert.equal(
    normalizeYahooQuoteToOption({ symbol: 'AAPL260116C00200000', shortname: 'AAPL Call', quoteType: 'OPTION' }),
    null
  )
  assert.equal(
    normalizeYahooQuoteToOption({ symbol: '^GSPC', shortname: 'S&P 500', quoteType: 'INDEX' }),
    null
  )
  console.log('✅ Test 1 Passed: normalizeYahooQuoteToOption maps US/TH/ETF/Crypto and drops OPTION/INDEX')
}

// Test 2: Deduplication, .BK aliasing, ranking, dividendOnly, and hasExactMatch
{
  const portfolioItems: AssetPickerOption[] = [
    { ticker: 'SCB.BK', assetName: 'SCB X PCL', market: 'TH', assetType: 'stock', currency: 'THB', source: 'portfolio', quantity: 100 },
    { ticker: 'AAPL', assetName: 'Apple Inc.', market: 'US', assetType: 'stock', currency: 'USD', source: 'portfolio', quantity: 5 },
    { ticker: 'XAU', assetName: 'Dime! Gold 99.99%', market: 'US', assetType: 'gold', currency: 'USD', source: 'portfolio', quantity: 0.2 },
    { ticker: 'BTC', assetName: 'Bitcoin', market: 'CRYPTO', assetType: 'crypto', currency: 'USD', source: 'portfolio', quantity: 0.05 },
  ]
  const systemAssets = [
    { ticker: 'SCB', assetName: 'SCB X', market: 'TH', assetType: 'stock', currency: 'THB' }, // dup of SCB.BK
    { ticker: 'NVDA', assetName: 'NVIDIA Corp.', market: 'US', assetType: 'stock', currency: 'USD' },
    { ticker: 'NVDAX', assetName: 'NVDA Extended', market: 'US', assetType: 'stock', currency: 'USD' },
    { ticker: 'PTT', assetName: 'PTT Public Company', market: 'TH', assetType: 'stock', currency: 'THB' },
  ]
  const liveSuggestions: AssetPickerOption[] = [
    { ticker: 'AAPL', assetName: 'Apple Inc.', market: 'US', assetType: 'stock', currency: 'USD', source: 'market' }, // dup
    { ticker: 'NVDA', assetName: 'NVIDIA Corp.', market: 'US', assetType: 'stock', currency: 'USD', source: 'market' }, // dup
    { ticker: 'MSFT', assetName: 'Microsoft Corp.', market: 'US', assetType: 'stock', currency: 'USD', source: 'market' },
  ]

  // Empty query with dividendOnly=true excludes gold & crypto, deduplicates SCB/AAPL
  const divGroups = buildAssetPickerGroups({
    query: '',
    preferredMarket: 'TH',
    dividendOnly: true,
    portfolioItems,
    systemAssets,
    liveSuggestions,
  })
  assert.deepEqual(divGroups.portfolio.map((i) => i.ticker), ['SCB.BK', 'AAPL'])
  assert.deepEqual(divGroups.system.map((i) => i.ticker), ['PTT', 'NVDA', 'NVDAX'])
  assert.deepEqual(divGroups.market.map((i) => i.ticker), ['MSFT'])
  assert.equal(divGroups.hasExactMatch, false)

  // Search by ticker ranks exact match first
  const searchNvda = buildAssetPickerGroups({
    query: 'nvda',
    preferredMarket: 'US',
    portfolioItems,
    systemAssets,
    liveSuggestions,
  })
  assert.deepEqual(searchNvda.system.map((i) => i.ticker), ['NVDA', 'NVDAX'])
  assert.equal(searchNvda.hasExactMatch, true)

  // Search by company name
  const searchMicro = buildAssetPickerGroups({
    query: 'microsoft',
    portfolioItems,
    systemAssets,
    liveSuggestions,
  })
  assert.deepEqual(searchMicro.market.map((i) => i.ticker), ['MSFT'])
  assert.equal(searchMicro.hasExactMatch, false)

  // Search SCB matches SCB.BK as exact match
  const searchScb = buildAssetPickerGroups({
    query: 'scb',
    portfolioItems,
    systemAssets,
  })
  assert.equal(searchScb.portfolio.length, 1)
  assert.equal(searchScb.system.length, 0)
  assert.equal(searchScb.hasExactMatch, true)

  console.log('✅ Test 2 Passed: buildAssetPickerGroups dedupes, filters, ranks, and sets hasExactMatch')
}

console.log('\n🎉 All Asset Picker Helpers Unit Tests Passed!')
