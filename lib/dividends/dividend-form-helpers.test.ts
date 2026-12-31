import assert from 'assert'
import {
  computeDividendPreview,
  computeGrossAndTaxFromNet,
  computeTaxFromGross,
  extractPortfolioDividendStocks,
  getDividendTaxPresets,
} from './dividend-form-helpers'

console.log('🧪 Starting Dividend Form Helpers Unit Tests...\n')

// Test 1: extractPortfolioDividendStocks
{
  const accounts = [
    { id: 'acc-thb', accountName: 'Dime! Save', currency: 'THB' },
    { id: 'acc-usd-1', accountName: 'Dime! USD Old', currency: 'USD' },
    { id: 'acc-usd-2', accountName: 'Dime! USD Main', currency: 'USD' },
  ]
  const holdingsData = {
    holdings: [
      {
        assetId: 'a-aapl',
        ticker: 'aapl',
        assetName: 'Apple Inc.',
        market: 'US',
        assetType: 'stock',
        currency: 'USD',
        quantity: 10,
        currentValueBase: 80000,
      },
      {
        assetId: 'a-scb',
        ticker: 'SCB',
        assetName: 'SCB X PCL',
        market: 'TH',
        assetType: 'stock',
        currency: 'THB',
        quantity: 200,
        currentValueBase: 25000,
      },
      {
        assetId: 'a-schd',
        ticker: 'SCHD',
        assetName: 'Schwab US Dividend ETF',
        market: 'US',
        assetType: 'fund',
        currency: 'USD',
        quantity: 15,
        currentValueBase: 40000,
      },
      {
        assetId: 'a-xau',
        ticker: 'XAU',
        assetName: 'Dime! Gold 99.99%',
        market: 'US',
        assetType: 'gold',
        currency: 'USD',
        quantity: 0.5,
        currentValueBase: 60000,
      },
      {
        assetId: 'a-btc',
        ticker: 'BTC',
        assetName: 'Bitcoin',
        market: 'CRYPTO',
        assetType: 'crypto',
        currency: 'USD',
        quantity: 0.1,
        currentValueBase: 300000,
      },
    ],
    txns: [
      // AAPL bought in acc-usd-1 then acc-usd-2 -> prefers acc-usd-2
      { assetId: 'a-aapl', accountId: 'acc-usd-1', txnType: 'BUY', asset: { ticker: 'AAPL', assetName: 'Apple Inc.', market: 'US', assetType: 'stock', currency: 'USD' } },
      { assetId: 'a-aapl', accountId: 'acc-usd-2', txnType: 'DIVIDEND', asset: { ticker: 'AAPL', assetName: 'Apple Inc.', market: 'US', assetType: 'stock', currency: 'USD' } },
      // Wrong-currency txn should be ignored for preferred account
      { assetId: 'a-aapl', accountId: 'acc-thb', txnType: 'BUY', asset: { ticker: 'AAPL', assetName: 'Apple Inc.', market: 'US', assetType: 'stock', currency: 'USD' } },
      // SCHD has no BUY/DIVIDEND txn matching -> falls back to first USD account
      // Past sold stock (PTT)
      { assetId: 'a-ptt', accountId: 'acc-thb', txnType: 'BUY', asset: { ticker: 'PTT', assetName: 'PTT PCL', market: 'TH', assetType: 'stock', currency: 'THB' } },
      { assetId: 'a-ptt', accountId: 'acc-thb', txnType: 'SELL', asset: { ticker: 'PTT', assetName: 'PTT PCL', market: 'TH', assetType: 'stock', currency: 'THB' } },
      // Past sold gold should be excluded
      { assetId: 'a-gold-old', accountId: 'acc-thb', txnType: 'BUY', asset: { ticker: 'GOLD965', assetName: 'Thai Gold', market: 'TH', assetType: 'gold', currency: 'THB' } },
    ],
  }

  const { activeStocks, pastStocks } = extractPortfolioDividendStocks(holdingsData, accounts)

  // Gold & Crypto excluded, sorted by currentValueBase desc (AAPL 80k, SCHD 40k, SCB 25k)
  assert.deepStrictEqual(activeStocks.map((s) => s.ticker), ['AAPL', 'SCHD', 'SCB'])
  assert.strictEqual(activeStocks[0].preferredAccountId, 'acc-usd-2', 'Should prefer latest matching BUY/DIVIDEND account')
  assert.strictEqual(activeStocks[1].preferredAccountId, 'acc-usd-1', 'Should fall back to first USD account')
  assert.strictEqual(activeStocks[2].preferredAccountId, 'acc-thb', 'SCB should map to THB account')

  // Past stocks contain PTT only (not gold, not active)
  assert.deepStrictEqual(pastStocks.map((s) => s.ticker), ['PTT'])
  assert.strictEqual(pastStocks[0].quantity, 0)
  assert.strictEqual(pastStocks[0].preferredAccountId, 'acc-thb')
  console.log('✅ Test 1 Passed: extractPortfolioDividendStocks filters & resolves accounts correctly')
}

// Test 2: getDividendTaxPresets
{
  const usPresets = getDividendTaxPresets('US')
  assert.deepStrictEqual(usPresets.map((p) => p.rate), [0.15, 0.3, 0])
  const thPresets = getDividendTaxPresets('TH')
  assert.deepStrictEqual(thPresets.map((p) => p.rate), [0.1, 0])
  const otherPresets = getDividendTaxPresets('CRYPTO')
  assert.deepStrictEqual(otherPresets.map((p) => p.rate), [0])
  console.log('✅ Test 2 Passed: getDividendTaxPresets returns expected US/TH/default presets')
}

// Test 3: computeTaxFromGross
{
  assert.strictEqual(computeTaxFromGross(10, 0.15), 1.5)
  assert.strictEqual(computeTaxFromGross(500, 0.1), 50)
  assert.strictEqual(computeTaxFromGross(10.05, 0.15), 1.51)
  assert.strictEqual(computeTaxFromGross(0, 0.15), 0)
  assert.strictEqual(computeTaxFromGross(-5, 0.15), 0)
  console.log('✅ Test 3 Passed: computeTaxFromGross calculates withholding tax accurately')
}

// Test 4: computeGrossAndTaxFromNet
{
  assert.deepStrictEqual(computeGrossAndTaxFromNet(8.5, 0.15), { gross: 10, tax: 1.5 })
  assert.deepStrictEqual(computeGrossAndTaxFromNet(450, 0.1), { gross: 500, tax: 50 })
  assert.deepStrictEqual(computeGrossAndTaxFromNet(100, 0), { gross: 100, tax: 0 })
  assert.deepStrictEqual(computeGrossAndTaxFromNet(0, 0.15), { gross: 0, tax: 0 })
  console.log('✅ Test 4 Passed: computeGrossAndTaxFromNet reverse-calculates gross & tax accurately')
}

// Test 5: computeDividendPreview
{
  // gross mode
  const pGross = computeDividendPreview({
    mode: 'gross',
    amount: 10,
    taxWithheld: 1.5,
    fee: 0.2,
    quantity: 0,
    pricePerUnit: 0,
    heldShares: 4,
  })
  assert.strictEqual(pGross.gross, 10)
  assert.strictEqual(pGross.net, 8.3)
  assert.strictEqual(pGross.effectiveTaxRatePercent, 15)
  assert.strictEqual(pGross.impliedPerShare, 2.5)

  // net mode
  const pNet = computeDividendPreview({
    mode: 'net',
    amount: 8.5,
    taxWithheld: 1.5,
    fee: 1,
    quantity: 0,
    pricePerUnit: 0,
    heldShares: 2,
  })
  assert.strictEqual(pNet.gross, null)
  assert.strictEqual(pNet.tax, 0)
  assert.strictEqual(pNet.fee, 0)
  assert.strictEqual(pNet.net, 8.5)
  assert.strictEqual(pNet.effectiveTaxRatePercent, null)
  assert.strictEqual(pNet.impliedPerShare, 4.25)

  // perShare mode
  const pShare = computeDividendPreview({
    mode: 'perShare',
    amount: 0,
    taxWithheld: 3,
    fee: 0,
    quantity: 10,
    pricePerUnit: 2,
    heldShares: 10,
  })
  assert.strictEqual(pShare.gross, 20)
  assert.strictEqual(pShare.net, 17)
  assert.strictEqual(pShare.effectiveTaxRatePercent, 15)
  assert.strictEqual(pShare.impliedPerShare, 2)

  console.log('✅ Test 5 Passed: computeDividendPreview handles gross, net, and perShare modes')
}

console.log('\n🎉 All Dividend Form Helpers Unit Tests Passed!')
