/**
 * lib/export/export.test.ts
 * Test Excel generation for Tax Report and Transactions
 */

import { calculateTaxReportFIFO, TaxTxnInput } from '../analytics/tax-fifo'
import { exportTaxReportToExcel } from './tax-excel-export'
import { exportTransactionsToExcel, TransactionExportItem } from './transactions-excel-export'
import assert from 'assert'
import fs from 'fs'
import * as XLSX from 'xlsx-js-style'

async function runExportTests() {
  console.log('🧪 Testing Excel Export Engine...\n')

  const sampleTxns: TaxTxnInput[] = [
    {
      id: 'tx-1',
      assetId: 'aapl',
      ticker: 'AAPL',
      assetName: 'Apple Inc.',
      market: 'US',
      assetType: 'stock',
      currency: 'USD',
      txnDate: new Date('2026-01-15T10:00:00Z'),
      txnType: 'BUY',
      quantity: 10,
      pricePerUnit: 180,
      fee: 2,
      taxWithheld: 0,
      totalAmount: 1802,
      accountName: 'Dime! Wallet',
    },
    {
      id: 'tx-2',
      assetId: 'aapl',
      ticker: 'AAPL',
      assetName: 'Apple Inc.',
      market: 'US',
      assetType: 'stock',
      currency: 'USD',
      txnDate: new Date('2026-05-20T10:00:00Z'),
      txnType: 'DIVIDEND',
      quantity: 10,
      pricePerUnit: 0.25,
      fee: 0.02,
      taxWithheld: 0.38,
      totalAmount: 2.10,
      accountName: 'Dime! Wallet',
    },
    {
      id: 'tx-3',
      assetId: 'aapl',
      ticker: 'AAPL',
      assetName: 'Apple Inc.',
      market: 'US',
      assetType: 'stock',
      currency: 'USD',
      txnDate: new Date('2026-08-10T10:00:00Z'),
      txnType: 'SELL',
      quantity: 10,
      pricePerUnit: 220,
      fee: 5,
      taxWithheld: 0,
      totalAmount: 2195,
      accountName: 'Dime! Wallet',
    },
    {
      id: 'tx-4',
      assetId: 'ptt',
      ticker: 'PTT',
      assetName: 'PTT Public Co., Ltd.',
      market: 'TH',
      assetType: 'stock',
      currency: 'THB',
      txnDate: new Date('2026-02-01T10:00:00Z'),
      txnType: 'BUY',
      quantity: 1000,
      pricePerUnit: 32,
      fee: 50,
      taxWithheld: 0,
      totalAmount: 32050,
      accountName: 'InnovestX TH',
    },
    {
      id: 'tx-5',
      assetId: 'ptt',
      ticker: 'PTT',
      assetName: 'PTT Public Co., Ltd.',
      market: 'TH',
      assetType: 'stock',
      currency: 'THB',
      txnDate: new Date('2026-09-01T10:00:00Z'),
      txnType: 'SELL',
      quantity: 1000,
      pricePerUnit: 36,
      fee: 60,
      taxWithheld: 0,
      totalAmount: 35940,
      accountName: 'InnovestX TH',
    },
  ]

  const report = {
    ...calculateTaxReportFIFO([...sampleTxns, {
      ...sampleTxns[0], id: 'tx-unmatched', assetId: 'incomplete-asset', ticker: 'MISSING',
      txnDate: new Date('2026-10-01T10:00:00Z'), txnType: 'SELL', quantity: 3, pricePerUnit: 20, totalAmount: 60,
    }, {
      ...sampleTxns[1], id: 'net-only', ticker: 'NET-ONLY', assetId: 'net-only', dividendNetOnly: true,
      fee: 0, taxWithheld: 0, totalAmount: 30, quantity: 0, pricePerUnit: 0,
    }], 2026, 35.5),
    fxReference: { source: 'estimate' as const, asOf: null },
  }

  // 1. Test Tax Excel generation
  const taxFile = await exportTaxReportToExcel(report, {
    selectedYear: 2026,
    usdThbRate: report.usdThbRate,
    repatriated: true,
    aiExplanation: 'กำไรจากหุ้น AAPL ในปี 2569 จำนวน $393 เทียบได้ประมาณ ฿13,951.50',
    userName: 'ทดสอบ ผู้ลงทุน',
  })

  assert.ok(fs.existsSync(taxFile), 'Tax Excel file should be created')
  const workbook = XLSX.readFile(taxFile)
  for (const sheetName of workbook.SheetNames.slice(0, 3)) {
    assert.match(String(workbook.Sheets[sheetName].A2?.v), /35\.50 THB · ค่าประมาณจากระบบ/)
  }
  const dividendSheetName = workbook.SheetNames.find(name => name.includes('Dividends'))!
  const dividendRows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[dividendSheetName], { header: 1 })
  const documented = dividendRows.find(row => row[2] === 'AAPL')
  assert.equal(documented?.[7], 2.5)
  assert.equal(documented?.[9], 2.1)
  assert.equal(documented?.[15], 0.02)
  const netOnly = dividendRows.find(row => row[2] === 'NET-ONLY')
  assert.ok(netOnly?.[7] == null || netOnly[7] === '')
  assert.equal(netOnly?.[9], 30)
  const incompleteSheet = workbook.Sheets['รายการที่ขาดต้นทุน']
  assert.equal(incompleteSheet?.B4?.v, 'MISSING')
  assert.equal(incompleteSheet?.E4?.v, 3)
  console.log(`✅ Generated Tax Report Excel: ${taxFile} (${fs.statSync(taxFile).size} bytes)`)

  // 2. Test Transactions Excel generation
  const transactionItems: TransactionExportItem[] = sampleTxns.map((t) => ({
    id: t.id,
    txnDate: t.txnDate,
    txnType: t.txnType,
    quantity: t.quantity,
    pricePerUnit: t.pricePerUnit,
    fee: t.fee,
    taxWithheld: t.taxWithheld,
    totalAmount: t.totalAmount,
    account: { accountName: t.accountName || 'บัญชีหลัก', currency: t.currency },
    asset: {
      ticker: t.ticker,
      assetName: t.assetName,
      assetType: t.assetType,
      market: t.market,
      currency: t.currency,
    },
  }))

  const txnFile = await exportTransactionsToExcel(transactionItems, {
    userName: 'ทดสอบ ผู้ลงทุน',
  })

  assert.ok(fs.existsSync(txnFile), 'Transactions Excel file should be created')
  console.log(`✅ Generated Transactions Excel: ${txnFile} (${fs.statSync(txnFile).size} bytes)`)

  // Cleanup test files
  if (fs.existsSync(taxFile)) fs.unlinkSync(taxFile)
  if (fs.existsSync(txnFile)) fs.unlinkSync(txnFile)
  console.log('🧹 Cleaned up temporary test files')
  console.log('🎉 ALL EXCEL EXPORT TESTS PASSED!')
}

runExportTests().catch((err) => {
  console.error('❌ Test failed:', err)
  process.exit(1)
})
