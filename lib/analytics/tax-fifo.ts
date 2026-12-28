/**
 * lib/analytics/tax-fifo.ts
 * FIFO (First-In-First-Out) cost basis and tax report calculation engine.
 * Separates into 3 categories according to Thai Revenue Department rules:
 * 1. Dividends & Withheld Tax
 * 2. Thai SET Capital Gains (tax exempt for individuals)
 * 3. Foreign Stocks & Crypto Realized Capital Gains
 *
 * All values are stored in BOTH native currency (USD/THB) and THB equivalent
 * so the UI can display correctly in either mode.
 */

import {
  StockSplitEvent,
  getSplitMultiplier,
  mergeTxnsAndSplits,
  toSplitsMap,
} from './stock-splits'

export interface TaxTxnInput {
  id: string
  assetId: string
  ticker: string
  assetName: string
  market: string   // 'TH' | 'US' | 'CRYPTO'
  assetType: string // 'stock' | 'fund' | 'crypto' | 'bond' | 'gold'
  currency: string  // 'USD' | 'THB'
  txnDate: Date | string
  txnType: string  // 'BUY' | 'SELL' | 'DIVIDEND'
  quantity: number
  pricePerUnit: number
  fee: number
  taxWithheld: number
  totalAmount: number
  dividendGrossAmount?: number | null
  dividendNetOnly?: boolean
  accountName?: string
}

export interface FifoLot {
  date: Date
  quantity: number
  pricePerUnit: number
  fee: number
}

export interface RealizedTrade {
  sellDate: Date
  ticker: string
  assetName?: string
  assetType?: string
  accountName?: string
  market: string
  currency: string      // native currency of the asset ('USD' | 'THB')
  quantity: number
  sellPrice: number     // in native currency
  sellProceeds: number  // in native currency
  costBasis: number     // in native currency
  realizedGain: number  // in native currency
  sellProceedsTHB: number  // converted to THB
  costBasisTHB: number     // converted to THB
  realizedGainTHB: number  // converted to THB
  fee: number
  returnPercent?: number
}

export interface DividendItem {
  date: Date
  ticker: string
  assetName?: string
  accountName?: string
  market?: string
  currency: string     // native currency ('USD' | 'THB')
  amount: number       // gross in native currency
  taxWithheld: number  // in native currency
  amountTHB: number    // gross converted to THB
  taxWithheldTHB: number
  netAmount: number
  netAmountTHB: number
  fee: number
  feeTHB: number
  netOnly: boolean
  taxRatePercent?: number
}

export interface TaxFxReference {
  source: 'Frankfurter' | 'cache' | 'identity' | 'estimate'
  asOf: string | null
}

export function formatTaxFxReference(reference?: TaxFxReference) {
  if (reference?.source === 'estimate') return 'ค่าประมาณจากระบบ'
  if (reference?.source === 'Frankfurter' && reference.asOf) {
    return `Frankfurter · ${new Date(reference.asOf).toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok' })}`
  }
  if (reference?.source === 'Frankfurter') return 'Frankfurter · ไม่ทราบวันที่อ้างอิง'
  if (reference?.source === 'cache') return 'ข้อมูลที่บันทึกไว้ · ไม่ทราบวันที่อ้างอิง'
  return 'ไม่ทราบแหล่งและวันที่อ้างอิง'
}

export interface IncompleteTaxSale {
  id: string
  sellDate: Date
  ticker: string
  accountName?: string
  market: string
  assetType: string
  currency: string
  quantity: number
  unmatchedQuantity: number
  sellProceeds: number
}

export interface TaxReportSummary {
  year: number
  usdThbRate: number  // exchange rate used for conversion
  fxReference?: TaxFxReference
  incompleteSales: IncompleteTaxSale[]
  dividends: {
    // Native currency totals (USD for US stocks, THB for Thai)
    totalDividendGrossUSD: number
    totalTaxWithheldUSD: number
    totalDividendNetUSD: number
    totalDividendGrossTHB: number
    totalTaxWithheldTHB: number
    totalDividendNetTHB: number
    netOnlyCount: number
    items: DividendItem[]
  }
  thaiSetCapitalGains: {
    totalRealizedGain: number  // THB (Thai stocks are always THB)
    totalVolume: number        // THB
    totalCost: number          // THB
    taxExempt: boolean         // true for individuals in Thailand
    trades: RealizedTrade[]
  }
  foreignAndCryptoGains: {
    // USD figures (native)
    totalRealizedGainUSD: number
    totalProceedsUSD: number
    totalCostUSD: number
    totalGrossGainsUSD: number
    totalGrossLossesUSD: number
    // THB equivalents (converted with FX rate)
    totalRealizedGainTHB: number
    totalProceedsTHB: number
    totalCostTHB: number
    totalGrossGainsTHB: number
    totalGrossLossesTHB: number
    trades: RealizedTrade[]
  }
}

export function calculateTaxReportFIFO(
  transactions: TaxTxnInput[],
  taxYear: number,
  usdThbRate = 35.5,  // current exchange rate for conversion
  splitsByAsset?: Map<string, StockSplitEvent[]> | Record<string, StockSplitEvent[]>
): TaxReportSummary {
  // Sort all transactions chronologically and merge stock split events (SPLIT before same-day TXN)
  const sorted = [...transactions].sort(
    (a, b) => new Date(a.txnDate).getTime() - new Date(b.txnDate).getTime()
  )
  const splitsMap = toSplitsMap(splitsByAsset)
  const allSplits: StockSplitEvent[] = []
  for (const list of splitsMap.values()) {
    allSplits.push(...list)
  }
  const timeline = mergeTxnsAndSplits(sorted, allSplits)

  // Map of assetId -> FIFO queue of buy lots
  const buyLots = new Map<string, FifoLot[]>()

  const summary: TaxReportSummary = {
    year: taxYear,
    usdThbRate,
    incompleteSales: [],
    dividends: {
      totalDividendGrossUSD: 0,
      totalTaxWithheldUSD: 0,
      totalDividendNetUSD: 0,
      totalDividendGrossTHB: 0,
      totalTaxWithheldTHB: 0,
      totalDividendNetTHB: 0,
      netOnlyCount: 0,
      items: [],
    },
    thaiSetCapitalGains: {
      totalRealizedGain: 0,
      totalVolume: 0,
      totalCost: 0,
      taxExempt: true,
      trades: [],
    },
    foreignAndCryptoGains: {
      totalRealizedGainUSD: 0,
      totalProceedsUSD: 0,
      totalCostUSD: 0,
      totalGrossGainsUSD: 0,
      totalGrossLossesUSD: 0,
      totalRealizedGainTHB: 0,
      totalProceedsTHB: 0,
      totalCostTHB: 0,
      totalGrossGainsTHB: 0,
      totalGrossLossesTHB: 0,
      trades: [],
    },
  }

  for (const event of timeline) {
    if (event.kind === 'SPLIT') {
      const split = event.split
      const lots = buyLots.get(split.assetId)
      const mult = getSplitMultiplier(split)
      if (lots && mult !== 1) {
        for (const lot of lots) {
          lot.quantity *= mult
          lot.pricePerUnit /= mult
          // Keep lot.fee unchanged (it represents total commission paid for this lot)
        }
      }
      continue
    }

    const txn = event.txn
    const txnDate = new Date(txn.txnDate)
    const year = Number(
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric' }).format(
        txnDate
      )
    )
    const assetId = txn.assetId
    const isUSD = txn.currency
      ? txn.currency.toUpperCase() === 'USD'
      : txn.market === 'US' || txn.market === 'CRYPTO'
    const fxRate = isUSD ? usdThbRate : 1.0  // THB assets don't need conversion

    if (!buyLots.has(assetId)) {
      buyLots.set(assetId, [])
    }

    if (txn.txnType === 'BUY') {
      buyLots.get(assetId)!.push({
        date: txnDate,
        quantity: txn.quantity,
        pricePerUnit: txn.pricePerUnit,
        fee: txn.fee || 0,
      })
    } else if (txn.txnType === 'DIVIDEND') {
      if (year === taxYear) {
        // totalAmount is the net after tax (what the user actually receives)
        const netAmount = Number(txn.totalAmount)
        const withheld = Number(txn.taxWithheld || 0)
        const fee = Number(txn.fee || 0)
        const netOnly = txn.dividendNetOnly === true
        const gross = netOnly ? 0 : txn.dividendGrossAmount ?? (netAmount + withheld + fee)
        if (netOnly) summary.dividends.netOnlyCount++

        const grossTHB = gross * fxRate
        const withheldTHB = withheld * fxRate
        const netTHB = netAmount * fxRate

        if (isUSD) {
          summary.dividends.totalDividendGrossUSD += gross
          summary.dividends.totalTaxWithheldUSD += withheld
          summary.dividends.totalDividendNetUSD += netAmount
        }
        // Always accumulate THB equivalent
        summary.dividends.totalDividendGrossTHB += grossTHB
        summary.dividends.totalTaxWithheldTHB += withheldTHB
        summary.dividends.totalDividendNetTHB += netTHB

        const taxRate = gross > 0 ? (withheld / gross) * 100 : 0
        summary.dividends.items.push({
          date: txnDate,
          ticker: txn.ticker,
          assetName: txn.assetName,
          accountName: txn.accountName,
          market: txn.market,
          currency: isUSD ? 'USD' : 'THB',
          amount: gross,
          taxWithheld: withheld,
          amountTHB: grossTHB,
          taxWithheldTHB: withheldTHB,
          fee,
          feeTHB: fee * fxRate,
          netAmount,
          netAmountTHB: netTHB,
          netOnly,
          taxRatePercent: netOnly ? undefined : taxRate,
        })
      }
    } else if (txn.txnType === 'SELL') {
      let qtyToSell = txn.quantity
      let totalCostBasis = 0
      const lots = buyLots.get(assetId)!

      // Match against FIFO lots
      while (qtyToSell > 1e-9 && lots.length > 0) {
        const currentLot = lots[0]
        if (currentLot.quantity <= qtyToSell + 1e-12) {
          totalCostBasis += currentLot.quantity * currentLot.pricePerUnit + currentLot.fee
          qtyToSell = Math.max(0, qtyToSell - currentLot.quantity)
          lots.shift() // consumed lot entirely
        } else {
          // partially consume lot
          const fraction = qtyToSell / currentLot.quantity
          totalCostBasis += qtyToSell * currentLot.pricePerUnit + currentLot.fee * fraction
          currentLot.quantity -= qtyToSell
          currentLot.fee -= currentLot.fee * fraction
          qtyToSell = 0
        }
      }

      // Record trade if in the requested tax year
      if (year === taxYear) {
        const proceeds = txn.quantity * txn.pricePerUnit - (txn.fee || 0)
        if (qtyToSell > 1e-9) {
          summary.incompleteSales.push({
            id: txn.id, sellDate: txnDate, ticker: txn.ticker, accountName: txn.accountName,
            market: txn.market, assetType: txn.assetType, currency: isUSD ? 'USD' : 'THB',
            quantity: txn.quantity, unmatchedQuantity: qtyToSell, sellProceeds: proceeds,
          })
          continue
        }
        const realizedGain = proceeds - totalCostBasis

        const proceedsTHB = proceeds * fxRate
        const costBasisTHB = totalCostBasis * fxRate
        const realizedGainTHB = realizedGain * fxRate
        const returnPct = totalCostBasis > 0 ? (realizedGain / totalCostBasis) * 100 : 0

        const trade: RealizedTrade = {
          sellDate: txnDate,
          ticker: txn.ticker,
          assetName: txn.assetName,
          assetType: txn.assetType,
          accountName: txn.accountName,
          market: txn.market,
          currency: isUSD ? 'USD' : 'THB',
          quantity: txn.quantity,
          sellPrice: txn.pricePerUnit,
          sellProceeds: proceeds,
          costBasis: totalCostBasis,
          realizedGain,
          sellProceedsTHB: proceedsTHB,
          costBasisTHB,
          realizedGainTHB,
          fee: txn.fee || 0,
          returnPercent: returnPct,
        }

        if (txn.market === 'TH' || txn.assetType === 'gold') {
          summary.thaiSetCapitalGains.trades.push(trade)
          // For THB assets fxRate=1.0; for USD gold (e.g. Dime! Gold 99.99%), sum THB equivalents consistently
          summary.thaiSetCapitalGains.totalRealizedGain += realizedGainTHB
          summary.thaiSetCapitalGains.totalVolume += proceedsTHB
          summary.thaiSetCapitalGains.totalCost += costBasisTHB
        } else {
          // US Stocks, Crypto, Foreign
          summary.foreignAndCryptoGains.trades.push(trade)
          summary.foreignAndCryptoGains.totalRealizedGainUSD += realizedGain
          summary.foreignAndCryptoGains.totalProceedsUSD += proceeds
          summary.foreignAndCryptoGains.totalCostUSD += totalCostBasis
          summary.foreignAndCryptoGains.totalRealizedGainTHB += realizedGainTHB
          summary.foreignAndCryptoGains.totalProceedsTHB += proceedsTHB
          summary.foreignAndCryptoGains.totalCostTHB += costBasisTHB

          if (realizedGain >= 0) {
            summary.foreignAndCryptoGains.totalGrossGainsUSD += realizedGain
            summary.foreignAndCryptoGains.totalGrossGainsTHB += realizedGainTHB
          } else {
            summary.foreignAndCryptoGains.totalGrossLossesUSD += Math.abs(realizedGain)
            summary.foreignAndCryptoGains.totalGrossLossesTHB += Math.abs(realizedGainTHB)
          }
        }
      }
    }
  }

  return summary
}
