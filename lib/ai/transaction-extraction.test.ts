import assert from 'node:assert/strict'
import {
  normalizeExtraction,
  validateExtractedTxn,
  type ExtractionAccount,
} from './transaction-extraction'

console.log('🧪 Starting AI Transaction Extraction Tests...\n')

const accounts: ExtractionAccount[] = [
  { id: 'acc-usd-1', accountName: 'Dime! USD', currency: 'USD', accountType: 'brokerage' },
  { id: 'acc-usd-2', accountName: 'InnovestX USD', currency: 'USD', accountType: 'brokerage' },
  { id: 'acc-thb-1', accountName: 'Dime! Save', currency: 'THB', accountType: 'bank' },
]

// Test 1: Fuzzy account matching, foreign ID safety, and ambiguous names
{
  const result = normalizeExtraction(
    {
      transactions: [
        {
          txnType: 'BUY',
          ticker: 'AAPL',
          market: 'US',
          assetType: 'stock',
          quantity: 1,
          pricePerUnit: 200,
          fee: 0,
          totalAmount: 200,
          currency: 'USD',
          txnDate: '2026-12-30T10:00:00+07:00',
          accountName: 'Dime USD',
        },
        {
          txnType: 'BUY',
          ticker: 'MSFT',
          market: 'US',
          assetType: 'stock',
          quantity: 1,
          pricePerUnit: 400,
          fee: 0,
          totalAmount: 400,
          currency: 'USD',
          txnDate: '2026-12-30T10:00:00+07:00',
          matchedAccountId: 'foreign-id',
          accountName: 'Dime! USD',
        },
        {
          txnType: 'BUY',
          ticker: 'GOOGL',
          market: 'US',
          assetType: 'stock',
          quantity: 1,
          pricePerUnit: 180,
          fee: 0,
          totalAmount: 180,
          currency: 'USD',
          txnDate: '2026-12-30T10:00:00+07:00',
          accountName: 'USD', // matches both Dime! USD and InnovestX USD -> ambiguous
        },
      ],
    },
    accounts
  )

  assert.equal(result.transactions[0].matchedAccountId, 'acc-usd-1')
  assert.equal(result.transactions[0].accountMatchSource, 'fuzzy')
  assert.equal(result.transactions[1].matchedAccountId, null)
  assert.equal(result.transactions[1].accountMatchSource, null)
  assert.equal(result.transactions[2].matchedAccountId, null)
  assert.equal(result.transactions[2].accountMatchSource, null)
  console.log('✅ Test 1 Passed: Fuzzy account match, foreign ID block, and ambiguous guard')
}

// Test 2: Portfolio affinity, asset metadata inference (.BK), and single-currency auto-match
{
  const result = normalizeExtraction(
    {
      transactions: [
        {
          txnType: 'BUY',
          ticker: 'NVDA',
          quantity: 2,
          pricePerUnit: 130,
          fee: 1,
          txnDate: '2026-12-30',
        },
        {
          txnType: 'DIVIDEND',
          ticker: 'SCB',
          dividendGrossAmount: 500,
          taxWithheld: 50,
          txnDate: '2026-12-30',
        },
      ],
    },
    accounts,
    undefined,
    {
      preferredAccountByAssetKey: { NVDA_US: 'acc-usd-2', NVDA: 'acc-usd-2' },
      knownAssetsByTicker: {
        NVDA: { ticker: 'NVDA', assetName: 'NVIDIA Corp.', market: 'US', assetType: 'stock', currency: 'USD' },
        SCB: { ticker: 'SCB.BK', assetName: 'SCB X PCL', market: 'TH', assetType: 'stock', currency: 'THB' },
      },
      autoMatchSingleCurrencyAccount: true,
    }
  )

  const nvda = result.transactions[0]
  assert.equal(nvda.market, 'US')
  assert.equal(nvda.currency, 'USD')
  assert.equal(nvda.assetName, 'NVIDIA Corp.')
  assert.equal(nvda.matchedAccountId, 'acc-usd-2')
  assert.equal(nvda.accountMatchSource, 'portfolio')
  assert.equal(nvda.totalAmount, 261)
  assert.deepEqual(nvda.derivedFields, ['totalAmount'])

  const scb = result.transactions[1]
  assert.equal(scb.ticker, 'SCB.BK')
  assert.equal(scb.market, 'TH')
  assert.equal(scb.currency, 'THB')
  assert.equal(scb.matchedAccountId, 'acc-thb-1')
  assert.equal(scb.accountMatchSource, 'single_currency')
  assert.equal(scb.totalAmount, 450)
  assert.deepEqual(scb.derivedFields, ['totalAmount'])
  console.log('✅ Test 2 Passed: Portfolio metadata inference, account affinity, and single-currency auto-match')
}

// Test 3: Deterministic arithmetic reconciliation (BUY/SELL/DIVIDEND)
{
  const result = normalizeExtraction(
    {
      transactions: [
        // BUY missing pricePerUnit
        {
          txnType: 'BUY',
          ticker: 'AAPL',
          market: 'US',
          quantity: 2,
          fee: 1,
          totalAmount: 401,
          currency: 'USD',
          txnDate: '2026-12-30',
          accountName: 'Dime! USD',
        },
        // SELL missing quantity
        {
          txnType: 'SELL',
          ticker: 'AAPL',
          market: 'US',
          pricePerUnit: 200,
          fee: 2,
          taxWithheld: 0,
          totalAmount: 398,
          currency: 'USD',
          txnDate: '2026-12-30',
          accountName: 'Dime! USD',
        },
        // DIVIDEND missing taxWithheld
        {
          txnType: 'DIVIDEND',
          ticker: 'SCHD',
          market: 'US',
          dividendGrossAmount: 10,
          totalAmount: 8.5,
          fee: 0,
          currency: 'USD',
          txnDate: '2026-12-30',
          accountName: 'Dime! USD',
        },
      ],
    },
    accounts
  )

  assert.equal(result.transactions[0].pricePerUnit, 200)
  assert.deepEqual(result.transactions[0].derivedFields, ['pricePerUnit'])
  assert.equal(result.transactions[1].quantity, 2)
  assert.deepEqual(result.transactions[1].derivedFields, ['quantity'])
  assert.equal(result.transactions[2].taxWithheld, 1.5)
  assert.deepEqual(result.transactions[2].derivedFields, ['taxWithheld'])
  console.log('✅ Test 3 Passed: Deterministic math derivation works for BUY, SELL, and DIVIDEND')
}

// Test 4: Math mismatch detection & validateExtractedTxn
{
  const result = normalizeExtraction(
    {
      transactions: [
        {
          txnType: 'BUY',
          ticker: 'NVDA',
          market: 'US',
          quantity: 2,
          pricePerUnit: 100,
          fee: 1,
          totalAmount: 250, // expected 201
          currency: 'USD',
          txnDate: '2026-12-30',
          accountName: 'Dime! USD',
        },
      ],
    },
    accounts
  )
  assert.equal(result.transactions[0].expectedTotalAmount, 201)
  assert.ok(result.transactions[0].issues.includes('ยอดรวมไม่ตรงกับสูตรคำนวณ'))

  const fixed = validateExtractedTxn({ ...result.transactions[0], totalAmount: 201 }, accounts)
  assert.equal(fixed.issues.length, 0)
  assert.equal(fixed.expectedTotalAmount, null)
  console.log('✅ Test 4 Passed: Math mismatch detected and clears when corrected')
}

// Test 5: Duplicate detection (DB signature, DB brokerReference, intra-batch)
{
  const result = normalizeExtraction(
    {
      transactions: [
        // Matches DB by date+ticker+amount
        {
          txnType: 'BUY',
          ticker: 'AAPL',
          market: 'US',
          quantity: 1,
          pricePerUnit: 200,
          fee: 0,
          totalAmount: 200,
          currency: 'USD',
          txnDate: '2026-12-30T10:00:00+07:00',
          accountName: 'Dime! USD',
        },
        // Matches DB dividend by brokerReference
        {
          txnType: 'DIVIDEND',
          ticker: 'SCB',
          market: 'TH',
          dividendGrossAmount: 100,
          taxWithheld: 10,
          totalAmount: 90,
          currency: 'THB',
          txnDate: '2026-12-31',
          brokerReference: 'REF-123',
          accountName: 'Dime! Save',
        },
        // Intra-batch duplicate pair
        {
          txnType: 'BUY',
          ticker: 'MSFT',
          market: 'US',
          quantity: 1,
          pricePerUnit: 400,
          fee: 1,
          totalAmount: 401,
          currency: 'USD',
          txnDate: '2026-12-30T11:00:00+07:00',
          accountName: 'Dime! USD',
        },
        {
          txnType: 'BUY',
          ticker: 'MSFT',
          market: 'US',
          quantity: 1,
          pricePerUnit: 400,
          fee: 1,
          totalAmount: 401,
          currency: 'USD',
          txnDate: '2026-12-30T11:05:00+07:00',
          accountName: 'Dime! USD',
        },
      ],
    },
    accounts,
    undefined,
    {
      existingTransactions: [
        { id: 'ex-1', ticker: 'AAPL', market: 'US', txnType: 'BUY', bangkokDate: '2026-12-30', totalAmount: 200 },
        { id: 'ex-2', ticker: 'SCB.BK', market: 'TH', txnType: 'DIVIDEND', bangkokDate: '2026-12-20', totalAmount: 90, brokerReference: 'REF-123' },
      ],
    }
  )

  assert.equal(result.transactions[0].possibleDuplicate, true)
  assert.equal(result.transactions[0].duplicateReason, 'พบรายการยอดและวันเดียวกันในประวัติแล้ว')
  assert.equal(result.transactions[1].possibleDuplicate, true)
  assert.equal(result.transactions[1].duplicateReason, 'เลขอ้างอิงนี้มีในประวัติแล้ว')
  assert.equal(result.transactions[2].possibleDuplicate, false)
  assert.equal(result.transactions[3].possibleDuplicate, true)
  assert.equal(result.transactions[3].duplicateReason, 'ซ้ำกับรายการก่อนหน้าในชุดนี้')
  assert.match(result.summary, /พร้อมบันทึก 1/)
  assert.match(result.summary, /อาจซ้ำ 3/)
  console.log('✅ Test 5 Passed: Duplicate detection catches DB history, brokerReference, and intra-batch dupes')
}

console.log('\n🎉 All AI Transaction Extraction Tests Passed!')
