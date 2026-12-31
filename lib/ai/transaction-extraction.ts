import { getTransactionNetAmount } from '../analytics/cash-ledger'
import { normalizeGoldTicker } from '../market-data/gold'
import { hasNonemptyText, isModelRecord } from './model-contracts'

export interface ExtractionAccount {
  id: string
  accountName: string
  currency: string
  accountType: string
}

export interface ExistingTxnSignature {
  id: string
  ticker: string
  market: string
  txnType: string
  bangkokDate: string
  totalAmount: number
  brokerReference?: string | null
}

export interface KnownAssetMeta {
  ticker: string
  assetName: string
  market: 'US' | 'TH' | 'CRYPTO'
  assetType: 'stock' | 'fund' | 'crypto' | 'bond' | 'gold'
  currency: string
}

export type AccountMatchSource = 'explicit' | 'fuzzy' | 'portfolio' | 'single_currency' | null

export interface NormalizeExtractionOptions {
  preferredAccountByAssetKey?: Record<string, string>
  knownAssetsByTicker?: Record<string, KnownAssetMeta>
  existingTransactions?: ExistingTxnSignature[]
  autoMatchSingleCurrencyAccount?: boolean
}

export interface ValidatedTxnLike {
  txnType: 'BUY' | 'SELL' | 'DIVIDEND' | 'FEE' | 'DEPOSIT' | 'WITHDRAW'
  ticker?: string | null
  market?: 'TH' | 'US' | 'CRYPTO' | null
  quantity?: number | null
  pricePerUnit?: number | null
  fee?: number | null
  taxWithheld?: number | null
  dividendGrossAmount?: number | null
  totalAmount?: number | null
  currency?: string | null
  txnDate?: string | null
  matchedAccountId?: string | null
}

export interface ExtractionValidationResult {
  issues: string[]
  expectedTotalAmount: number | null
}

export function isExtractionEnvelope(value: unknown): value is Record<string, unknown> & {
  transactions: unknown[]
  cashBalances?: unknown[]
} {
  return isModelRecord(value) && Array.isArray(value.transactions)
    && (value.cashBalances === undefined || Array.isArray(value.cashBalances))
}

const txnTypes = ['BUY', 'SELL', 'DIVIDEND', 'FEE', 'DEPOSIT', 'WITHDRAW'] as const
const markets = ['TH', 'US', 'CRYPTO'] as const
const assetTypes = ['stock', 'fund', 'crypto', 'bond', 'gold'] as const

const bangkokDateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Bangkok',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function enumValue<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return values.find((item) => item === value)
}

function optionalNumber(value: unknown, allowNegative = false) {
  const num = typeof value === 'number' || hasNonemptyText(value) ? Number(value) : NaN
  return Number.isFinite(num) && (allowNegative || num >= 0) ? num : null
}

function readDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null
  const datePart = value.slice(0, 10)
  const midnight = new Date(`${datePart}T00:00:00Z`)
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== datePart) return null
  return Number.isFinite(Date.parse(value)) ? value : null
}

function toBangkokDateKey(value: string | null | undefined): string | null {
  if (!value) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  return bangkokDateFmt.format(new Date(ms))
}

function stripThaiSuffix(ticker: string, market?: string | null): string {
  const upper = ticker.trim().toUpperCase()
  return market === 'TH' ? upper.replace(/\.BK$/i, '') : upper
}

function normalizeAlnum(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u0E00-\u0E7F]/g, '')
}

export function validateExtractedTxn(
  txn: ValidatedTxnLike,
  accounts: Array<Pick<ExtractionAccount, 'id' | 'currency'>>
): ExtractionValidationResult {
  const issues: string[] = []
  let expectedTotalAmount: number | null = null

  const account = txn.matchedAccountId
    ? accounts.find((a) => a.id === txn.matchedAccountId)
    : undefined
  const curr = txn.currency ? txn.currency.toUpperCase() : null
  if (!account || (curr && account.currency.toUpperCase() !== curr)) {
    issues.push('เลือกบัญชีให้ตรงสกุลเงิน')
  }

  if (!txn.txnDate || !Number.isFinite(Date.parse(txn.txnDate))) {
    issues.push('ขาดวันที่ทำรายการ')
  }

  const isCashFlow =
    txn.txnType === 'FEE' || txn.txnType === 'DEPOSIT' || txn.txnType === 'WITHDRAW'
  if (!isCashFlow && !(txn.ticker && txn.ticker.trim())) {
    issues.push('ขาดชื่อย่อสินทรัพย์')
  }

  const qty = txn.quantity ?? 0
  const price = txn.pricePerUnit ?? 0
  const fee = txn.fee ?? 0
  const tax = txn.taxWithheld ?? 0
  const total = txn.totalAmount ?? null

  if (txn.txnType === 'BUY' || txn.txnType === 'SELL') {
    if (!(qty > 0) || !(price > 0)) {
      issues.push('ขาดจำนวนหรือราคาต่อหน่วย')
    } else if (total !== null) {
      const expected = Number(getTransactionNetAmount(txn.txnType, qty, price, fee, tax).toFixed(2))
      if (Math.abs(expected - total) > 0.02) {
        issues.push('ยอดรวมไม่ตรงกับสูตรคำนวณ')
        expectedTotalAmount = expected
      }
    }
  } else if (txn.txnType === 'DIVIDEND') {
    if (txn.dividendGrossAmount !== undefined && txn.dividendGrossAmount !== null) {
      const expected = Number((txn.dividendGrossAmount - tax - fee).toFixed(2))
      if (expected < 0) {
        issues.push('ยอดสุทธิติดลบ ตรวจภาษี/ค่าธรรมเนียม')
      } else if (total !== null && Math.abs(expected - total) > 0.02) {
        issues.push('ยอดสุทธิไม่ตรงกับยอดก่อนหัก − ภาษี')
        expectedTotalAmount = expected
      }
    } else if (!(total !== null && total > 0) && !(qty > 0 && price > 0)) {
      issues.push('ระบุยอดปันผลก่อนหักหรือยอดสุทธิ')
    }
  } else if (isCashFlow) {
    if (!(total !== null && total > 0)) {
      issues.push('ระบุยอดเงิน')
    }
  }

  return { issues, expectedTotalAmount }
}

export function normalizeExtraction(
  raw: unknown,
  accounts: ExtractionAccount[],
  imageCount?: number,
  options?: NormalizeExtractionOptions
) {
  if (!isExtractionEnvelope(raw)) {
    throw new Error('โครงสร้างผลอ่านธุรกรรมไม่ถูกต้อง')
  }

  const matchAccount = (
    item: Record<string, unknown>,
    currency: string | null,
    ticker?: string | null,
    market?: string | null
  ): { account: ExtractionAccount | null; source: AccountMatchSource } => {
    const inCurrency = currency
      ? accounts.filter((account) => account.currency.toUpperCase() === currency)
      : []
    const rawName = typeof item.accountName === 'string' ? item.accountName.trim() : ''
    const lowerName = rawName.toLowerCase()

    // Strict ownership verification whenever model supplies an account ID
    if (hasNonemptyText(item.matchedAccountId)) {
      const account = inCurrency.find((candidate) => candidate.id === item.matchedAccountId)
      const ok = account && (!lowerName || account.accountName.trim().toLowerCase() === lowerName)
      return ok ? { account, source: 'explicit' } : { account: null, source: null }
    }

    // 1. Exact case-insensitive name match
    if (lowerName) {
      const exactMatches = inCurrency.filter(
        (account) => account.accountName.trim().toLowerCase() === lowerName
      )
      if (exactMatches.length === 1) {
        return { account: exactMatches[0], source: 'explicit' }
      }

      // 2. Normalized alphanumeric fuzzy match (e.g. "Dime USD" -> "Dime! USD") or unique substring
      const normName = normalizeAlnum(rawName)
      if (normName) {
        const fuzzyExact = inCurrency.filter(
          (account) => normalizeAlnum(account.accountName) === normName
        )
        if (fuzzyExact.length === 1) {
          return { account: fuzzyExact[0], source: 'fuzzy' }
        }
        const fuzzySub = inCurrency.filter((account) => {
          const normAcc = normalizeAlnum(account.accountName)
          return normAcc.length > 0 && (normAcc.includes(normName) || normName.includes(normAcc))
        })
        if (fuzzySub.length === 1) {
          return { account: fuzzySub[0], source: 'fuzzy' }
        }
      }
    }

    // 3. Portfolio preferred account lookup
    if (ticker && options?.preferredAccountByAssetKey) {
      const upperTicker = ticker.trim().toUpperCase()
      const baseTicker = stripThaiSuffix(upperTicker, market)
      const candidateId =
        (market ? options.preferredAccountByAssetKey[`${upperTicker}_${market}`] : undefined) ||
        options.preferredAccountByAssetKey[upperTicker] ||
        options.preferredAccountByAssetKey[baseTicker]
      if (candidateId) {
        const found = inCurrency.find((account) => account.id === candidateId)
        if (found) {
          return { account: found, source: 'portfolio' }
        }
      }
    }

    // 4. Single account in that currency
    if (options?.autoMatchSingleCurrencyAccount && inCurrency.length === 1) {
      return { account: inCurrency[0], source: 'single_currency' }
    }

    return { account: null, source: null }
  }

  const seenBatchKeys = new Set<string>()
  const existingTxns = options?.existingTransactions ?? []

  const transactions = raw.transactions.slice(0, 250).flatMap((item, index) => {
    if (!isModelRecord(item)) return []
    const txnType = enumValue(txnTypes, item.txnType)
    if (!txnType) return []

    const rawTicker = hasNonemptyText(item.ticker) ? item.ticker.trim().toUpperCase().slice(0, 32) : null
    const rawAssetType = enumValue(assetTypes, item.assetType)
    const rawMarket = enumValue(markets, item.market) ?? null
    const rawCurrency =
      typeof item.currency === 'string' && /^[A-Z]{3}$/i.test(item.currency)
        ? item.currency.toUpperCase()
        : null

    // Portfolio asset metadata lookup
    const knownMeta =
      rawTicker && options?.knownAssetsByTicker
        ? options.knownAssetsByTicker[rawTicker] ||
          options.knownAssetsByTicker[rawTicker.replace(/\.BK$/i, '')]
        : undefined

    const gold = rawTicker ? normalizeGoldTicker(rawTicker, rawAssetType ?? knownMeta?.assetType, rawCurrency ?? undefined) : null

    const ticker = gold?.ticker ?? knownMeta?.ticker ?? rawTicker
    let market: 'TH' | 'US' | 'CRYPTO' | null = gold?.market ?? rawMarket ?? knownMeta?.market ?? null
    const assetType: 'stock' | 'fund' | 'crypto' | 'bond' | 'gold' | null = gold
      ? 'gold'
      : rawAssetType ?? knownMeta?.assetType ?? null
    let currency: string | null = gold?.currency ?? rawCurrency ?? knownMeta?.currency ?? null

    if (!market && currency) {
      if (currency === 'THB') market = 'TH'
      else if (currency === 'USD') market = 'US'
    }
    if (!currency && market) {
      if (market === 'TH') currency = 'THB'
      else if (market === 'US' || market === 'CRYPTO') currency = 'USD'
    }

    const assetName =
      gold?.assetName ??
      (hasNonemptyText(item.assetName)
        ? item.assetName.trim().slice(0, 160)
        : knownMeta?.assetName ?? ticker)

    const { account, source: accountMatchSource } = matchAccount(item, currency, ticker, market)

    let quantity = optionalNumber(item.quantity)
    let pricePerUnit = optionalNumber(item.pricePerUnit)
    const fee = optionalNumber(item.fee)
    let taxWithheld = optionalNumber(item.taxWithheld)
    let dividendGrossAmount =
      txnType === 'DIVIDEND' ? optionalNumber(item.dividendGrossAmount) ?? undefined : undefined
    const brokerReference =
      txnType === 'DIVIDEND' && hasNonemptyText(item.brokerReference)
        ? item.brokerReference.trim().slice(0, 120)
        : undefined
    let totalAmount = optionalNumber(item.totalAmount)
    const txnDate = readDate(item.txnDate)

    // Deterministic arithmetic reconciliation
    const derivedFields: string[] = []
    const f = fee ?? 0
    const t = taxWithheld ?? 0

    if (txnType === 'BUY' || txnType === 'SELL') {
      if (quantity !== null && quantity > 0 && pricePerUnit !== null && pricePerUnit > 0 && totalAmount === null) {
        totalAmount = Number(getTransactionNetAmount(txnType, quantity, pricePerUnit, f, t).toFixed(2))
        derivedFields.push('totalAmount')
      } else if (quantity !== null && quantity > 0 && pricePerUnit === null && totalAmount !== null && totalAmount > 0) {
        const gross = txnType === 'BUY' ? totalAmount - f : totalAmount + f + t
        if (gross > 0) {
          pricePerUnit = Number((gross / quantity).toFixed(6))
          derivedFields.push('pricePerUnit')
        }
      } else if (quantity === null && pricePerUnit !== null && pricePerUnit > 0 && totalAmount !== null && totalAmount > 0) {
        const gross = txnType === 'BUY' ? totalAmount - f : totalAmount + f + t
        if (gross > 0) {
          quantity = Number((gross / pricePerUnit).toFixed(6))
          derivedFields.push('quantity')
        }
      }
    } else if (txnType === 'DIVIDEND') {
      if (dividendGrossAmount !== undefined && totalAmount === null) {
        totalAmount = Math.max(0, Number((dividendGrossAmount - t - f).toFixed(2)))
        derivedFields.push('totalAmount')
      } else if (
        dividendGrossAmount !== undefined &&
        totalAmount !== null &&
        (taxWithheld === null || taxWithheld === 0) &&
        dividendGrossAmount - totalAmount - f > 0.005
      ) {
        taxWithheld = Number((dividendGrossAmount - totalAmount - f).toFixed(2))
        derivedFields.push('taxWithheld')
      } else if (
        dividendGrossAmount === undefined &&
        totalAmount !== null &&
        t > 0 &&
        !(quantity && pricePerUnit)
      ) {
        dividendGrossAmount = Number((totalAmount + t + f).toFixed(2))
        derivedFields.push('dividendGrossAmount')
      } else if (
        quantity !== null &&
        quantity > 0 &&
        pricePerUnit !== null &&
        pricePerUnit > 0 &&
        dividendGrossAmount === undefined &&
        totalAmount === null
      ) {
        totalAmount = Math.max(0, Number((quantity * pricePerUnit - t - f).toFixed(2)))
        derivedFields.push('totalAmount')
      }
    } else if (txnType === 'FEE' || txnType === 'DEPOSIT' || txnType === 'WITHDRAW') {
      if (totalAmount === null) {
        const candidate = txnType === 'FEE' ? fee : pricePerUnit
        if (candidate !== null && candidate > 0) {
          totalAmount = candidate
          derivedFields.push('totalAmount')
        }
      }
    }

    const validation = validateExtractedTxn(
      {
        txnType,
        ticker,
        market,
        quantity,
        pricePerUnit,
        fee,
        taxWithheld,
        dividendGrossAmount,
        totalAmount,
        currency,
        txnDate,
        matchedAccountId: account?.id ?? null,
      },
      accounts
    )

    // Duplicate detection (DB & intra-batch)
    let possibleDuplicate = false
    let duplicateReason: string | null = null
    const baseTicker = ticker ? stripThaiSuffix(ticker, market) : ''
    const dateKey = toBangkokDateKey(txnDate)

    if (existingTxns.length > 0 && baseTicker) {
      if (txnType === 'DIVIDEND' && brokerReference) {
        const refMatch = existingTxns.find(
          (ex) =>
            ex.txnType === 'DIVIDEND' &&
            stripThaiSuffix(ex.ticker, ex.market) === baseTicker &&
            ex.brokerReference &&
            ex.brokerReference === brokerReference
        )
        if (refMatch) {
          possibleDuplicate = true
          duplicateReason = 'เลขอ้างอิงนี้มีในประวัติแล้ว'
        }
      }
      if (!possibleDuplicate && dateKey && totalAmount !== null) {
        const sigMatch = existingTxns.find(
          (ex) =>
            ex.txnType === txnType &&
            stripThaiSuffix(ex.ticker, ex.market) === baseTicker &&
            ex.bangkokDate === dateKey &&
            Math.abs(ex.totalAmount - totalAmount) <= 0.02
        )
        if (sigMatch) {
          possibleDuplicate = true
          duplicateReason = 'พบรายการยอดและวันเดียวกันในประวัติแล้ว'
        }
      }
    }

    if (baseTicker && dateKey && totalAmount !== null) {
      const batchKey = `${baseTicker}|${txnType}|${dateKey}|${totalAmount.toFixed(2)}|${(quantity ?? 0).toFixed(4)}`
      if (seenBatchKeys.has(batchKey)) {
        if (!possibleDuplicate) {
          possibleDuplicate = true
          duplicateReason = 'ซ้ำกับรายการก่อนหน้าในชุดนี้'
        }
      } else {
        seenBatchKeys.add(batchKey)
      }
    }

    return [{
      id: `txn_${index + 1}`,
      sourceImageIndex: Number.isInteger(item.sourceImageIndex) && Number(item.sourceImageIndex) >= 0 && Number(item.sourceImageIndex) < (imageCount ?? 0)
        ? Number(item.sourceImageIndex) : null,
      txnType,
      ticker,
      assetName,
      market,
      assetType,
      quantity,
      pricePerUnit,
      fee,
      taxWithheld,
      dividendGrossAmount,
      brokerReference,
      totalAmount,
      currency,
      txnDate,
      matchedAccountId: account?.id ?? null,
      accountName: account?.accountName ?? (hasNonemptyText(item.accountName) ? item.accountName.trim().slice(0, 120) : null),
      accountMatchSource,
      derivedFields,
      issues: validation.issues,
      expectedTotalAmount: validation.expectedTotalAmount,
      possibleDuplicate,
      duplicateReason,
      note: hasNonemptyText(item.note) ? item.note.trim().slice(0, 300) : '',
    }]
  })

  const cashBalances = (raw.cashBalances ?? []).slice(0, 80).flatMap((item) => {
    if (!isModelRecord(item)) return []
    const amount = optionalNumber(item.cashAmount, true)
    const currency = typeof item.currency === 'string' && /^[A-Z]{3}$/i.test(item.currency) ? item.currency.toUpperCase() : null
    if (amount === null || !currency) return []
    const { account } = matchAccount(item, currency)
    return [{
      matchedAccountId: account?.id ?? null,
      accountName: account?.accountName ?? (hasNonemptyText(item.accountName) ? item.accountName.trim().slice(0, 120) : null),
      accountType: account?.accountType ?? enumValue(['bank', 'brokerage', 'cash'], item.accountType) ?? null,
      cashAmount: amount,
      currency,
      accruedInterest: optionalNumber(item.accruedInterest),
      interestDays: optionalNumber(item.interestDays),
      balanceDate: readDate(item.balanceDate),
    }]
  })

  const duplicateCount = transactions.filter((txn) => txn.possibleDuplicate).length
  const issueCount = transactions.filter((txn) => !txn.possibleDuplicate && txn.issues.length > 0).length
  const readyCount = transactions.length - duplicateCount - issueCount

  const summary =
    transactions.length > 0 && (duplicateCount > 0 || issueCount > 0)
      ? `พบ ${transactions.length} รายการ (พร้อมบันทึก ${readyCount}${
          issueCount > 0 ? `, ต้องตรวจ ${issueCount}` : ''
        }${duplicateCount > 0 ? `, อาจซ้ำ ${duplicateCount}` : ''})${
          cashBalances.length > 0 ? ` และ ${cashBalances.length} บัญชีเงินสด` : ''
        }`
      : `พบ ${transactions.length} รายการธุรกรรมและ ${cashBalances.length} รายการยอดเงินสด กรุณาตรวจข้อมูลก่อนบันทึก`

  return {
    transactions,
    cashBalances,
    summary,
  }
}
