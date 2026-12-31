'use client'
import { prepareTransactionSubmit } from '@/lib/analytics/retryable-transaction-submit'
import { getTransactionNetAmount } from '@/lib/analytics/cash-ledger'

import React, { useState, useEffect, useRef, useMemo } from 'react'
import { createPortal } from 'react-dom'
import useSWR, { mutate } from 'swr'
import {
  validateExtractedTxn,
  type AccountMatchSource,
  type normalizeExtraction,
} from '@/lib/ai/transaction-extraction'
import {
  X,
  Sparkles,
  ArrowRight,
  Check,
  AlertCircle,
  Loader2,
  Layers,
  Wallet,
  HelpCircle,
  Plus,
  UploadCloud,
  Image as ImageIcon,
  Trash2,
  Calendar,
  DollarSign,
  TrendingUp,
  TrendingDown,
  Coins,
  CheckSquare,
  Square,
  Edit2,
  Calculator,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Search,
} from 'lucide-react'
import {
  computeDividendPreview,
  computeGrossAndTaxFromNet,
  computeTaxFromGross,
  extractPortfolioDividendStocks,
  getDividendTaxPresets,
  type PortfolioDividendStock,
} from '@/lib/dividends/dividend-form-helpers'
import {
  ACCOUNT_TYPES,
  accountTypeLabel,
  getErrorMessage,
  parseAccountsPayload,
  type AccountTypeValue,
} from '@/lib/accounts'
import { StatusModal, type StatusDetailItem } from '@/components/ui/StatusModal'
import {
  GRAMS_PER_THAI_BAHT_BAR,
  formatGoldWeightSublabel,
  getAssetUnitLabel,
  gramsToOz,
  isThai965GoldTicker,
  normalizeGoldTicker,
} from '@/lib/market-data/gold'

type TransactionType = 'BUY' | 'SELL' | 'DIVIDEND' | 'DEPOSIT' | 'WITHDRAW' | 'FEE'
type Market = 'US' | 'TH' | 'CRYPTO'
type AssetType = 'stock' | 'fund' | 'crypto' | 'bond' | 'gold'

interface ExtractedTxn {
  id: string
  selected: boolean
  txnType: TransactionType
  ticker: string
  assetName: string
  market: Market
  assetType: AssetType
  quantity: number
  pricePerUnit: number
  fee: number
  taxWithheld: number
  brokerReference?: string
  dividendGrossAmount?: number
  totalAmount: number
  currency: string
  txnDate: string
  matchedAccountId?: string
  accountName: string
  accountMatchSource?: AccountMatchSource
  derivedFields?: string[]
  issues?: string[]
  expectedTotalAmount?: number | null
  possibleDuplicate?: boolean
  duplicateReason?: string | null
  note?: string
  confidence?: number
  sourceImageIndex?: number | null
}

const DERIVED_FIELD_LABELS: Record<string, string> = {
  totalAmount: 'คำนวณยอดรวมอัตโนมัติ',
  pricePerUnit: 'คำนวณราคา/หน่วยอัตโนมัติ',
  quantity: 'คำนวณจำนวนอัตโนมัติ',
  taxWithheld: 'คำนวณภาษีอัตโนมัติ',
  dividendGrossAmount: 'คำนวณยอดก่อนหักอัตโนมัติ',
}

const ACCOUNT_SOURCE_LABELS: Record<Exclude<AccountMatchSource, null>, string> = {
  explicit: '',
  fuzzy: 'จับคู่ชื่อบัญชีใกล้เคียง',
  portfolio: 'จับคู่บัญชีจากพอร์ต',
  single_currency: 'จับคู่บัญชีสกุลเดียวที่มี',
}

const AI_EXAMPLE_PROMPTS = [
  {
    label: 'ซื้อ/ขายหลายหุ้น',
    text: 'วันนี้ซื้อ NVDA 2 หุ้น ราคา 135 USD ค่าคอม 1.5\nขาย AAPL 1 หุ้น ราคา 225 USD',
  },
  {
    label: 'รับปันผล + ภาษี',
    text: 'วันนี้รับปันผล SCHD 12.50 USD หักภาษี 15%\nรับปันผล SCB 500 บาท หักภาษี 10%',
  },
  {
    label: 'ออมทอง Dime!',
    text: 'เมื่อวานซื้อทอง Dime 100 USD ราคา 3,850 USD/oz',
  },
  {
    label: 'ฝาก/ถอนเงิน',
    text: 'วันนี้ฝากเงินเข้า Dime! Save 10,000 บาท',
  },
]

function getBangkokTodayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

interface ExtractedCash {
  matchedAccountId?: string
  accountName: string
  accountType: AccountTypeValue
  currency: string
  cashAmount: number
  accruedInterest: number
  interestDays?: number | null
  balanceDate?: string
  selected: boolean
}

const bangkokSlipDateTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'medium',
})

function toReviewRows(data: ReturnType<typeof normalizeExtraction>) {
  const txns: ExtractedTxn[] = data.transactions.map((txn) => ({
    ...txn,
    selected: (txn.issues?.length ?? 0) === 0 && !txn.possibleDuplicate,
    ticker: txn.ticker ?? '',
    assetName: txn.assetName ?? '',
    market: txn.market ?? (txn.currency === 'THB' ? 'TH' : 'US'),
    assetType: txn.assetType ?? 'stock',
    quantity: txn.quantity ?? 0,
    pricePerUnit: txn.pricePerUnit ?? 0,
    fee: txn.fee ?? 0,
    taxWithheld: txn.taxWithheld ?? 0,
    totalAmount: txn.totalAmount ?? 0,
    currency: txn.currency ?? '',
    txnDate: txn.txnDate ?? '',
    matchedAccountId: txn.matchedAccountId ?? '',
    accountName: txn.accountName ?? '',
    accountMatchSource: txn.accountMatchSource ?? null,
    derivedFields: txn.derivedFields ?? [],
    issues: txn.issues ?? [],
    expectedTotalAmount: txn.expectedTotalAmount ?? null,
    possibleDuplicate: Boolean(txn.possibleDuplicate),
    duplicateReason: txn.duplicateReason ?? null,
  }))
  const cash: ExtractedCash[] = data.cashBalances.map((balance) => ({
    ...balance,
    selected: Boolean(balance.matchedAccountId && balance.balanceDate),
    matchedAccountId: balance.matchedAccountId ?? '',
    accountName: balance.accountName ?? '',
    accountType: ACCOUNT_TYPES.find((type) => type.value === balance.accountType)?.value ?? 'bank',
    balanceDate: balance.balanceDate ?? undefined,
    accruedInterest: balance.accruedInterest ?? 0,
  }))
  return { txns, cash }
}

interface QuickAddModalProps {
  onClose: () => void
  onSuccess?: () => void
  initialTab?: 'photos' | 'ai' | 'manual'
  initialData?: {
    ticker?: string
    action?: TransactionType
    price?: number
    market?: Market
    assetName?: string
    assetType?: AssetType
    accountId?: string
    estimatedGross?: number
  }
}

async function parseResponseJson(res: Response, fallbackError: string) {
  const contentType = res.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    const json = await res.json()
    if (!res.ok) {
      throw new Error(json.error || json.message || fallbackError)
    }
    return json
  }
  const rawText = await res.text()
  if (!res.ok) {
    if (res.status === 504 || rawText.includes('timeout') || rawText.includes('FUNCTION_INVOCATION_TIMEOUT')) {
      throw new Error('ระบบประมวลผลนานเกินกำหนด กรุณาลองใหม่อีกครั้ง หรือแบ่งข้อความเป็นชุดสั้นลง')
    }
    throw new Error(rawText.length < 150 && rawText.length > 0 ? rawText : fallbackError)
  }
  try {
    return JSON.parse(rawText)
  } catch {
    throw new Error(fallbackError)
  }
}

function calculateTxnTotal(
  txnType: TransactionType,
  quantity: number,
  pricePerUnit: number,
  fee: number = 0,
  taxWithheld: number = 0
): number {
  return Number(getTransactionNetAmount(txnType, Number(quantity) || 0, Number(pricePerUnit) || 0,
    Number(fee) || 0, Number(taxWithheld) || 0).toFixed(2))
}

function compressImage(
  file: File,
  maxDimension = 1600,
  quality = 0.88
): Promise<{ base64: string; mimeType: string; size: number }> {
  return new Promise((resolve) => {
    if (!file.type.startsWith('image/')) {
      resolve({ base64: '', mimeType: 'image/jpeg', size: 0 })
      return
    }

    const reader = new FileReader()
    reader.onload = (e) => {
      const img = new Image()
      img.onload = () => {
        let width = img.width
        let height = img.height
        const aspectRatio = width > 0 && height > 0 ? Math.max(width / height, height / width) : 1
        const targetMax = aspectRatio > 1.8 ? 2400 : maxDimension

        if (width > targetMax || height > targetMax) {
          if (width > height) {
            height = Math.round((height * targetMax) / width)
            width = targetMax
          } else {
            width = Math.round((width * targetMax) / height)
            height = targetMax
          }
        }

        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height)
          const compressedBase64 = canvas.toDataURL('image/jpeg', quality)
          const approxSize = Math.round((compressedBase64.length * 3) / 4)
          resolve({
            base64: compressedBase64,
            mimeType: 'image/jpeg',
            size: approxSize,
          })
          return
        }

        resolve({
          base64: e.target?.result as string,
          mimeType: file.type || 'image/jpeg',
          size: file.size,
        })
      }

      img.onerror = () => {
        resolve({
          base64: e.target?.result as string,
          mimeType: file.type || 'image/jpeg',
          size: file.size,
        })
      }

      img.src = e.target?.result as string
    }

    reader.onerror = () => {
      resolve({ base64: '', mimeType: 'image/jpeg', size: 0 })
    }

    reader.readAsDataURL(file)
  })
}

export function QuickAddModal({
  onClose,
  onSuccess,
  initialTab = 'photos',
  initialData,
}: QuickAddModalProps) {
  const [tab, setTab] = useState<'photos' | 'ai' | 'manual'>(
    initialData?.ticker || initialData?.action ? 'manual' : initialTab
  )
  const [nlText, setNlText] = useState('')
  const [parsing, setParsing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [successMsg, setSuccessMsg] = useState('')

  // Animated Status Modal (Loading / Success / Error)
  const [statusModal, setStatusModal] = useState<{
    isOpen: boolean
    type: 'loading' | 'success' | 'error' | 'warning'
    title: string
    description?: string
    progressStep?: string
    details?: StatusDetailItem[]
    primaryAction?: { label: string; onClick: () => void; icon?: React.ReactNode }
    secondaryAction?: { label: string; onClick: () => void }
    autoCloseMs?: number
  } | null>(null)

  // Multi-Image State
  const [uploadedFiles, setUploadedFiles] = useState<Array<{ name: string; size: number; base64: string; mimeType: string }>>([])
  const [extractedTxns, setExtractedTxns] = useState<ExtractedTxn[]>([])
  const [extractedCash, setExtractedCash] = useState<ExtractedCash[]>([])
  const [aiSummaryText, setAiSummaryText] = useState('')
  const [aiModelUsed, setAiModelUsed] = useState('')
  const [slipContextHint, setSlipContextHint] = useState('')
  const [previewImageIndex, setPreviewImageIndex] = useState<number | null>(null)
  const [hasExtracted, setHasExtracted] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const batchAttempts = useRef(new Map<string, string>())
  const manualAttempts = useRef(new Map<string, string>())
  const submitInFlight = useRef(false)

  // Accounts & Portfolio Holdings lists
  const { data: accountsData, isLoading: accountsLoading } = useSWR('/api/accounts')
  const accounts = parseAccountsPayload(accountsData)
  const { data: holdingsData } = useSWR('/api/portfolio/holdings', {
    revalidateOnFocus: false,
    dedupingInterval: 60000,
  })
  const portfolioStocks = useMemo(
    () => extractPortfolioDividendStocks(holdingsData, accounts),
    [holdingsData, accounts]
  )

  const [creatingAccount, setCreatingAccount] = useState(false)
  const [newAccountName, setNewAccountName] = useState('')
  const [newAccountType, setNewAccountType] = useState<AccountTypeValue>('brokerage')
  const [newAccountCurrency, setNewAccountCurrency] = useState('THB')

  const [dividendMode, setDividendMode] = useState<'gross' | 'net' | 'perShare'>('gross')
  const [dividendAmount, setDividendAmount] = useState('')
  const [selectedTaxPresetRate, setSelectedTaxPresetRate] = useState<number | null>(null)
  const [dividendPickerSearch, setDividendPickerSearch] = useState('')
  const [manualOtherStock, setManualOtherStock] = useState(false)
  const [showAdvancedDividend, setShowAdvancedDividend] = useState(false)
  const [brokerReference, setBrokerReference] = useState('')
  const [duplicateWarning, setDuplicateWarning] = useState<'manual' | 'batch' | null>(null)
  const [allowPotentialDuplicate, setAllowPotentialDuplicate] = useState(false)

  // Manual Form State
  const [formData, setFormData] = useState({
    accountId: initialData?.accountId || '',
    ticker: initialData?.ticker || '',
    market: (initialData?.market || 'US') as Market,
    assetType: (initialData?.assetType || 'stock') as AssetType,
    assetName: initialData?.assetName || '',
    txnDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()),
    txnType: (initialData?.action || 'BUY') as TransactionType,
    quantity: '',
    pricePerUnit: initialData?.price ? String(initialData.price) : '',
    fee: '0',
    taxWithheld: '0',
    note: '',
  })

  // Sync if initialData is provided/updated
  useEffect(() => {
    if (initialData?.ticker || initialData?.action) {
      setTab('manual')
      setShowAdvancedDividend(false)
      setManualOtherStock(false)
      setFormData((prev) => ({
        ...prev,
        accountId: initialData.accountId || prev.accountId,
        ticker: initialData.ticker || prev.ticker,
        market: (initialData.market || prev.market) as Market,
        assetType: (initialData.assetType || prev.assetType) as AssetType,
        txnType: (initialData.action || prev.txnType) as TransactionType,
        pricePerUnit: initialData.price ? String(initialData.price) : prev.pricePerUnit,
        assetName: initialData.assetName || prev.assetName,
      }))
    }
  }, [initialData])

  const expectedCurrency = formData.market === 'TH' ? 'THB' : 'USD'
  const matchingCurrencyAccounts = useMemo(
    () => accounts.filter((a) => a.currency?.toUpperCase() === expectedCurrency),
    [accounts, expectedCurrency]
  )
  const matchedHolding = useMemo(() => {
    const cleanTicker = formData.ticker.trim().toUpperCase()
    if (!cleanTicker) return null
    return (
      portfolioStocks.activeStocks.find(
        (s) => s.ticker === cleanTicker && s.market === formData.market
      ) ||
      portfolioStocks.pastStocks.find(
        (s) => s.ticker === cleanTicker && s.market === formData.market
      ) ||
      null
    )
  }, [portfolioStocks, formData.ticker, formData.market])

  const accountId =
    formData.accountId || matchingCurrencyAccounts[0]?.id || accounts[0]?.id || ''
  const selectedAccount = accounts.find((a) => a.id === accountId)
  const hasCurrencyMismatch = Boolean(
    selectedAccount &&
      selectedAccount.currency?.toUpperCase() !== expectedCurrency
  )

  useEffect(() => {
    if (
      initialData?.action === 'DIVIDEND' &&
      initialData?.ticker &&
      !formData.accountId &&
      accounts.length > 0
    ) {
      const targetId =
        initialData.accountId ||
        matchedHolding?.preferredAccountId ||
        matchingCurrencyAccounts[0]?.id ||
        ''
      if (targetId) {
        setFormData((prev) => (prev.accountId ? prev : { ...prev, accountId: targetId }))
      }
    }
  }, [
    initialData?.action,
    initialData?.ticker,
    initialData?.accountId,
    formData.accountId,
    accounts.length,
    matchedHolding?.preferredAccountId,
    matchingCurrencyAccounts,
  ])

  function handleSelectDividendStock(stock: PortfolioDividendStock) {
    const fallbackAccountId =
      stock.preferredAccountId ||
      accounts.find((a) => a.currency?.toUpperCase() === stock.currency.toUpperCase())?.id ||
      ''
    setFormData((prev) => ({
      ...prev,
      ticker: stock.ticker,
      assetName: stock.assetName,
      market: stock.market,
      assetType: stock.assetType,
      accountId: fallbackAccountId || prev.accountId,
      taxWithheld:
        selectedTaxPresetRate !== null && dividendMode === 'gross' && dividendAmount
          ? String(computeTaxFromGross(Number(dividendAmount) || 0, selectedTaxPresetRate))
          : prev.taxWithheld,
    }))
    if (selectedTaxPresetRate !== null && stock.market !== formData.market) {
      setSelectedTaxPresetRate(null)
    }
    setManualOtherStock(false)
    setDuplicateWarning(null)
    setAllowPotentialDuplicate(false)
    setError('')
  }

  // Fee Breakdown Calculator State
  const [showFeeCalculator, setShowFeeCalculator] = useState(false)
  const [feeBreakdown, setFeeBreakdown] = useState({
    commission: '',
    otherFees: '',
    secFee: '',
    tafFee: '',
  })

  const isThaiMarket = formData.market === 'TH'
  const isSellTxn = formData.txnType === 'SELL'
  const isGoldMode = formData.assetType === 'gold'

  // Live Gold Price & Weight/Spend Calculator State (for Dime! Gold 99.99% & Thai Gold 96.5%)
  const [goldLiveQuote, setGoldLiveQuote] = useState<{
    xauUsdPerOz: number | null
    usdThbRate: number | null
    thai965ThbPerBaht: number | null
  } | null>(null)
  const [fetchingGoldPrice, setFetchingGoldPrice] = useState(false)
  const [goldInputMode, setGoldInputMode] = useState<
    'amount_usd' | 'amount_thb' | 'weight_oz' | 'weight_grams'
  >('amount_usd')
  const [goldCalcInput, setGoldCalcInput] = useState('')

  async function fetchLiveGoldPrice(applyToPriceField = true, targetTicker?: string) {
    setFetchingGoldPrice(true)
    try {
      const res = await fetch('/api/market-data/gold')
      if (!res.ok) return
      const json = await res.json()
      const quoteData = {
        xauUsdPerOz: typeof json.xauUsdPerOz === 'number' && json.xauUsdPerOz > 0 ? Number(json.xauUsdPerOz) : null,
        usdThbRate: typeof json.usdThbRate === 'number' && json.usdThbRate > 0 ? Number(json.usdThbRate) : null,
        thai965ThbPerBaht: typeof json.thai965ThbPerBaht === 'number' && json.thai965ThbPerBaht > 0 ? Number(json.thai965ThbPerBaht) : null,
      }
      setGoldLiveQuote(quoteData)

      if (applyToPriceField) {
        const sym = (targetTicker || formData.ticker).toUpperCase()
        const price = isThai965GoldTicker(sym) ? quoteData.thai965ThbPerBaht : quoteData.xauUsdPerOz
        if (price !== null) setFormData(prev => ({ ...prev, pricePerUnit: price.toFixed(2) }))

      }
    } catch {
      // ignore gold live price fetch error cleanly
    } finally {
      setFetchingGoldPrice(false)
    }
  }

  function selectManualCategory(category: 'US' | 'TH' | 'DIME_GOLD' | 'THAI_GOLD' | 'CRYPTO') {
    const findAccountByCurrency = (curr: string, keyword?: string) => {
      if (keyword) {
        const byKw = accounts.find((a) =>
          a.accountName.toLowerCase().includes(keyword.toLowerCase())
        )
        if (byKw) return byKw.id
      }
      return accounts.find((a) => a.currency?.toUpperCase() === curr)?.id || accounts[0]?.id || ''
    }

    if (category === 'DIME_GOLD') {
      const targetAcc = findAccountByCurrency('USD', 'dime')
      setGoldInputMode('amount_usd')
      setGoldCalcInput('')
      setFormData((prev) => ({
        ...prev,
        accountId: targetAcc || prev.accountId,
        market: 'US',
        assetType: 'gold',
        ticker: 'XAU',
        assetName: 'Dime! Gold 99.99% (USD/oz)',
        fee: '0',
        taxWithheld: '0',
      }))
      fetchLiveGoldPrice(true, 'XAU')
    } else if (category === 'THAI_GOLD') {
      const targetAcc = findAccountByCurrency('THB')
      setGoldInputMode('weight_oz')
      setGoldCalcInput('')
      setFormData((prev) => ({
        ...prev,
        accountId: targetAcc || prev.accountId,
        market: 'TH',
        assetType: 'gold',
        ticker: 'GOLD965',
        assetName: 'ทองคำแท่งไทย 96.5% (THB/บาททอง)',
        fee: '0',
        taxWithheld: '0',
      }))
      fetchLiveGoldPrice(true, 'GOLD965')
    } else if (category === 'TH') {
      const targetAcc = findAccountByCurrency('THB')
      setFormData((prev) => ({
        ...prev,
        accountId: targetAcc || prev.accountId,
        market: 'TH',
        assetType: prev.assetType === 'gold' || prev.assetType === 'crypto' ? 'stock' : prev.assetType,
        ticker: prev.assetType === 'gold' ? '' : prev.ticker,
        assetName: prev.assetType === 'gold' ? '' : prev.assetName,
      }))
    } else if (category === 'CRYPTO') {
      setFormData((prev) => ({
        ...prev,
        market: 'CRYPTO',
        assetType: 'crypto',
        ticker: prev.assetType === 'gold' ? '' : prev.ticker,
        assetName: prev.assetType === 'gold' ? '' : prev.assetName,
      }))
    } else {
      const targetAcc = findAccountByCurrency('USD')
      setFormData((prev) => ({
        ...prev,
        accountId: targetAcc || prev.accountId,
        market: 'US',
        assetType: 'stock',
        ticker: prev.assetType === 'gold' ? '' : prev.ticker,
        assetName: prev.assetType === 'gold' ? '' : prev.assetName,
      }))
    }
  }

  useEffect(() => {
    if (formData.assetType !== 'gold' || goldInputMode === 'weight_oz') return
    const val = parseFloat(goldCalcInput)
    const p = parseFloat(formData.pricePerUnit)
    if (!Number.isFinite(val) || val <= 0) return

    let computedQty: number | null = null
    const isThai965 = isThai965GoldTicker(formData.ticker)

    if (goldInputMode === 'weight_grams') {
      computedQty = isThai965 ? val / GRAMS_PER_THAI_BAHT_BAR : gramsToOz(val)
    } else if (goldInputMode === 'amount_usd' && Number.isFinite(p) && p > 0) {
      computedQty = val / p
    } else if (goldInputMode === 'amount_thb' && Number.isFinite(p) && p > 0) {
      if (isThai965) {
        computedQty = val / p
      } else {
        const fx = goldLiveQuote?.usdThbRate
        if (fx) computedQty = val / fx / p
      }
    }

    if (computedQty !== null && Number.isFinite(computedQty) && computedQty > 0) {
      const nextStr = computedQty.toFixed(isThai965 ? 4 : 6)
      setFormData((prev) => (prev.quantity === nextStr ? prev : { ...prev, quantity: nextStr }))
    }
  }, [
    goldCalcInput,
    goldInputMode,
    formData.assetType,
    formData.ticker,
    formData.pricePerUnit,
    goldLiveQuote?.usdThbRate,
  ])
  const commNum = parseFloat(feeBreakdown.commission) || 0
  const otherFeesNum = parseFloat(feeBreakdown.otherFees) || 0
  const secFeeNum = parseFloat(feeBreakdown.secFee) || 0
  const tafFeeNum = parseFloat(feeBreakdown.tafFee) || 0

  const vatCalculated = isThaiMarket ? (commNum + otherFeesNum) * 0.07 : commNum * 0.07
  const totalBreakdownFee = isThaiMarket
    ? commNum + otherFeesNum + vatCalculated
    : commNum + vatCalculated + (isSellTxn ? secFeeNum + tafFeeNum : 0)

  // Computed total for manual form
  const quantityNum = parseFloat(formData.quantity) || 0
  const priceNum = parseFloat(formData.pricePerUnit) || 0
  const feeNum = parseFloat(formData.fee) || 0
  const taxNum = parseFloat(formData.taxWithheld) || 0
  const isDividend = formData.txnType === 'DIVIDEND'
  const isDirectDividend = isDividend && dividendMode !== 'perShare'
  const isNetOnly = isDividend && dividendMode === 'net'
  const totalAmount = (isDirectDividend
    ? (Number(dividendAmount) || 0) - (isNetOnly ? 0 : feeNum + taxNum)
    : calculateTxnTotal(formData.txnType, quantityNum, priceNum, feeNum, taxNum)).toFixed(2)

  // ESC key dismiss and body scroll lock
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    const originalOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      document.body.style.overflow = originalOverflow
    }
  }, [onClose])

  // Clipboard Paste listener for screenshots (Ctrl+V)
  useEffect(() => {
    function handlePaste(e: ClipboardEvent) {
      if (tab !== 'photos') return
      const items = e.clipboardData?.items
      if (!items) return

      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
          const file = items[i].getAsFile()
          if (file) {
            processImageFile(file)
          }
        }
      }
    }

    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
  }, [tab])

  async function processImageFile(file: File) {
    if (!file.type.startsWith('image/')) return

    try {
      const compressed = await compressImage(file)
      if (!compressed.base64) return
      setUploadedFiles((prev) => [
        ...prev,
        {
          name: file.name || `slip-${Date.now()}.jpg`,
          size: compressed.size,
          base64: compressed.base64,
          mimeType: compressed.mimeType,
        },
      ])
      setError('')
    } catch {
      const reader = new FileReader()
      reader.onload = () => {
        const result = reader.result as string
        setUploadedFiles((prev) => [
          ...prev,
          {
            name: file.name || `screenshot-${Date.now()}.png`,
            size: file.size,
            base64: result,
            mimeType: file.type || 'image/jpeg',
          },
        ])
        setError('')
      }
      reader.readAsDataURL(file)
    }
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0) return
    Array.from(files).forEach(processImageFile)
  }

  function removeFile(index: number) {
    setUploadedFiles((prev) => prev.filter((_, idx) => idx !== index))
  }

  function clearAllFiles() {
    setUploadedFiles([])
    setExtractedTxns([])
    setExtractedCash([])
    setHasExtracted(false)
    setAiSummaryText('')
  }

  // Multi-Image Extraction AI Handler
  async function handleAnalyzeMultiImages() {
    if (uploadedFiles.length === 0) {
      setError('กรุณาเลือกรูปภาพสลิปอย่างน้อย 1 ภาพ')
      return
    }

    const abortController = new AbortController()
    setParsing(true)
    setError('')
    setSuccessMsg('')

    // 45s safety timeout
    const timeoutId = setTimeout(() => {
      abortController.abort()
    }, 45000)

    const handleCancelScan = () => {
      clearTimeout(timeoutId)
      abortController.abort()
      setParsing(false)
      setStatusModal(null)
    }

    setStatusModal({
      isOpen: true,
      type: 'loading',
      title: 'กำลังสแกนและวิเคราะห์สลิป...',
      description: `ระบบกำลังถอดรหัสภาพสลิปจำนวน ${uploadedFiles.length} รูป และสกัดรายการลงทุน`,
      progressStep: 'AI Vision & Multimodal Extraction...',
      secondaryAction: {
        label: 'ยกเลิก',
        onClick: handleCancelScan,
      },
    })

    try {
      const res = await fetch('/api/ai/extract-slips', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abortController.signal,
        body: JSON.stringify({
          images: uploadedFiles.map((f) => ({ data: f.base64, mimeType: f.mimeType })),
          contextHint: slipContextHint.trim() || undefined,
        }),
      })

      clearTimeout(timeoutId)
      const json = await parseResponseJson(res, 'การวิเคราะห์ภาพถ่ายล้มเหลว')

      const { txns, cash } = toReviewRows(json.data)

      setExtractedTxns(txns)
      setExtractedCash(cash)
      setAiModelUsed(typeof json.modelUsed === 'string' ? json.modelUsed : '')
      setAiSummaryText(json.data?.summary || `พบ ${txns.length} รายการธุรกรรม และ ${cash.length} บัญชีเงินสด`)
      setHasExtracted(true)

      // CRITICAL FIX: Dismiss the loading modal so user can view and edit extracted items
      setStatusModal(null)

      if (txns.length === 0 && cash.length === 0) {
        setError('ไม่พบข้อมูลธุรกรรมหรือเงินสดในภาพที่ส่งมา กรุณาตรวจสอบความคมชัดของภาพ')
        setStatusModal({
          isOpen: true,
          type: 'warning',
          title: 'ไม่พบรายการในภาพ',
          description: 'ระบบไม่สามารถตรวจพบรายการซื้อขายหรือยอดเงินสดในสลิปที่แนบมา กรุณาลองอัปโหลดภาพที่มีความคมชัดอีกครั้ง',
          primaryAction: {
            label: 'ตกลง',
            onClick: () => setStatusModal(null),
          },
        })
      } else {
        setSuccessMsg(`วิเคราะห์สลิปสำเร็จ! พบ ${txns.length} รายการธุรกรรม ตรวจสอบและแก้ไขข้อมูลก่อนกดบันทึกได้เลย`)
      }
    } catch (err: unknown) {
      clearTimeout(timeoutId)
      const isAbort = (err as any)?.name === 'AbortError'
      if (isAbort) {
        setError('ยกเลิกการสแกนสลิป หรือการเชื่อมต่อหมดเวลา (Timeout)')
        setStatusModal({
          isOpen: true,
          type: 'warning',
          title: 'การวิเคราะห์หมดเวลาหรือถูกยกเลิก',
          description: 'การสกัดข้อมูลภาพใช้เวลานานเกินกำหนด หรือคุณได้กดยกเลิก กรุณาลองใหม่อีกครั้ง',
          primaryAction: { label: 'ตกลง', onClick: () => setStatusModal(null) },
        })
      } else {
        setError(getErrorMessage(err, 'การวิเคราะห์ภาพถ่ายล้มเหลว'))
        setStatusModal({
          isOpen: true,
          type: 'error',
          title: 'การวิเคราะห์ภาพถ่ายล้มเหลว',
          description: getErrorMessage(err, 'ไม่สามารถสกัดข้อมูลจากภาพได้ กรุณาลองใหม่อีกครั้ง'),
          primaryAction: { label: 'ลองใหม่', onClick: () => setStatusModal(null) },
        })
      }
    } finally {
      clearTimeout(timeoutId)
      setParsing(false)
    }
  }

  // Batch Save Handler
  async function handleBatchSave() {
    const selectedTxns = extractedTxns.filter((t) => t.selected)
    const selectedCash = extractedCash.filter((c) => c.selected)

    if (selectedTxns.length === 0 && selectedCash.length === 0) {
      setError('กรุณาเลือกรายการที่ต้องการบันทึกอย่างน้อย 1 รายการ')
      return
    }

    let sanitizedTxns: ExtractedTxn[]
    try {
      sanitizedTxns = selectedTxns.map((txn, index) => {
        const label = txn.ticker || `รายการที่ ${index + 1}`
        const account = accounts.find((item) => item.id === txn.matchedAccountId)
        if (!account || account.currency !== txn.currency) throw new Error(`${label}: กรุณาเลือกบัญชีสกุลเงินเดียวกับรายการ`)
        if (!txn.txnDate || !Number.isFinite(Date.parse(txn.txnDate))) throw new Error(`${label}: กรุณาระบุวันที่ทำรายการ`)
        const cashFlow = txn.txnType === 'FEE' || txn.txnType === 'DEPOSIT' || txn.txnType === 'WITHDRAW'
        if (!cashFlow && !txn.ticker.trim()) throw new Error(`${label}: กรุณาระบุ ticker`)
        let quantity = txn.quantity
        let pricePerUnit = txn.pricePerUnit
        if (cashFlow) {
          const amount = txn.totalAmount || (txn.txnType === 'FEE' ? txn.fee : txn.pricePerUnit)
          if (amount <= 0) throw new Error(`${label}: กรุณาระบุยอดเงิน`)
          return { ...txn, ticker: txn.ticker || 'CASH', quantity: 1, pricePerUnit: amount, totalAmount: amount }
        }
        if (txn.txnType === 'DIVIDEND' && txn.dividendGrossAmount !== undefined) {
          const net = Number((txn.dividendGrossAmount - txn.taxWithheld - txn.fee).toFixed(12))
          if (net < 0 || (txn.totalAmount > 0 && Math.abs(net - txn.totalAmount) > 0.02)) {
            throw new Error(`${label}: ตรวจยอดก่อนหัก ภาษี และยอดสุทธิจากสลิป`)
          }
          return { ...txn, totalAmount: net }
        }
        if (txn.txnType === 'DIVIDEND' && (!(quantity > 0) || !(pricePerUnit > 0))) {
          if (txn.totalAmount > 0) return txn
          throw new Error(`${label}: ระบุยอดปันผลสุทธิที่รับจริง หรือกรอกจำนวนและปันผลต่อหน่วย`)
        }
        const gross = txn.txnType === 'BUY' ? txn.totalAmount - txn.fee : txn.totalAmount + txn.fee + txn.taxWithheld
        if (txn.totalAmount > 0 && gross > 0) {
          if (quantity > 0 && pricePerUnit <= 0) pricePerUnit = gross / quantity
          else if (pricePerUnit > 0 && quantity <= 0) quantity = gross / pricePerUnit
        }
        if (quantity <= 0 || pricePerUnit <= 0) throw new Error(`${label}: กรุณากรอกจำนวนและราคาต่อหน่วยจากหลักฐาน`)
        const totalAmount = Number(calculateTxnTotal(txn.txnType, quantity, pricePerUnit, txn.fee, txn.taxWithheld).toFixed(2))
        if (txn.totalAmount > 0 && Math.abs(totalAmount - txn.totalAmount) > 0.02) {
          throw new Error(`${label}: ยอดในเอกสารไม่ตรงกับจำนวน ราคา และค่าธรรมเนียม กรุณาตรวจรายการ`)
        }
        return { ...txn, quantity, pricePerUnit, totalAmount }
      })
      for (const cash of selectedCash) {
        const account = accounts.find((item) => item.id === cash.matchedAccountId)
        if (!account || account.currency !== cash.currency || !cash.balanceDate || !Number.isFinite(Date.parse(cash.balanceDate))) {
          throw new Error('ยอดเงินสด: กรุณาเลือกบัญชีที่ตรงสกุลเงินและระบุวันที่ยอดคงเหลือ')
        }
      }
    } catch (error) {
      setError(getErrorMessage(error, 'กรุณาตรวจข้อมูลที่ต้องการบันทึก'))
      return
    }

    if (submitInFlight.current) return
    submitInFlight.current = true
    setSubmitting(true)
    setError('')
    setStatusModal({
      isOpen: true,
      type: 'loading',
      title: 'กำลังบันทึกรายการธุรกรรม...',
      description: 'กำลังตรวจสอบข้อมูล ปรับปรุงยอดกระเป๋าเงินสด และคำนวณต้นทุนพอร์ต',
      progressStep: `กำลังบันทึก ${sanitizedTxns.length + selectedCash.length} รายการ`,
    })

    try {
      const pending = await prepareTransactionSubmit(batchAttempts.current, 'transaction-batch', {
        transactions: sanitizedTxns.map((t) => {
          const rawDate = t.txnDate.length === 10 ? `${t.txnDate}T00:00:00+07:00` : t.txnDate
          const isoDate = new Date(rawDate).toISOString()
          return {
            accountId: t.matchedAccountId,
            accountName: t.accountName,
            currency: t.currency,
            ticker: t.ticker.trim().toUpperCase(),
            assetName: t.assetName || t.ticker.trim().toUpperCase(),
            market: t.market || (t.currency === 'THB' ? 'TH' : 'US'),
            assetType: t.assetType || 'stock',
            txnDate: isoDate,
            txnType: t.txnType,
            quantity: t.quantity > 0 ? Number(t.quantity) : undefined,
            pricePerUnit: t.pricePerUnit > 0 ? Number(t.pricePerUnit) : undefined,
            ...(t.txnType === 'DIVIDEND' && {
              brokerReference: t.brokerReference,
              dividendGrossAmount: t.dividendGrossAmount,
              allowPotentialDuplicate: duplicateWarning === 'batch' && allowPotentialDuplicate,
              ...((!t.quantity || !t.pricePerUnit) && {
                dividendNetAmount: Number(t.totalAmount),
                ...((t.dividendGrossAmount === undefined && (t.fee || t.taxWithheld)) && { dividendGrossAmount: Number((t.totalAmount + t.fee + t.taxWithheld).toFixed(12)) }),
              }),
            }),
            fee: Number(t.fee || 0),
            taxWithheld: Number(t.taxWithheld || 0),
            totalAmount: Number(t.totalAmount),
            note: t.note || undefined,
          }
        }),
        cashBalances: selectedCash.map((c) => ({
          accountId: c.matchedAccountId || undefined,
          accountName: c.accountName,
          currency: c.currency,
          accountType: c.accountType,
          cashAmount: c.cashAmount,
          accruedInterest: c.accruedInterest,
          interestDays: c.interestDays,
          balanceDate: c.balanceDate,
        })),
          updateCashBalances: true,
      })
      const res = await fetch('/api/transactions/batch', pending.request)

      if (res.status === 409) {
        const conflict = await res.json()
        if (conflict.code === 'POTENTIAL_DIVIDEND_DUPLICATE') {
          setDuplicateWarning('batch')
          setAllowPotentialDuplicate(false)
        }
        throw new Error(conflict.error || 'กรุณาตรวจรายการก่อนบันทึก')
      }
      const json = await parseResponseJson(res, 'บันทึกรายการแบบกลุ่มล้มเหลว')
      setDuplicateWarning(null)
      setAllowPotentialDuplicate(false)
      pending.confirmed()

      // Revalidate all caches including parameterized queries
      mutate((key) => typeof key === 'string' && key.startsWith('/api/transactions'))
      mutate((key) => typeof key === 'string' && key.startsWith('/api/accounts'))
      mutate((key) => typeof key === 'string' && key.startsWith('/api/cash-wallet'))
      mutate((key) => typeof key === 'string' && key.startsWith('/api/portfolio'))
      mutate((key) => typeof key === 'string' && key.startsWith('/api/daily-plan'))

      const totalCount = sanitizedTxns.length + selectedCash.length
      const totalInvested = sanitizedTxns.reduce((sum, t) => sum + (Number(t.totalAmount) || 0), 0)
      const primaryCurr = sanitizedTxns[0]?.currency || 'USD'

      setStatusModal({
        isOpen: true,
        type: 'success',
        title: '🎉 บันทึกรายการเรียบร้อยแล้ว!',
        description: json.coveredByCashSnapshotCount > 0
          ? `บันทึกแล้ว ${totalCount} รายการ · ${json.coveredByCashSnapshotCount} ธุรกรรมอยู่ในช่วงยอดเงินสดที่ยืนยันแล้ว จึงบันทึกเฉพาะประวัติ`
          : `บันทึกแล้ว ${totalCount} รายการและอัปเดตพอร์ต`,
        details: [
          { label: 'จำนวนรายการ', value: `${totalCount} รายการ`, color: 'text-emerald-400' },
          {
            label: 'ยอดรวมธุรกรรม',
            value: `${primaryCurr === 'USD' ? '$' : '฿'}${totalInvested.toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })} ${primaryCurr}`,
            color: 'text-white',
          },
          { label: 'สถานะระบบ', value: 'อัปเดตพอร์ตแล้ว', color: 'text-cyan-400' },
        ],
        primaryAction: {
          label: 'ดูประวัติธุรกรรม',
          onClick: () => {
            setStatusModal(null)
            if (onSuccess) onSuccess()
            onClose()
            window.location.href = '/transactions'
          },
        },
        secondaryAction: {
          label: 'ปิด',
          onClick: () => {
            setStatusModal(null)
            if (onSuccess) onSuccess()
            onClose()
          },
        },
        autoCloseMs: 4000,
      })
    } catch (err: any) {
      setError(getErrorMessage(err, 'เกิดข้อผิดพลาดในการบันทึกรายการ'))
      setStatusModal({
        isOpen: true,
        type: 'error',
        title: 'บันทึกไม่สำเร็จ',
        description: getErrorMessage(err, 'เกิดข้อผิดพลาดในการบันทึกรายการ กรุณาตรวจสอบข้อมูล'),
        primaryAction: {
          label: 'ปิดหน้าต่าง',
          onClick: () => setStatusModal(null),
        },
      })
    } finally {
      submitInFlight.current = false
      setSubmitting(false)
    }
  }

  // Helper functions for Batch Transactions Editor
  function handleAddBlankRow() {
    const defaultAcc = accounts[0]
    const newTxn: ExtractedTxn = {
      id: `manual_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      selected: true,
      txnType: 'BUY',
      ticker: '',
      assetName: '',
      market: 'US',
      assetType: 'stock',
      quantity: 1,
      pricePerUnit: 0,
      fee: 0,
      taxWithheld: 0,
      totalAmount: 0,
      currency: defaultAcc?.currency === 'THB' ? 'THB' : 'USD',
      txnDate: new Date().toISOString().split('T')[0],
      matchedAccountId: defaultAcc?.id || '',
      accountName: defaultAcc?.accountName || 'Dime! USD',
      note: '',
      confidence: 1.0,
    }
    setExtractedTxns((prev) => [...prev, newTxn])
  }

  function handleRemoveTxn(idx: number) {
    setExtractedTxns((prev) => prev.filter((_, i) => i !== idx))
  }

  function handleUpdateTxn(idx: number, patch: Partial<ExtractedTxn>) {
    setExtractedTxns((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item
        const updated = { ...item, ...patch }
        if (patch.ticker !== undefined) {
          updated.ticker = patch.ticker.toUpperCase()
          const match = portfolioStocks.activeStocks.find(
            (s) => s.ticker === updated.ticker
          )
          if (match) {
            updated.market = match.market
            updated.assetType = match.assetType
            updated.currency = match.currency
            updated.assetName = match.assetName
            const currentAcc = accounts.find((a) => a.id === updated.matchedAccountId)
            if (!currentAcc || currentAcc.currency?.toUpperCase() !== match.currency.toUpperCase()) {
              const targetAccId =
                match.preferredAccountId ||
                accounts.find((a) => a.currency?.toUpperCase() === match.currency.toUpperCase())?.id ||
                ''
              const targetAcc = accounts.find((a) => a.id === targetAccId)
              if (targetAcc) {
                updated.matchedAccountId = targetAcc.id
                updated.accountName = targetAcc.accountName
              }
            }
          }
        }
        if (patch.txnType === 'DIVIDEND') {
          updated.quantity = 0
          updated.pricePerUnit = 0
        }
        if (updated.txnType === 'DIVIDEND') {
          const f = Number(updated.fee) || 0
          const t = Number(updated.taxWithheld) || 0
          const q = Number(updated.quantity) || 0
          const p = Number(updated.pricePerUnit) || 0
          if (
            patch.dividendGrossAmount !== undefined ||
            patch.taxWithheld !== undefined ||
            patch.fee !== undefined
          ) {
            if (
              updated.dividendGrossAmount !== undefined &&
              Number.isFinite(updated.dividendGrossAmount)
            ) {
              updated.totalAmount = Math.max(
                0,
                Number((updated.dividendGrossAmount - f - t).toFixed(2))
              )
            } else if (q > 0 && p > 0) {
              updated.totalAmount = calculateTxnTotal('DIVIDEND', q, p, f, t)
            }
          } else if (patch.quantity !== undefined || patch.pricePerUnit !== undefined) {
            if (q > 0 && p > 0) {
              updated.totalAmount = calculateTxnTotal('DIVIDEND', q, p, f, t)
            }
          }
        } else if (
          patch.quantity !== undefined ||
          patch.pricePerUnit !== undefined ||
          patch.fee !== undefined ||
          patch.taxWithheld !== undefined ||
          patch.txnType !== undefined
        ) {
          const q = Number(updated.quantity) || 0
          const p = Number(updated.pricePerUnit) || 0
          const f = Number(updated.fee) || 0
          const t = Number(updated.taxWithheld) || 0
          if (q > 0 && p > 0) {
            updated.totalAmount = calculateTxnTotal(updated.txnType, q, p, f, t)
          } else if (updated.txnType === 'FEE') {
            updated.totalAmount = f
          }
        }
        return updated
      })
    )
  }

  function handleToggleAll(select: boolean) {
    setExtractedTxns((prev) => prev.map((t) => ({ ...t, selected: select })))
    setExtractedCash((prev) => prev.map((c) => ({ ...c, selected: select })))
  }

  // Account creation handler
  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault()
    if (!newAccountName.trim()) {
      setError('กรุณาระบุชื่อบัญชี')
      return
    }

    setCreatingAccount(true)
    setError('')

    try {
      const res = await fetch('/api/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountName: newAccountName.trim(),
          accountType: newAccountType,
          currency: newAccountCurrency,
        }),
      })
      const created = await parseResponseJson(res, 'สร้างบัญชีไม่สำเร็จ')
      if (!created.id) throw new Error(created.error || 'สร้างบัญชีไม่สำเร็จ')

      await mutate('/api/accounts')
      setFormData((prev) => ({ ...prev, accountId: created.id as string }))
      setSuccessMsg('สร้างบัญชีแล้ว กรอกธุรกรรมต่อได้เลย')
      setNewAccountName('')
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'สร้างบัญชีไม่สำเร็จ'))
    } finally {
      setCreatingAccount(false)
    }
  }

  // Multi-Stock & Multi-Transaction NLP AI Parser Handler
  async function handleSingleAIParse(e: React.FormEvent) {
    e.preventDefault()
    if (!nlText.trim()) return

    setParsing(true)
    setError('')
    setSuccessMsg('')
    setStatusModal({
      isOpen: true,
      type: 'loading',
      title: 'AI กำลังวิเคราะห์ข้อมูล...',
      description: 'ระบบกำลังอ่านข้อความธุรกรรม จับคู่หุ้น และแปลงอัตราแลกเปลี่ยน',
      progressStep: 'กำลังประมวลผลด้วย Gemini AI...',
    })

    try {
      const res = await fetch('/api/ai-advisor/quick-add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: nlText }),
      })

      const json = await parseResponseJson(res, 'AI Parser ยังไม่พร้อมทำงาน กรุณาลองใหม่อีกครั้ง')

      const { txns, cash } = toReviewRows(json)

      if (txns.length > 0 || cash.length > 0) {
        setExtractedTxns(txns)
        setExtractedCash(cash)
        setAiModelUsed(typeof json.modelUsed === 'string' ? json.modelUsed : '')
        setAiSummaryText(json.summary || `พบ ${txns.length} รายการธุรกรรมจากข้อความ`)
        setHasExtracted(true)
        setSuccessMsg(`พบ ${txns.length} รายการธุรกรรม ตรวจและเลือกรายการที่จะบันทึก`)
        setStatusModal(null)
      } else {
        setError('ไม่พบข้อมูลธุรกรรมในข้อความ กรุณาระบุรายละเอียด เช่น ชื่อย่อหุ้น จำนวน ราคา หรือคำสั่งซื้อขาย')
        setStatusModal(null)
      }
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'เกิดข้อผิดพลาดในการวิเคราะห์ข้อความ'))
      setStatusModal(null)
    } finally {
      setParsing(false)
    }
  }

  // Handle Manual Form Submit
  async function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!formData.ticker.trim()) {
      setError('กรุณาระบุชื่อย่อสินทรัพย์ (Ticker)')
      return
    }
    if (!isDirectDividend && quantityNum <= 0) {
      setError('จำนวนสินทรัพย์ต้องมากกว่า 0')
      return
    }
    if (isDirectDividend && (!dividendAmount.trim() || Number(totalAmount) < 0)) {
      setError('ตรวจยอดปันผล ภาษี และค่าธรรมเนียมตามสลิป')
      return
    }
    if (priceNum < 0) {
      setError('ราคาต่อหน่วยต้องไม่ติดลบ')
      return
    }

    if (isGoldMode && goldInputMode === 'amount_thb' && !isThai965GoldTicker(formData.ticker) &&
        Number(goldCalcInput) > 0 && !goldLiveQuote?.usdThbRate) {
      setError('ยังยืนยันค่าเงิน USD/THB ไม่ได้ กรุณาระบุน้ำหนักที่ซื้อจริง')
      return
    }

    if (submitInFlight.current) return
    submitInFlight.current = true
    setSubmitting(true)
    setError('')

    try {
      const normalizedGold =
        formData.assetType === 'gold'
          ? normalizeGoldTicker(
              formData.ticker,
              formData.assetType,
              formData.market === 'TH' ? 'THB' : 'USD'
            )
          : null
      const submitTicker = normalizedGold
        ? normalizedGold.ticker
        : formData.ticker.trim().toUpperCase()
      const submitMarket = normalizedGold ? normalizedGold.market : formData.market
      const submitCurrency = normalizedGold
        ? normalizedGold.currency
        : formData.market === 'TH'
        ? 'THB'
        : 'USD'
      const submitName = normalizedGold
        ? normalizedGold.assetName
        : formData.assetName.trim() || submitTicker

      const assetRes = await fetch('/api/assets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ticker: submitTicker,
          market: submitMarket,
          assetName: submitName,
          assetType: formData.assetType,
          currency: submitCurrency,
        }),
      })

      if (!assetRes.ok) {
        const errJson = await assetRes.json()
        throw new Error(errJson.error || 'ไม่สามารถบันทึกข้อมูลสินทรัพย์ได้')
      }

      const assetData = await assetRes.json()

      const pending = await prepareTransactionSubmit(manualAttempts.current, 'transaction', {
        accountId,
        assetId: assetData.id,
        txnDate: new Date(formData.txnDate + (isDividend ? 'T00:00:00+07:00' : '')).toISOString(),
        txnType: formData.txnType,
        quantity: isDirectDividend ? undefined : quantityNum,
        pricePerUnit: isDirectDividend ? undefined : priceNum,
        fee: isNetOnly ? 0 : feeNum,
        taxWithheld: isNetOnly ? 0 : taxNum,
        ...(isDividend && {
          brokerReference: brokerReference.trim() || undefined,
          allowPotentialDuplicate: duplicateWarning === 'manual' && allowPotentialDuplicate,
          ...(isDirectDividend && (isNetOnly
            ? { dividendNetAmount: Number(dividendAmount) }
            : { dividendGrossAmount: Number(dividendAmount) })),
        }),
        note: formData.note || undefined,
        source: tab === 'ai' ? 'quick_add' : 'manual',
      })
      const txnRes = await fetch('/api/transactions', pending.request)

      if (!txnRes.ok) {
        const errJson = await txnRes.json()
        if (errJson.code === 'POTENTIAL_DIVIDEND_DUPLICATE') {
          setDuplicateWarning('manual')
          setAllowPotentialDuplicate(false)
        }
        throw new Error(errJson.error || 'บันทึกธุรกรรมล้มเหลว')
      }
      const savedTransaction = await parseResponseJson(txnRes, 'บันทึกธุรกรรมล้มเหลว')
      setDuplicateWarning(null)
      setAllowPotentialDuplicate(false)
      pending.confirmed()

      mutate((key) => typeof key === 'string' && key.startsWith('/api/transactions'))
      mutate((key) => typeof key === 'string' && key.startsWith('/api/accounts'))
      mutate((key) => typeof key === 'string' && key.startsWith('/api/cash-wallet'))
      mutate((key) => typeof key === 'string' && key.startsWith('/api/portfolio'))
      mutate((key) => typeof key === 'string' && key.startsWith('/api/daily-plan'))

      const unitWord = getAssetUnitLabel(formData.ticker, formData.assetType)
      const currSymPopup = formData.market === 'TH' ? '฿' : '$'

      setStatusModal({
        isOpen: true,
        type: 'success',
        title: 'บันทึกธุรกรรมเรียบร้อยแล้ว!',
        description: savedTransaction.coveredByCashSnapshot
          ? 'บันทึกในประวัติแล้ว รายการอยู่ในช่วงที่ยอดเงินสดที่ยืนยันครอบคลุม จึงใช้ยอดเงินสดเดิม'
          : isDividend ? `บันทึกเงินปันผล ${submitTicker} ตามยอดรับจริงแล้ว`
          : `บันทึก ${formData.txnType} ${formData.ticker.toUpperCase()} จำนวน ${formData.quantity} ${unitWord} เรียบร้อยแล้ว`,
        details: [
          { label: 'ประเภท', value: formData.txnType, color: 'text-indigo-400' },
          { label: 'สินทรัพย์', value: formData.ticker.toUpperCase(), color: 'text-emerald-400' },
          {
            label: 'ยอดรวม',
            value: `${currSymPopup}${Number(totalAmount).toLocaleString('en-US', { minimumFractionDigits: 2 })}`,
            color: 'text-white',
          },
        ],
        primaryAction: {
          label: 'ดูรายการในพอร์ต',
          onClick: () => {
            setStatusModal(null)
            if (onSuccess) onSuccess()
            onClose()
            window.location.href = '/transactions'
          },
        },
        secondaryAction: {
          label: 'เสร็จสิ้น',
          onClick: () => {
            setStatusModal(null)
            if (onSuccess) onSuccess()
            onClose()
          },
        },
        autoCloseMs: 3000,
      })
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'เกิดข้อผิดพลาดในการบันทึก'))
      setStatusModal({
        isOpen: true,
        type: 'error',
        title: 'บันทึกไม่สำเร็จ',
        description: getErrorMessage(err, 'เกิดข้อผิดพลาดในการบันทึก'),
        primaryAction: { label: 'ปิด', onClick: () => setStatusModal(null) },
      })
    } finally {
      submitInFlight.current = false
      setSubmitting(false)
    }
  }

  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])

  const inputClass =
    'w-full bg-[#181C25] border border-white/10 rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-colors'
  const labelClass = 'block text-[11px] font-semibold text-zinc-300 uppercase tracking-wider mb-1.5'

  if (!mounted) return null

  return createPortal(
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      className="fixed inset-0 z-[100] flex items-center justify-center p-2.5 sm:p-4 bg-black/80 backdrop-blur-md animate-in fade-in"
    >
      <div className="bg-[#12151C] border border-white/10 rounded-2xl w-full max-w-2xl lg:max-w-3xl overflow-hidden shadow-2xl flex flex-col max-h-[calc(100dvh-1.25rem)] sm:max-h-[90dvh]">
        {/* Modal Header */}
        <div className="shrink-0 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-white/[0.08] flex items-center justify-between bg-white/[0.02]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
              <Plus className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white tracking-tight">
                {hasExtracted ? 'ตรวจสอบและยืนยันรายการธุรกรรม' : 'บันทึกรายการธุรกรรม'}
              </h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                {hasExtracted
                  ? `พบ ${extractedTxns.length} รายการธุรกรรม ตรวจสอบและบันทึกพร้อมกันได้ทันที`
                  : tab === 'photos'
                  ? 'อัปโหลดสลิปหลายภาพให้ AI แกะข้อมูลอัตโนมัติ'
                  : tab === 'ai'
                  ? 'พิมพ์หรือวางสรุปรายงาน AI จะดึงข้อมูลทุกหุ้นพร้อมกัน'
                  : 'เพิ่มธุรกรรมเข้าสู่พอร์ตโฟลิโอ'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Switcher (3 Tabs) - only show when not in batch review mode */}
        {!hasExtracted && (
          <div className="shrink-0 flex bg-[#181C25] p-1 sm:p-1.5 gap-1 sm:gap-1.5 mx-4 sm:mx-6 mt-3 sm:mt-4 rounded-xl border border-white/[0.06]">
            <button
              type="button"
              onClick={() => setTab('photos')}
              className={`flex-1 min-h-9 py-1.5 text-xs font-medium flex items-center justify-center gap-1.5 rounded-lg transition-all cursor-pointer ${
                tab === 'photos'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-300" />
              <span>สแกนสลิปหลายภาพ (AI)</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('ai')}
              className={`flex-1 min-h-9 py-1.5 text-xs font-medium flex items-center justify-center gap-1.5 rounded-lg transition-all cursor-pointer ${
                tab === 'ai'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>พิมพ์ข้อความ AI (ดึงหลายหุ้น)</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('manual')}
              className={`flex-1 min-h-9 py-1.5 text-xs font-medium flex items-center justify-center gap-1.5 rounded-lg transition-all cursor-pointer ${
                tab === 'manual'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>กรอกฟอร์มมาตรฐาน</span>
            </button>
          </div>
        )}

        {/* Modal Body */}
        <div className="px-4 sm:px-6 py-4 sm:py-5 overflow-y-auto overscroll-contain flex-1 min-h-0 space-y-4 sm:space-y-5">
          {error && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/20 flex items-start gap-2.5 text-xs text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-start gap-2.5 text-xs text-emerald-300">
              <Check className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* ════════════════ COMMON BATCH REVIEW & SAVE SCREEN ════════════════ */}
          {hasExtracted ? (() => {
            const rowValidations = extractedTxns.map((txn) =>
              validateExtractedTxn(txn, accounts)
            )
            const duplicateCount = extractedTxns.filter((t) => t.possibleDuplicate).length
            const issueCount = extractedTxns.filter(
              (t, i) => !t.possibleDuplicate && rowValidations[i].issues.length > 0
            ).length
            const readyCount = extractedTxns.length - duplicateCount - issueCount
            const missingDateCount = extractedTxns.filter(
              (t) => !t.txnDate || !Number.isFinite(Date.parse(t.txnDate))
            ).length
            const mismatchCount = rowValidations.filter(
              (v) => v.expectedTotalAmount !== null
            ).length
            const missingAccountCount = extractedTxns.filter(
              (t) => !t.matchedAccountId
            ).length

            return (
            <div className="space-y-4">
              {/* Summary Bar */}
              <div className="p-4 rounded-xl bg-indigo-500/10 border border-indigo-500/20 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-indigo-500/20 flex items-center justify-center text-indigo-400 shrink-0">
                      <Sparkles className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-xs font-bold text-white">ผลการจัดเตรียมธุรกรรม</p>
                        {aiModelUsed && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.06] text-zinc-400 border border-white/[0.08]">
                            {aiModelUsed}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-zinc-300 mt-0.5">{aiSummaryText}</p>
                      {extractedTxns.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                            พร้อมบันทึก {readyCount}
                          </span>
                          {issueCount > 0 && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/25">
                              ต้องตรวจ {issueCount}
                            </span>
                          )}
                          {duplicateCount > 0 && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/25">
                              อาจซ้ำ {duplicateCount}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleAddBlankRow}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-indigo-300 bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/30 transition-all cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>เพิ่มรายการใหม่</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setHasExtracted(false)}
                      className="text-xs text-zinc-400 hover:text-white px-2.5 py-1.5 underline cursor-pointer"
                    >
                      ย้อนกลับ
                    </button>
                  </div>
                </div>

                {/* Bulk Quick-Actions Row */}
                {extractedTxns.length > 0 &&
                  (missingDateCount > 0 ||
                    mismatchCount > 0 ||
                    missingAccountCount > 0 ||
                    issueCount > 0 ||
                    duplicateCount > 0) && (
                    <div className="flex flex-wrap items-center gap-2 pt-2.5 border-t border-white/[0.08]">
                      <button
                        type="button"
                        onClick={() =>
                          setExtractedTxns((prev) =>
                            prev.map((t, i) => ({
                              ...t,
                              selected: !t.possibleDuplicate && rowValidations[i].issues.length === 0,
                            }))
                          )
                        }
                        className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[#181C25] hover:bg-emerald-500/15 text-emerald-300 border border-white/10 transition-colors cursor-pointer"
                      >
                        เลือกเฉพาะที่พร้อม ({readyCount})
                      </button>

                      {missingDateCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const today = getBangkokTodayKey()
                            setExtractedTxns((prev) =>
                              prev.map((t) =>
                                !t.txnDate || !Number.isFinite(Date.parse(t.txnDate))
                                  ? { ...t, txnDate: today }
                                  : t
                              )
                            )
                          }}
                          className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[#181C25] hover:bg-indigo-500/20 text-indigo-300 border border-white/10 transition-colors cursor-pointer"
                        >
                          เติมวันที่วันนี้ ({missingDateCount})
                        </button>
                      )}

                      {mismatchCount > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setExtractedTxns((prev) =>
                              prev.map((t, i) =>
                                rowValidations[i].expectedTotalAmount !== null
                                  ? { ...t, totalAmount: rowValidations[i].expectedTotalAmount! }
                                  : t
                              )
                            )
                          }
                          className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[#181C25] hover:bg-amber-500/20 text-amber-300 border border-white/10 transition-colors cursor-pointer"
                        >
                          ปรับยอดให้ตรงทั้งหมด ({mismatchCount})
                        </button>
                      )}

                      {missingAccountCount > 0 && accounts.length > 0 && (
                        <select
                          aria-label="ตั้งบัญชีให้รายการที่ขาด"
                          defaultValue=""
                          onChange={(e) => {
                            const accId = e.target.value
                            if (!accId) return
                            const target = accounts.find((a) => a.id === accId)
                            if (!target) return
                            setExtractedTxns((prev) =>
                              prev.map((t) =>
                                !t.matchedAccountId &&
                                (!t.currency ||
                                  t.currency.toUpperCase() === target.currency.toUpperCase())
                                  ? {
                                      ...t,
                                      matchedAccountId: target.id,
                                      accountName: target.accountName,
                                      currency: target.currency,
                                    }
                                  : t
                              )
                            )
                            e.target.value = ''
                          }}
                          className="px-2.5 py-1 rounded-lg text-[11px] bg-[#181C25] border border-white/10 text-zinc-200 focus:outline-none focus:border-indigo-500 cursor-pointer"
                        >
                          <option value="">ตั้งบัญชีให้รายการที่ขาด...</option>
                          {accounts.map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              {acc.accountName} ({acc.currency})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  )}
              </div>

              {/* Extracted Transactions Review Table */}
              {extractedTxns.length > 0 ? (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between px-1 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-white uppercase tracking-wider">
                        รายการซื้อขาย & ปันผล ({extractedTxns.length} รายการ)
                      </span>
                      <span className="text-[11px] text-zinc-400">
                        เลือก {extractedTxns.filter((t) => t.selected).length} จาก {extractedTxns.length}
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleToggleAll(true)}
                        className="text-[11px] text-indigo-400 hover:text-indigo-300 transition-colors cursor-pointer"
                      >
                        เลือกทั้งหมด
                      </button>
                      <span className="text-zinc-600">•</span>
                      <button
                        type="button"
                        onClick={() => handleToggleAll(false)}
                        className="text-[11px] text-zinc-400 hover:text-zinc-300 transition-colors cursor-pointer"
                      >
                        ยกเลิกทั้งหมด
                      </button>
                    </div>
                  </div>

                  <datalist id="portfolio-dividend-tickers">
                    {portfolioStocks.activeStocks.map((stock) => (
                      <option key={stock.assetId} value={stock.ticker}>
                        {stock.assetName} ({stock.market})
                      </option>
                    ))}
                  </datalist>
                  <div className="space-y-2.5 sm:max-h-[380px] sm:overflow-y-auto pr-1">
                    {extractedTxns.map((txn, idx) => {
                      const liveValidation = rowValidations[idx]
                      const rowSourceImg =
                        txn.sourceImageIndex != null && uploadedFiles[txn.sourceImageIndex]
                          ? uploadedFiles[txn.sourceImageIndex]
                          : null
                      const currSym = txn.currency === 'THB' ? '฿' : '$'
                      const accountSourceLabel = txn.accountMatchSource
                        ? ACCOUNT_SOURCE_LABELS[txn.accountMatchSource]
                        : ''
                      const derivedTags = [
                        ...(accountSourceLabel ? [accountSourceLabel] : []),
                        ...(txn.derivedFields ?? [])
                          .map((f) => DERIVED_FIELD_LABELS[f])
                          .filter(Boolean),
                      ]
                      return (
                        <div
                          key={txn.id}
                          className={`p-3.5 rounded-xl border transition-all space-y-3 ${
                            txn.selected
                              ? txn.possibleDuplicate
                                ? 'bg-[#181C25] border-rose-500/35'
                                : liveValidation.issues.length > 0
                                ? 'bg-[#181C25] border-amber-500/35'
                                : 'bg-[#181C25] border-white/10'
                              : 'bg-[#14161E]/40 border-white/5 opacity-60'
                          }`}
                        >
                          {/* Top Row: Checkbox, Type, Ticker, Account Selector, Trash */}
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2.5 flex-1 min-w-[240px]">
                              <button
                                type="button"
                                onClick={() => handleUpdateTxn(idx, { selected: !txn.selected })}
                                className="text-zinc-400 hover:text-white shrink-0 cursor-pointer"
                                title={txn.selected ? 'ยกเลิกการเลือก' : 'เลือกรายการนี้'}
                              >
                                {txn.selected ? (
                                  <CheckSquare className="w-4 h-4 text-indigo-400" />
                                ) : (
                                  <Square className="w-4 h-4" />
                                )}
                              </button>

                              {/* Transaction Type Selector */}
                              <select
                                aria-label="บัญชีธุรกรรม"
                                value={txn.txnType}
                                onChange={(e) => handleUpdateTxn(idx, { txnType: e.target.value as TransactionType })}
                                className={`text-xs font-bold px-2 py-1 rounded-lg border focus:outline-none cursor-pointer ${
                                  txn.txnType === 'BUY'
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    : txn.txnType === 'SELL'
                                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                                    : txn.txnType === 'DIVIDEND'
                                    ? 'bg-blue-500/15 text-blue-300 border-blue-500/30'
                                    : txn.txnType === 'FEE'
                                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                    : 'bg-zinc-700 text-zinc-300 border-zinc-600'
                                }`}
                              >
                                <option value="BUY" className="bg-[#181C25] text-emerald-400">ซื้อ (BUY)</option>
                                <option value="SELL" className="bg-[#181C25] text-rose-400">ขาย (SELL)</option>
                                <option value="DIVIDEND" className="bg-[#181C25] text-blue-400">ปันผล (DIVIDEND)</option>
                                <option value="FEE" className="bg-[#181C25] text-amber-400">ค่าธรรมเนียม (FEE)</option>
                                <option value="DEPOSIT" className="bg-[#181C25] text-white">ฝากเงิน (DEPOSIT)</option>
                                <option value="WITHDRAW" className="bg-[#181C25] text-white">ถอนเงิน (WITHDRAW)</option>
                              </select>

                              {/* Ticker Input */}
                              <div className="relative flex-1 min-w-[100px] max-w-[150px]">
                                <input
                                  type="text"
                                  list="portfolio-dividend-tickers"
                                  value={txn.ticker}
                                  onChange={(e) => handleUpdateTxn(idx, { ticker: e.target.value.toUpperCase() })}
                                  placeholder="ชื่อย่อหุ้น"
                                  className="w-full uppercase font-mono font-bold text-xs bg-[#12151C] border border-white/10 rounded-lg px-2.5 py-1 text-white focus:outline-none focus:border-indigo-500"
                                />
                              </div>

                              {/* Asset Type Badge & Name */}
                              <select
                                value={txn.assetType}
                                onChange={(e) => {
                                  const nextType = e.target.value as AssetType
                                  if (nextType === 'gold') {
                                    const norm = normalizeGoldTicker(txn.ticker || 'XAU', 'gold', txn.currency)
                                    handleUpdateTxn(idx, {
                                      assetType: 'gold',
                                      ticker: norm?.ticker || 'XAU',
                                      assetName: norm?.assetName || 'Dime! Gold 99.99% (USD/oz)',
                                      market: norm?.market || 'US',
                                      currency: norm?.currency || 'USD',
                                    })
                                  } else {
                                    handleUpdateTxn(idx, { assetType: nextType })
                                  }
                                }}
                                className={`text-[10px] font-bold px-1.5 py-1 rounded-lg border focus:outline-none cursor-pointer ${
                                  txn.assetType === 'gold'
                                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                                    : txn.assetType === 'crypto'
                                    ? 'bg-orange-500/15 text-orange-300 border-orange-500/30'
                                    : 'bg-[#12151C] text-zinc-400 border-white/10'
                                }`}
                              >
                                <option value="stock">STOCK</option>
                                <option value="fund">ETF/FUND</option>
                                <option value="gold">🪙 GOLD</option>
                                <option value="crypto">CRYPTO</option>
                                <option value="bond">BOND</option>
                              </select>

                              <span className="text-[11px] text-zinc-400 truncate hidden md:inline max-w-[140px]">
                                {txn.assetName}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                              {/* Source Slip Lightbox Chip */}
                              {rowSourceImg && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewImageIndex(txn.sourceImageIndex!)}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-lg bg-[#12151C] hover:bg-indigo-500/20 border border-white/10 text-[10px] text-zinc-300 hover:text-white transition-colors cursor-pointer"
                                  title="คลิกดูภาพสลิปต้นฉบับ"
                                >
                                  <img
                                    src={rowSourceImg.base64}
                                    alt={`สลิป ${txn.sourceImageIndex! + 1}`}
                                    className="w-4 h-4 rounded object-cover"
                                  />
                                  <span>สลิป #{txn.sourceImageIndex! + 1}</span>
                                </button>
                              )}

                              {/* Row Status Badge */}
                              {txn.possibleDuplicate ? (
                                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                  อาจซ้ำ
                                </span>
                              ) : liveValidation.issues.length > 0 ? (
                                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                  ต้องตรวจ ({liveValidation.issues.length})
                                </span>
                              ) : (
                                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                                  พร้อมบันทึก
                                </span>
                              )}

                              {/* Account Dropdown */}
                              <select
                                value={txn.matchedAccountId}
                                onChange={(e) => {
                                  const val = e.target.value
                                  const matched = accounts.find((a) => a.id === val)
                                  handleUpdateTxn(idx, {
                                    matchedAccountId: val,
                                    accountName: matched?.accountName || txn.accountName,
                                    currency: matched?.currency || txn.currency,
                                  })
                                }}
                                className="text-[11px] bg-[#12151C] border border-white/10 rounded-lg px-2 py-1 text-zinc-300 focus:outline-none cursor-pointer max-w-[160px] truncate"
                              >
                                <option value="">เลือกบัญชี</option>
                                {accounts.filter((acc) => !txn.currency || acc.currency === txn.currency).map((acc) => (
                                  <option key={acc.id} value={acc.id}>
                                    {acc.accountName} ({acc.currency})
                                  </option>
                                ))}
                              </select>

                              {/* Delete Row Button */}
                              <button
                                type="button"
                                onClick={() => handleRemoveTxn(idx)}
                                className="p-1 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                                title="ลบรายการนี้"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {/* Bottom Row: Lump-sum Dividend vs Standard Qty/Price */}
                          {txn.txnType === 'DIVIDEND' && !(txn.quantity > 0 && txn.pricePerUnit > 0) ? (
                            <div className="space-y-2 pt-2 border-t border-white/[0.04] text-xs">
                              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                                <div>
                                  <label className="text-[10px] text-zinc-400 block mb-0.5">
                                    ยอดก่อนหัก ({txn.currency})
                                  </label>
                                  <input
                                    type="number"
                                    min="0"
                                    step="any"
                                    placeholder="ถ้ามี"
                                    value={txn.dividendGrossAmount ?? ''}
                                    onChange={(e) =>
                                      handleUpdateTxn(idx, {
                                        dividendGrossAmount:
                                          e.target.value === ''
                                            ? undefined
                                            : parseFloat(e.target.value) || 0,
                                      })
                                    }
                                    className="w-full bg-[#12151C] border border-white/10 rounded px-2 py-1 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-indigo-500"
                                  />
                                </div>
                                <div>
                                  <div className="flex items-center justify-between mb-0.5 gap-1">
                                    <label className="text-[10px] text-zinc-400">ภาษีหัก ณ ที่จ่าย</label>
                                    {(txn.dividendGrossAmount ?? 0) > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const rate = txn.currency === 'THB' ? 0.1 : 0.15
                                          handleUpdateTxn(idx, {
                                            taxWithheld: computeTaxFromGross(
                                              txn.dividendGrossAmount || 0,
                                              rate
                                            ),
                                          })
                                        }}
                                        className="text-[9px] font-semibold px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300 hover:bg-indigo-500/30 border border-indigo-500/30 cursor-pointer"
                                      >
                                        {txn.currency === 'THB' ? '10%' : '15%'}
                                      </button>
                                    )}
                                  </div>
                                  <input
                                    type="number"
                                    min="0"
                                    step="any"
                                    value={txn.taxWithheld}
                                    onChange={(e) =>
                                      handleUpdateTxn(idx, {
                                        taxWithheld: parseFloat(e.target.value) || 0,
                                      })
                                    }
                                    className="w-full bg-[#12151C] border border-white/10 rounded px-2 py-1 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-indigo-500"
                                  />
                                </div>
                                <div>
                                  <label className="text-[10px] text-zinc-400 block mb-0.5">
                                    ค่าธรรมเนียม
                                  </label>
                                  <input
                                    type="number"
                                    min="0"
                                    step="any"
                                    value={txn.fee}
                                    onChange={(e) =>
                                      handleUpdateTxn(idx, {
                                        fee: parseFloat(e.target.value) || 0,
                                      })
                                    }
                                    className="w-full bg-[#12151C] border border-white/10 rounded px-2 py-1 text-white font-mono text-xs tabular-nums focus:outline-none focus:border-indigo-500"
                                  />
                                </div>
                                <div>
                                  <label className="text-[10px] text-zinc-400 block mb-0.5">
                                    วันที่เงินเข้าจริง
                                  </label>
                                  <input
                                    type="date"
                                    value={txn.txnDate ? txn.txnDate.split('T')[0] : ''}
                                    onChange={(e) => handleUpdateTxn(idx, { txnDate: e.target.value })}
                                    className="w-full bg-[#12151C] border border-white/10 rounded px-2 py-1 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                                  />
                                </div>
                                <div className="col-span-2 sm:col-span-1 flex flex-col justify-end text-right">
                                  <span className="text-[10px] text-zinc-400 mb-0.5">
                                    รับสุทธิ ({txn.currency})
                                  </span>
                                  {txn.dividendGrossAmount === undefined ? (
                                    <input
                                      type="number"
                                      min="0"
                                      step="any"
                                      value={txn.totalAmount}
                                      onChange={(e) =>
                                        handleUpdateTxn(idx, {
                                          totalAmount: parseFloat(e.target.value) || 0,
                                        })
                                      }
                                      className="w-full bg-[#12151C] border border-emerald-500/30 rounded px-2 py-1 text-right text-emerald-400 font-bold font-mono text-xs tabular-nums focus:outline-none focus:border-emerald-400"
                                    />
                                  ) : (
                                    <span className="font-mono font-bold text-emerald-400 text-xs tabular-nums py-1">
                                      +{txn.currency === 'USD' ? '$' : '฿'}
                                      {Number(txn.totalAmount).toLocaleString('en-US', {
                                        minimumFractionDigits: 2,
                                        maximumFractionDigits: 2,
                                      })}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <input
                                  maxLength={120}
                                  placeholder="เลขอ้างอิงโบรกเกอร์ (ถ้ามี)"
                                  value={txn.brokerReference ?? ''}
                                  onChange={(e) =>
                                    handleUpdateTxn(idx, { brokerReference: e.target.value })
                                  }
                                  className="flex-1 min-w-[180px] max-w-[260px] rounded border border-white/10 bg-[#12151C] px-2 py-1 text-[11px] text-zinc-200 placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500"
                                />
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 border-t border-white/[0.04] text-xs">
                                <div>
                                  <label className="text-[10px] text-zinc-400 block mb-0.5">
                                    จำนวน ({getAssetUnitLabel(txn.ticker, txn.assetType)})
                                  </label>
                                  <input
                                    type="number"
                                    step="any"
                                    value={txn.quantity}
                                    onFocus={(e) => e.target.select()}
                                    onBlur={(e) => {
                                      const num = parseFloat(e.target.value)
                                      if (!isNaN(num)) {
                                        e.target.value = num.toString()
                                        handleUpdateTxn(idx, { quantity: num })
                                      }
                                    }}
                                    onChange={(e) => handleUpdateTxn(idx, { quantity: parseFloat(e.target.value) || 0 })}
                                    className="w-full bg-[#12151C] border border-white/10 rounded px-2 py-1 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                                  />
                                </div>

                                <div>
                                  <label className="text-[10px] text-zinc-400 block mb-0.5">ราคาต่อหน่วย ({txn.currency})</label>
                                  <input
                                    type="number"
                                    step="any"
                                    value={txn.pricePerUnit}
                                    onFocus={(e) => e.target.select()}
                                    onBlur={(e) => {
                                      const num = parseFloat(e.target.value)
                                      if (!isNaN(num)) {
                                        e.target.value = num.toString()
                                        handleUpdateTxn(idx, { pricePerUnit: num })
                                      }
                                    }}
                                    onChange={(e) => handleUpdateTxn(idx, { pricePerUnit: parseFloat(e.target.value) || 0 })}
                                    className="w-full bg-[#12151C] border border-white/10 rounded px-2 py-1 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                                  />
                                </div>

                                <div>
                                  <div className="flex items-center justify-between mb-0.5">
                                    <label className="text-[10px] text-zinc-400">ค่าคอมฯ/ธรรมเนียม</label>
                                    <div className="group relative">
                                      <HelpCircle className="w-3 h-3 text-zinc-500 hover:text-indigo-400 transition-colors cursor-pointer" />
                                      <div className="absolute bottom-full right-0 mb-1.5 hidden group-hover:block w-56 p-2.5 bg-[#1F2430] border border-white/10 rounded-xl text-[10px] text-zinc-300 shadow-2xl z-30 pointer-events-none">
                                        <p className="font-bold text-white mb-1">
                                          {txn.currency === 'THB' ? '🇹🇭 หุ้นไทย (THB)' : '🇺🇸 หุ้นนอก (USD)'}
                                        </p>
                                        <p className="leading-relaxed">
                                          {txn.currency === 'THB'
                                            ? 'ยอดรวม = ค่าคอมมิชชั่น + ค่าธรรมเนียมอื่นๆ + VAT 7%'
                                            : txn.txnType === 'SELL'
                                            ? 'ยอดรวม = ค่าคอมฯ + VAT 7% + ค่าธรรมเนียมรอจ่าย (SEC Fee) + TAF Fee'
                                            : 'ยอดรวม = ค่าคอมฯ + VAT 7%'}
                                        </p>
                                      </div>
                                    </div>
                                  </div>
                                  <input
                                    type="number"
                                    step="any"
                                    value={txn.fee}
                                    onFocus={(e) => e.target.select()}
                                    onBlur={(e) => {
                                      const num = parseFloat(e.target.value)
                                      if (!isNaN(num)) {
                                        e.target.value = num.toString()
                                        handleUpdateTxn(idx, { fee: num })
                                      }
                                    }}
                                    onChange={(e) => handleUpdateTxn(idx, { fee: parseFloat(e.target.value) || 0 })}
                                    className="w-full bg-[#12151C] border border-white/10 rounded px-2 py-1 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                                  />
                                </div>

                                <div>
                                  <label className="text-[10px] text-zinc-400 block mb-0.5">{txn.txnType === 'DIVIDEND' ? 'วันที่เงินเข้าจริง' : 'วันที่ทำรายการ'}</label>
                                  <input
                                    type="date"
                                    value={txn.txnDate ? txn.txnDate.split('T')[0] : ''}
                                    onChange={(e) => handleUpdateTxn(idx, { txnDate: e.target.value })}
                                    className="w-full bg-[#12151C] border border-white/10 rounded px-2 py-1 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                                  />
                                </div>

                                <div className="col-span-2 sm:col-span-1 flex flex-col justify-end text-right">
                                  <span className="text-[10px] text-zinc-400">มูลค่ารวม</span>
                                  <span className="font-mono font-bold text-white text-xs tabular-nums">
                                    {txn.currency === 'USD' ? '$' : '฿'}
                                    {Number(txn.totalAmount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{' '}
                                    {txn.currency}
                                  </span>
                                </div>
                              </div>
                              {txn.txnType === 'DIVIDEND' && (
                                <div className="grid grid-cols-2 gap-2 pt-2 text-xs sm:grid-cols-3">
                                  <label className="text-slate-400">ยอดสุทธิที่รับจริง
                                    <input type="number" min="0" step="any" value={txn.totalAmount}
                                      onChange={e => handleUpdateTxn(idx, { totalAmount: Number(e.target.value) })}
                                      className="block w-full rounded border border-white/10 bg-[#12151C] p-1 text-white" />
                                  </label>
                                  <label className="text-slate-400">ยอดก่อนหัก (ถ้ามี)
                                    <input type="number" min="0" step="any" value={txn.dividendGrossAmount ?? ''}
                                      onChange={e => handleUpdateTxn(idx, { dividendGrossAmount: e.target.value ? Number(e.target.value) : undefined })}
                                      className="block w-full rounded border border-white/10 bg-[#12151C] p-1 text-white" />
                                  </label>
                                  <label className="text-slate-400">ภาษีตามสลิป
                                    <input type="number" min="0" step="any" value={txn.taxWithheld}
                                      onChange={e => handleUpdateTxn(idx, { taxWithheld: Number(e.target.value) })}
                                      className="block w-full rounded border border-white/10 bg-[#12151C] p-1 text-white" />
                                  </label>
                                  <label className="text-slate-400">เลขอ้างอิง (ถ้ามี)
                                    <input maxLength={120} value={txn.brokerReference ?? ''}
                                      onChange={e => handleUpdateTxn(idx, { brokerReference: e.target.value })}
                                      className="block w-full rounded border border-white/10 bg-[#12151C] p-1 text-white" />
                                  </label>
                                </div>
                              )}
                            </>
                          )}
                          {(txn.possibleDuplicate ||
                            liveValidation.issues.length > 0 ||
                            derivedTags.length > 0) && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-white/[0.04]">
                              {txn.possibleDuplicate && txn.duplicateReason && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/10 text-rose-300 border border-rose-500/25 text-[10px]">
                                  <AlertCircle className="w-3 h-3 shrink-0" />
                                  {txn.duplicateReason}
                                </span>
                              )}
                              {liveValidation.issues.map((issue) => (
                                <span
                                  key={issue}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-300 border border-amber-500/25 text-[10px]"
                                >
                                  {issue}
                                </span>
                              ))}
                              {liveValidation.expectedTotalAmount !== null && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleUpdateTxn(idx, {
                                      totalAmount: liveValidation.expectedTotalAmount!,
                                    })
                                  }
                                  className="px-2 py-0.5 rounded-md bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border border-indigo-400/40 text-[10px] font-semibold font-mono tabular-nums cursor-pointer transition-colors"
                                >
                                  ปรับยอดเป็น {currSym}
                                  {liveValidation.expectedTotalAmount.toLocaleString('en-US', {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}
                                </button>
                              )}
                              {derivedTags.map((tag) => (
                                <span
                                  key={tag}
                                  className="px-1.5 py-0.5 rounded bg-white/[0.04] text-zinc-400 border border-white/[0.06] text-[10px]"
                                >
                                  {tag}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              ) : (
                <div className="text-center py-8 rounded-xl bg-[#181C25] border border-white/10 text-xs text-zinc-400 space-y-3">
                  <p>ยังไม่มีรายการธุรกรรมในชุดนี้</p>
                  <button
                    type="button"
                    onClick={handleAddBlankRow}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 transition-colors cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>เพิ่มรายการแรก</span>
                  </button>
                </div>
              )}

              {/* Extracted Cash Balances Review */}
              {extractedCash.length > 0 && (
                <div className="p-3.5 rounded-xl bg-emerald-500/[0.06] border border-emerald-500/20 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Coins className="w-4 h-4 text-emerald-400" />
                      <span className="text-xs font-bold text-white">
                        อัปเดตยอดกระเป๋าเงินสด ({extractedCash.length} บัญชี)
                      </span>
                    </div>
                  </div>

                  <p className="text-xs text-slate-400">ใช้วันที่และเวลาตามสลิป (เวลาไทย) หากสลิปไม่มีเวลาให้เว้นช่องเวลาไว้</p>
                  <div className="space-y-1.5">
                    {extractedCash.map((cash, idx) => {
                      const [date, time = ''] = cash.balanceDate?.includes('T')
                        ? bangkokSlipDateTime.format(new Date(cash.balanceDate)).split(' ')
                        : [cash.balanceDate ?? '']
                      const setBalanceDate = (day: string, clock: string) => {
                        const balanceDate = day && clock ? `${day}T${clock}+07:00` : day
                        setExtractedCash((prev) => prev.map((balance, i) => i === idx ? { ...balance, balanceDate } : balance))
                      }
                      return (
                        <div
                          key={idx}
                          className="flex items-center justify-between p-2 rounded-lg bg-[#181C25] border border-white/10 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setExtractedCash((prev) =>
                                  prev.map((c, i) => (i === idx ? { ...c, selected: !c.selected } : c))
                                )
                              }}
                              className="text-zinc-400 hover:text-white cursor-pointer"
                            >
                              {cash.selected ? (
                                <CheckSquare className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <Square className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <div className="flex flex-wrap gap-2">
                              <select
                                value={cash.matchedAccountId}
                                aria-label="บัญชีสำหรับยอดเงินสด"
                                className="rounded border border-white/10 bg-[#12151C] px-2 py-1 text-white"
                                onChange={(event) => {
                                  const account = accounts.find((item) => item.id === event.target.value)
                                  setExtractedCash((prev) => prev.map((balance, i) => i === idx ? {
                                    ...balance,
                                    matchedAccountId: account?.id || '',
                                    accountName: account?.accountName || balance.accountName,
                                    accountType: account?.accountType || balance.accountType,
                                  } : balance))
                                }}
                              >
                                <option value="">{cash.accountName || 'เลือกบัญชี'}</option>
                                {accounts.filter((account) => account.currency === cash.currency).map((account) => (
                                  <option key={account.id} value={account.id}>{account.accountName}</option>
                                ))}
                              </select>
                              <input
                                type="date"
                                value={date}
                                aria-label="วันที่ยอดเงินสด"
                                className="rounded border border-white/10 bg-[#12151C] px-2 py-1 text-white"
                                onChange={(event) => setBalanceDate(event.target.value, time)}
                              />
                              <input
                                type="time"
                                step={1}
                                disabled={!date}
                                value={time}
                                aria-label="เวลายอดเงินสดตามสลิป (เวลาไทย)"
                                className="rounded border border-white/10 bg-[#12151C] px-2 py-1 text-white"
                                onChange={(event) => setBalanceDate(date, event.target.value)}
                              />
                            </div>
                          </div>
                          <div className="text-right font-mono">
                            <span className="font-bold text-emerald-300">
                              {cash.cashAmount.toLocaleString('en-US', { minimumFractionDigits: 2 })} {cash.currency}
                            </span>
                            {cash.accruedInterest > 0 && (
                              <p className="text-[10px] text-zinc-400">
                                ดอกเบี้ยสะสม: {cash.accruedInterest} {cash.currency}
                              </p>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Error Alert placed directly above action buttons so user never misses it */}
              {error && (
                <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-300">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                  <span>{error}</span>
                </div>
              )}
            </div>
            )
          })() : (
            <>
              {/* ════════════════ TAB 1: MULTI-IMAGE SCAN (AI) ════════════════ */}
              {tab === 'photos' && (
                <div className="space-y-4">
                  {/* Drag and Drop Zone */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault()
                      setIsDragOver(true)
                    }}
                    onDragLeave={() => setIsDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault()
                      setIsDragOver(false)
                      if (e.dataTransfer.files) {
                        Array.from(e.dataTransfer.files).forEach(processImageFile)
                      }
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    className={`border-2 border-dashed rounded-2xl text-center cursor-pointer transition-all ${
                      uploadedFiles.length > 0 ? 'p-3.5 sm:p-5' : 'p-6 sm:p-8'
                    } ${
                      isDragOver
                        ? 'border-indigo-500 bg-indigo-500/10'
                        : 'border-white/10 hover:border-indigo-500/40 hover:bg-white/[0.02]'
                    }`}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={handleFileSelect}
                    />
                    <div
                      className={`rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center mx-auto text-indigo-400 shadow-lg shadow-indigo-500/10 ${
                        uploadedFiles.length > 0 ? 'w-9 h-9 mb-2' : 'w-12 h-12 mb-3'
                      }`}
                    >
                      <UploadCloud className={uploadedFiles.length > 0 ? 'w-4 h-4' : 'w-6 h-6'} />
                    </div>
                    <p className="text-xs sm:text-sm font-bold text-white mb-0.5">
                      {uploadedFiles.length > 0
                        ? 'แตะเพื่อเพิ่มภาพสลิปอีก หรือลากรูปมาวางเพิ่ม'
                        : 'คลิกเพื่อเลือกภาพ หรือลากรูปภาพมาวางที่นี่'}
                    </p>
                    <p className="text-[11px] sm:text-xs text-zinc-400 max-w-md mx-auto leading-relaxed">
                      รองรับการส่งพร้อมกันหลายภาพ (สลิปซื้อ, สลิปขาย, ปันผล, หรือหน้ากระเป๋าเงินสด)
                    </p>
                    <div className="mt-2.5 hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/10 text-[11px] text-zinc-400">
                      <span>💡 หรือกดปุ่ม</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-black/40 border border-white/20 font-mono text-[10px] text-white">
                        Ctrl + V
                      </kbd>
                      <span>เพื่อวางภาพหน้าจอได้ทันที</span>
                    </div>
                  </div>

                  {/* Uploaded Files Previews */}
                  {uploadedFiles.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between text-xs text-zinc-400">
                        <span className="font-semibold text-white">
                          ภาพที่เลือก ({uploadedFiles.length} ภาพ)
                        </span>
                        <button
                          type="button"
                          onClick={clearAllFiles}
                          className="text-rose-400 hover:text-rose-300 transition-colors cursor-pointer"
                        >
                          ล้างทั้งหมด
                        </button>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                        {uploadedFiles.map((file, idx) => (
                          <div
                            key={idx}
                            className="relative group rounded-xl bg-[#181C25] border border-white/10 overflow-hidden p-2 flex flex-col gap-1.5"
                          >
                            <div className="aspect-square rounded-lg bg-black/40 overflow-hidden flex items-center justify-center relative">
                              <img
                                src={file.base64}
                                alt={file.name}
                                className="w-full h-full object-cover"
                              />
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  removeFile(idx)
                                }}
                                className="absolute top-1 right-1 p-1 rounded-md bg-black/75 hover:bg-rose-600 text-white opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-pointer"
                                title="ลบภาพนี้"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <span className="text-[10px] text-zinc-300 truncate font-mono">
                              {file.name}
                            </span>
                          </div>
                        ))}
                      </div>
                      <div className="pt-1">
                        <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                          คำใบ้เพิ่มเติมให้ AI (ไม่บังคับ)
                        </label>
                        <input
                          type="text"
                          value={slipContextHint}
                          onChange={(e) => setSlipContextHint(e.target.value)}
                          placeholder="เช่น ทั้งหมดนี้เป็นบัญชี Dime! USD, ปันผลหักภาษี 15%, ข้ามรายการยกเลิก"
                          className="w-full bg-[#181C25] border border-white/10 rounded-xl px-3.5 py-2 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ════════════════ TAB 2: AI TEXT PROMPT ════════════════ */}
              {tab === 'ai' && (
                <form id="ai-parse-form" onSubmit={handleSingleAIParse} className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className={labelClass}>รายละเอียดธุรกรรม (ภาษาธรรมชาติ / สรุปรายงานหลายหุ้น)</label>
                      <span className="text-[10px] font-semibold text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded-full border border-indigo-500/20">
                        ดึงได้หลายหุ้นพร้อมกัน
                      </span>
                    </div>
                    <textarea
                      className={`${inputClass} min-h-[140px] resize-none font-mono text-xs`}
                      placeholder="วางข้อความรายงานสรุป หรือพิมพ์หลายรายการ เช่น:&#10;• วันนี้ซื้อ NVDA 2 หุ้น ราคา 135 USD ค่าคอม 1.5&#10;• เมื่อวานซื้อทอง Dime 100 USD ราคา 3,850&#10;• รับปันผล SCHD 12.50 USD หักภาษี 15%&#10;• รับปันผล SCB 500 บาท หักภาษี 10%"
                      value={nlText}
                      onChange={(e) => setNlText(e.target.value)}
                      disabled={parsing}
                      autoFocus
                    />
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      <span className="text-[10px] text-zinc-500 mr-0.5">ตัวอย่างด่วน:</span>
                      {AI_EXAMPLE_PROMPTS.map((ex) => (
                        <button
                          key={ex.label}
                          type="button"
                          onClick={() => setNlText(ex.text)}
                          className="px-2.5 py-1 rounded-lg bg-[#181C25] hover:bg-indigo-600/20 text-zinc-300 hover:text-white border border-white/[0.08] text-[11px] font-medium transition-colors cursor-pointer"
                        >
                          {ex.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#181C25] border border-white/[0.06] text-xs text-zinc-400 space-y-1.5">
                    <p className="font-semibold text-indigo-400 flex items-center gap-1.5 uppercase tracking-wider text-[10px]">
                      <HelpCircle className="w-3.5 h-3.5" />
                      AI เข้าใจพอร์ตและบริบทของคุณอัตโนมัติ
                    </p>
                    <p className="text-[11px]">• รองรับวันที่แบบไทยและคำสัมพัทธ์ (&ldquo;วันนี้&rdquo;, &ldquo;เมื่อวาน&rdquo;, ปี พ.ศ. 2568/2569) และชื่อหุ้นภาษาไทย</p>
                    <p className="text-[11px]">• จับคู่บัญชีตามพอร์ตจริง, คำนวณภาษีปันผล % และตรวจสอบยอดรวม/รายการซ้ำให้อัตโนมัติ</p>
                    <p className="text-[11px]">• ตรวจสอบหรือแก้ไขทุกแถวในตารางก่อนบันทึกจริงได้เสมอ</p>
                  </div>
                </form>
              )}

              {/* ════════════════ TAB 3: MANUAL STANDARD FORM ════════════════ */}
              {tab === 'manual' && (
                <div className="space-y-4">
                  {/* Multi-Row Batch Switcher Banner */}
                  <div className="flex items-center justify-between p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/20">
                    <div className="flex items-center gap-2.5">
                      <Layers className="w-4 h-4 text-indigo-400 shrink-0" />
                      <div>
                        <p className="text-xs font-bold text-white">ต้องการบันทึกหลายหุ้นพร้อมกัน?</p>
                        <p className="text-[11px] text-zinc-400">เปิดตารางกรอกหลายรายการ เพื่อเพิ่ม 2, 3, 5+ หุ้นและบันทึกทีเดียว</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const isDirectDiv = isDividend && dividendMode !== 'perShare'
                        const initialItem: ExtractedTxn = {
                          id: `manual_${Date.now()}_1`,
                          selected: true,
                          txnType: formData.txnType,
                          ticker: formData.ticker.trim().toUpperCase() || '',
                          assetName: formData.assetName.trim() || formData.ticker.trim().toUpperCase() || '',
                          market: formData.market,
                          assetType: formData.assetType,
                          quantity: isDirectDiv ? 0 : quantityNum > 0 ? quantityNum : 1,
                          pricePerUnit: isDirectDiv ? 0 : priceNum > 0 ? priceNum : 0,
                          fee: isNetOnly ? 0 : feeNum,
                          taxWithheld: isNetOnly ? 0 : taxNum,
                          ...(isDividend && {
                            dividendGrossAmount:
                              dividendMode === 'gross' && dividendAmount
                                ? Number(dividendAmount)
                                : undefined,
                            brokerReference: brokerReference.trim() || undefined,
                          }),
                          totalAmount: Number(totalAmount) || 0,
                          currency: formData.market === 'TH' ? 'THB' : 'USD',
                          txnDate: formData.txnDate || new Date().toISOString().split('T')[0],
                          matchedAccountId: accountId,
                          accountName: accounts.find((a) => a.id === accountId)?.accountName || 'Dime! USD',
                          note: formData.note,
                          confidence: 1.0,
                        }
                        setExtractedTxns([initialItem])
                        setAiSummaryText('โหมดกรอกข้อมูลหลายรายการพร้อมกัน (Multi-Entry Table)')
                        setHasExtracted(true)
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 transition-colors shadow-md shadow-indigo-600/20 shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>เปิดตารางหลายรายการ</span>
                    </button>
                  </div>

                  <form onSubmit={handleManualSubmit} id="manual-form" className="space-y-4">
                    {isDividend ? (
                      <>
                        {/* Transaction Type & Date */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                          <div>
                            <label className={labelClass}>ประเภทรายการ *</label>
                            <select
                              className={inputClass}
                              value={formData.txnType}
                              onChange={(e) =>
                                setFormData({ ...formData, txnType: e.target.value as TransactionType })
                              }
                            >
                              <option value="BUY">ซื้อ (BUY)</option>
                              <option value="SELL">ขาย (SELL)</option>
                              <option value="DIVIDEND">ปันผล (DIVIDEND)</option>
                              <option value="DEPOSIT">ฝากเงิน (DEPOSIT)</option>
                              <option value="WITHDRAW">ถอนเงิน (WITHDRAW)</option>
                              <option value="FEE">ค่าธรรมเนียม (FEE)</option>
                            </select>
                          </div>
                          <div>
                            <label className={labelClass}>วันที่เงินเข้าจริง *</label>
                            <input
                              type="date"
                              className={inputClass}
                              value={formData.txnDate}
                              onChange={(e) => setFormData({ ...formData, txnDate: e.target.value })}
                              required
                            />
                          </div>
                        </div>

                        {/* Section 1: Pick stock from portfolio */}
                        {(() => {
                          const hasActiveStocks = portfolioStocks.activeStocks.length > 0
                          const searchClean = dividendPickerSearch.trim().toLowerCase()
                          const visibleActiveStocks = searchClean
                            ? portfolioStocks.activeStocks.filter(
                                (s) =>
                                  s.ticker.toLowerCase().includes(searchClean) ||
                                  s.assetName.toLowerCase().includes(searchClean)
                              )
                            : portfolioStocks.activeStocks
                          const currSym = formData.market === 'TH' ? '฿' : '$'
                          const taxPresets = getDividendTaxPresets(formData.market)
                          const divPreview = computeDividendPreview({
                            mode: dividendMode,
                            amount: Number(dividendAmount) || 0,
                            taxWithheld: isNetOnly ? 0 : taxNum,
                            fee: isNetOnly ? 0 : feeNum,
                            quantity: quantityNum,
                            pricePerUnit: priceNum,
                            heldShares: matchedHolding?.quantity || 0,
                          })
                          const hasAdvancedValue =
                            feeNum > 0 ||
                            Boolean(brokerReference.trim()) ||
                            Boolean(formData.note.trim()) ||
                            dividendMode === 'perShare'

                          return (
                            <>
                              <div className="space-y-2.5 p-3.5 rounded-xl bg-[#181C25] border border-white/[0.08]">
                                <div className="flex items-center justify-between gap-2">
                                  <label className="text-[11px] font-semibold text-zinc-200 uppercase tracking-wider">
                                    เลือกหุ้นที่รับปันผล *
                                  </label>
                                  {hasActiveStocks && (
                                    <button
                                      type="button"
                                      onClick={() => setManualOtherStock((prev) => !prev)}
                                      className="text-[11px] font-medium text-indigo-400 hover:text-indigo-300 transition-colors cursor-pointer"
                                    >
                                      {manualOtherStock
                                        ? 'เลือกจากหุ้นในพอร์ต'
                                        : '+ หุ้นอื่น / ขายไปแล้ว'}
                                    </button>
                                  )}
                                </div>

                                {!manualOtherStock && hasActiveStocks ? (
                                  <div className="space-y-2.5">
                                    {portfolioStocks.activeStocks.length > 8 && (
                                      <div className="relative">
                                        <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                                        <input
                                          type="text"
                                          value={dividendPickerSearch}
                                          onChange={(e) => setDividendPickerSearch(e.target.value)}
                                          placeholder="ค้นหาชื่อย่อหุ้นในพอร์ต..."
                                          className="w-full bg-[#12151C] border border-white/10 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500"
                                        />
                                      </div>
                                    )}

                                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-44 overflow-y-auto pr-0.5">
                                      {visibleActiveStocks.map((stock) => {
                                        const isSelected =
                                          formData.ticker.trim().toUpperCase() === stock.ticker &&
                                          formData.market === stock.market
                                        return (
                                          <button
                                            key={stock.assetId}
                                            type="button"
                                            onClick={() => handleSelectDividendStock(stock)}
                                            className={`px-3 py-2 rounded-xl border text-left transition-all cursor-pointer flex flex-col gap-0.5 ${
                                              isSelected
                                                ? 'bg-indigo-600/20 border-indigo-400/60 text-white'
                                                : 'bg-[#12151C] border-white/[0.07] text-zinc-300 hover:border-white/20 hover:text-white'
                                            }`}
                                          >
                                            <div className="flex items-center justify-between gap-1.5">
                                              <span className="font-mono font-bold text-xs truncate">
                                                {stock.market === 'TH' ? '🇹🇭' : '🇺🇸'} {stock.ticker}
                                              </span>
                                              <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                                                {stock.currency}
                                              </span>
                                            </div>
                                            <span className="text-[10px] text-zinc-400 font-mono tabular-nums truncate">
                                              {stock.quantity.toLocaleString('en-US', {
                                                maximumFractionDigits: 4,
                                              })}{' '}
                                              หุ้น
                                            </span>
                                          </button>
                                        )
                                      })}
                                      {visibleActiveStocks.length === 0 && (
                                        <p className="col-span-full text-center text-xs text-zinc-400 py-3">
                                          ไม่พบหุ้นที่ตรงกับคำค้นหา
                                        </p>
                                      )}
                                    </div>

                                    {matchedHolding && (
                                      <p className="text-[11px] text-zinc-400">
                                        เลือกแล้ว:{' '}
                                        <strong className="text-white font-mono">
                                          {matchedHolding.ticker}
                                        </strong>{' '}
                                        · {matchedHolding.assetName} · ถืออยู่{' '}
                                        <span className="font-mono tabular-nums text-zinc-200">
                                          {matchedHolding.quantity.toLocaleString('en-US', {
                                            maximumFractionDigits: 4,
                                          })}
                                        </span>{' '}
                                        หุ้น
                                      </p>
                                    )}
                                  </div>
                                ) : (
                                  <div className="space-y-3">
                                    {portfolioStocks.pastStocks.length > 0 && (
                                      <div className="space-y-1.5">
                                        <p className="text-[10px] text-zinc-400 font-medium">
                                          หุ้นที่เคยถือ (ขายไปแล้ว)
                                        </p>
                                        <div className="flex flex-wrap gap-1.5">
                                          {portfolioStocks.pastStocks.map((stock) => {
                                            const isSelected =
                                              formData.ticker.trim().toUpperCase() === stock.ticker &&
                                              formData.market === stock.market
                                            return (
                                              <button
                                                key={stock.assetId}
                                                type="button"
                                                onClick={() => handleSelectDividendStock(stock)}
                                                className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono transition-colors cursor-pointer ${
                                                  isSelected
                                                    ? 'bg-indigo-600/20 border-indigo-400/60 text-white'
                                                    : 'bg-[#12151C] border-white/[0.08] text-zinc-300 hover:border-white/20 hover:text-white'
                                                }`}
                                              >
                                                {stock.market === 'TH' ? '🇹🇭' : '🇺🇸'} {stock.ticker}
                                              </button>
                                            )
                                          })}
                                        </div>
                                      </div>
                                    )}
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                      <div>
                                        <label className={labelClass}>ตลาด</label>
                                        <select
                                          className="w-full bg-[#12151C] border border-white/10 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                                          value={formData.market}
                                          onChange={(e) => {
                                            const nextMkt = e.target.value as Market
                                            const nextCurr = nextMkt === 'TH' ? 'THB' : 'USD'
                                            const currAcc = accounts.find((a) => a.id === accountId)
                                            const autoAcc =
                                              currAcc && currAcc.currency?.toUpperCase() === nextCurr
                                                ? currAcc.id
                                                : accounts.find(
                                                    (a) => a.currency?.toUpperCase() === nextCurr
                                                  )?.id || accountId
                                            setFormData({
                                              ...formData,
                                              market: nextMkt,
                                              assetType: nextMkt === 'CRYPTO' ? 'crypto' : 'stock',
                                              accountId: autoAcc,
                                            })
                                            setSelectedTaxPresetRate(null)
                                          }}
                                        >
                                          <option value="US">หุ้นสหรัฐ (USD)</option>
                                          <option value="TH">หุ้นไทย / กองทุน (THB)</option>
                                        </select>
                                      </div>
                                      <div className="sm:col-span-2">
                                        <label className={labelClass}>ชื่อย่อสินทรัพย์ *</label>
                                        <input
                                          type="text"
                                          className="w-full bg-[#12151C] border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono uppercase font-semibold focus:outline-none focus:border-indigo-500"
                                          placeholder="เช่น AAPL, SCHD, SCB, PTT"
                                          value={formData.ticker}
                                          onChange={(e) =>
                                            setFormData({
                                              ...formData,
                                              ticker: e.target.value.toUpperCase(),
                                            })
                                          }
                                          required
                                        />
                                      </div>
                                    </div>
                                  </div>
                                )}

                                {/* Inline account selector */}
                                <div className="pt-2 border-t border-white/[0.06] space-y-1.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <label className="text-[11px] font-medium text-zinc-400">
                                      บัญชีรับเงินเข้า ({expectedCurrency}) *
                                    </label>
                                    {hasCurrencyMismatch && matchingCurrencyAccounts[0] && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setFormData((prev) => ({
                                            ...prev,
                                            accountId: matchingCurrencyAccounts[0].id,
                                          }))
                                        }
                                        className="text-[11px] font-semibold text-amber-300 hover:text-amber-200 underline cursor-pointer"
                                      >
                                        สลับเป็น {matchingCurrencyAccounts[0].accountName}
                                      </button>
                                    )}
                                  </div>
                                  <select
                                    className="w-full bg-[#12151C] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
                                    value={accountId}
                                    onChange={(e) =>
                                      setFormData({ ...formData, accountId: e.target.value })
                                    }
                                    required
                                  >
                                    {[
                                      ...matchingCurrencyAccounts,
                                      ...accounts.filter(
                                        (a) => a.currency?.toUpperCase() !== expectedCurrency
                                      ),
                                    ].map((acc) => (
                                      <option key={acc.id} value={acc.id}>
                                        {acc.accountName} ({accountTypeLabel(acc.accountType)} —{' '}
                                        {acc.currency})
                                      </option>
                                    ))}
                                  </select>
                                  {hasCurrencyMismatch && (
                                    <p className="text-[11px] text-amber-300 flex items-center gap-1.5">
                                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                      <span>
                                        สกุลเงินบัญชี ({selectedAccount?.currency}) ไม่ตรงกับหุ้น (
                                        {expectedCurrency}) กรุณาเลือกบัญชี {expectedCurrency}
                                      </span>
                                    </p>
                                  )}
                                </div>
                              </div>

                              {/* Section 2: Lump-sum dividend amount */}
                              <div className="space-y-3">
                                {dividendMode !== 'perShare' ? (
                                  <div className="flex bg-[#181C25] p-1 gap-1 rounded-xl border border-white/[0.06]">
                                    <button
                                      type="button"
                                      onClick={() => setDividendMode('gross')}
                                      className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                                        dividendMode === 'gross'
                                          ? 'bg-indigo-600 text-white shadow-sm'
                                          : 'text-zinc-400 hover:text-white'
                                      }`}
                                    >
                                      ยอดก่อนหัก + ภาษี
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setDividendMode('net')}
                                      className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                                        dividendMode === 'net'
                                          ? 'bg-indigo-600 text-white shadow-sm'
                                          : 'text-zinc-400 hover:text-white'
                                      }`}
                                    >
                                      ยอดเงินเข้าสุทธิเท่านั้น
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-indigo-500/10 border border-indigo-500/25 text-xs">
                                    <span className="text-indigo-200 font-medium">
                                      โหมดกรอกแบบจำนวนหุ้น × ปันผลต่อหุ้น
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setDividendMode('gross')}
                                      className="text-indigo-300 hover:text-white font-semibold underline cursor-pointer"
                                    >
                                      กลับไปกรอกเป็นก้อน
                                    </button>
                                  </div>
                                )}

                                {initialData?.estimatedGross &&
                                  initialData.estimatedGross > 0 &&
                                  dividendMode === 'gross' &&
                                  !dividendAmount && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const est = Number(initialData.estimatedGross!.toFixed(2))
                                        setDividendAmount(String(est))
                                        if (selectedTaxPresetRate !== null) {
                                          setFormData((prev) => ({
                                            ...prev,
                                            taxWithheld: String(
                                              computeTaxFromGross(est, selectedTaxPresetRate)
                                            ),
                                          }))
                                        }
                                      }}
                                      className="w-full text-left px-3 py-2 rounded-xl bg-indigo-500/10 hover:bg-indigo-500/15 border border-indigo-500/25 text-xs text-indigo-200 transition-colors cursor-pointer"
                                    >
                                      คาดการณ์รอบนี้ ≈{' '}
                                      <strong className="font-mono tabular-nums text-white">
                                        {currSym}
                                        {initialData.estimatedGross.toFixed(2)} {expectedCurrency}
                                      </strong>{' '}
                                      — กดใช้ยอดนี้
                                    </button>
                                  )}

                                {dividendMode === 'gross' && (
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                                    <div>
                                      <label className={labelClass}>
                                        ยอดปันผลก่อนหัก ({expectedCurrency}) *
                                      </label>
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        required
                                        placeholder="0.00"
                                        className={`${inputClass} font-mono tabular-nums text-base font-semibold`}
                                        value={dividendAmount}
                                        onChange={(e) => {
                                          const val = e.target.value
                                          setDividendAmount(val)
                                          if (selectedTaxPresetRate !== null) {
                                            setFormData((prev) => ({
                                              ...prev,
                                              taxWithheld: String(
                                                computeTaxFromGross(
                                                  Number(val) || 0,
                                                  selectedTaxPresetRate
                                                )
                                              ),
                                            }))
                                          }
                                        }}
                                      />
                                    </div>
                                    <div>
                                      <label className={labelClass}>
                                        ภาษีหัก ณ ที่จ่าย ({expectedCurrency})
                                      </label>
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        placeholder="0.00"
                                        className={`${inputClass} font-mono tabular-nums text-base font-semibold`}
                                        value={formData.taxWithheld}
                                        onChange={(e) => {
                                          setSelectedTaxPresetRate(null)
                                          setFormData({ ...formData, taxWithheld: e.target.value })
                                        }}
                                      />
                                      <div className="flex flex-wrap gap-1.5 mt-1.5">
                                        {taxPresets.map((preset) => {
                                          const active = selectedTaxPresetRate === preset.rate
                                          return (
                                            <button
                                              key={preset.label}
                                              type="button"
                                              onClick={() => {
                                                setSelectedTaxPresetRate(preset.rate)
                                                setFormData((prev) => ({
                                                  ...prev,
                                                  taxWithheld: String(
                                                    computeTaxFromGross(
                                                      Number(dividendAmount) || 0,
                                                      preset.rate
                                                    )
                                                  ),
                                                }))
                                              }}
                                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                                                active
                                                  ? 'bg-indigo-600/25 text-indigo-200 border-indigo-400/50'
                                                  : 'bg-[#181C25] text-zinc-400 hover:text-white border-white/[0.08]'
                                              }`}
                                            >
                                              {preset.label}
                                            </button>
                                          )
                                        })}
                                      </div>
                                    </div>
                                  </div>
                                )}

                                {dividendMode === 'net' && (
                                  <div className="space-y-2.5">
                                    <div>
                                      <label className={labelClass}>
                                        ยอดเงินปันผลที่เข้าบัญชีจริง ({expectedCurrency}) *
                                      </label>
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        required
                                        placeholder="0.00"
                                        className={`${inputClass} font-mono tabular-nums text-base font-semibold`}
                                        value={dividendAmount}
                                        onChange={(e) => setDividendAmount(e.target.value)}
                                      />
                                    </div>
                                    {Number(dividendAmount) > 0 &&
                                      taxPresets.some((p) => p.rate > 0) && (
                                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                                          <span>ทราบอัตราภาษีที่ถูกหัก?</span>
                                          {taxPresets
                                            .filter((p) => p.rate > 0)
                                            .map((preset) => (
                                              <button
                                                key={preset.label}
                                                type="button"
                                                onClick={() => {
                                                  const { gross, tax } = computeGrossAndTaxFromNet(
                                                    Number(dividendAmount) || 0,
                                                    preset.rate
                                                  )
                                                  setDividendMode('gross')
                                                  setSelectedTaxPresetRate(preset.rate)
                                                  setDividendAmount(String(gross))
                                                  setFormData((prev) => ({
                                                    ...prev,
                                                    taxWithheld: String(tax),
                                                  }))
                                                }}
                                                className="px-2.5 py-1 rounded-lg bg-[#181C25] hover:bg-indigo-600/20 text-indigo-300 border border-white/[0.08] font-medium transition-colors cursor-pointer"
                                              >
                                                คำนวณย้อนกลับจากหัก {preset.shortLabel}
                                              </button>
                                            ))}
                                        </div>
                                      )}
                                  </div>
                                )}

                                {dividendMode === 'perShare' && (
                                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                    <div>
                                      <label className={labelClass}>จำนวนหุ้น *</label>
                                      <input
                                        type="number"
                                        step="any"
                                        required
                                        className={`${inputClass} font-mono tabular-nums`}
                                        placeholder="0.00"
                                        value={formData.quantity}
                                        onChange={(e) =>
                                          setFormData({ ...formData, quantity: e.target.value })
                                        }
                                      />
                                    </div>
                                    <div>
                                      <label className={labelClass}>ปันผลต่อหุ้น *</label>
                                      <input
                                        type="number"
                                        step="any"
                                        required
                                        className={`${inputClass} font-mono tabular-nums`}
                                        placeholder="0.00"
                                        value={formData.pricePerUnit}
                                        onChange={(e) =>
                                          setFormData({ ...formData, pricePerUnit: e.target.value })
                                        }
                                      />
                                    </div>
                                    <div>
                                      <label className={labelClass}>ภาษีหัก ณ ที่จ่าย</label>
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        className={`${inputClass} font-mono tabular-nums`}
                                        placeholder="0.00"
                                        value={formData.taxWithheld}
                                        onChange={(e) => {
                                          setSelectedTaxPresetRate(null)
                                          setFormData({ ...formData, taxWithheld: e.target.value })
                                        }}
                                      />
                                    </div>
                                  </div>
                                )}
                              </div>

                              {/* Section 3: Live Net Summary Box */}
                              <div
                                className={`p-4 rounded-xl bg-[#181C25] border flex flex-wrap items-center justify-between gap-3 ${
                                  divPreview.net > 0 ? 'border-emerald-500/25' : 'border-white/[0.06]'
                                }`}
                              >
                                <div className="space-y-0.5 min-w-0">
                                  <p className="text-[11px] text-zinc-300 font-semibold uppercase tracking-wider">
                                    เงินปันผลเข้าบัญชีสุทธิ
                                  </p>
                                  <p className="text-[11px] text-zinc-400 font-mono tabular-nums">
                                    {dividendMode === 'net'
                                      ? 'บันทึกเฉพาะยอดรับสุทธิ'
                                      : `ก่อนหัก ${currSym}${(divPreview.gross ?? 0).toLocaleString('en-US', {
                                          minimumFractionDigits: 2,
                                          maximumFractionDigits: 2,
                                        })} − ภาษี ${currSym}${divPreview.tax.toLocaleString('en-US', {
                                          minimumFractionDigits: 2,
                                          maximumFractionDigits: 2,
                                        })}${
                                          divPreview.effectiveTaxRatePercent !== null
                                            ? ` (${divPreview.effectiveTaxRatePercent.toFixed(1)}%)`
                                            : ''
                                        }${
                                          divPreview.fee > 0
                                            ? ` − ค่าธรรมเนียม ${currSym}${divPreview.fee.toLocaleString(
                                                'en-US',
                                                { minimumFractionDigits: 2, maximumFractionDigits: 2 }
                                              )}`
                                            : ''
                                        }`}
                                  </p>
                                  {matchedHolding &&
                                    matchedHolding.quantity > 0 &&
                                    divPreview.impliedPerShare !== null && (
                                      <p className="text-[11px] text-zinc-400 font-mono tabular-nums">
                                        ถือปัจจุบัน{' '}
                                        {matchedHolding.quantity.toLocaleString('en-US', {
                                          maximumFractionDigits: 4,
                                        })}{' '}
                                        หุ้น · เฉลี่ย ≈ {currSym}
                                        {divPreview.impliedPerShare.toFixed(4)} / หุ้น
                                      </p>
                                    )}
                                </div>
                                <div className="text-right shrink-0">
                                  <span
                                    className={`text-xl font-bold font-mono tabular-nums ${
                                      divPreview.net < 0 ? 'text-rose-400' : 'text-emerald-400'
                                    }`}
                                  >
                                    {divPreview.net > 0 ? '+' : ''}
                                    {currSym}
                                    {divPreview.net.toLocaleString('en-US', {
                                      minimumFractionDigits: 2,
                                      maximumFractionDigits: 2,
                                    })}{' '}
                                    <span className="text-xs font-semibold text-zinc-400">
                                      {expectedCurrency}
                                    </span>
                                  </span>
                                </div>
                              </div>

                              {/* Section 4: Collapsible Advanced Drawer */}
                              <div className="rounded-xl border border-white/[0.08] bg-[#181C25]/50 overflow-hidden">
                                <button
                                  type="button"
                                  onClick={() => setShowAdvancedDividend((prev) => !prev)}
                                  className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs text-zinc-300 hover:text-white transition-colors cursor-pointer"
                                >
                                  <span className="flex items-center gap-2 font-medium">
                                    <span>
                                      ตัวเลือกเพิ่มเติม (ค่าธรรมเนียม, เลขอ้างอิง, บันทึก,
                                      กรอกแบบต่อหุ้น)
                                    </span>
                                    {hasAdvancedValue && (
                                      <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                                    )}
                                  </span>
                                  <ChevronDown
                                    className={`w-4 h-4 text-zinc-400 transition-transform ${
                                      showAdvancedDividend ? 'rotate-180' : ''
                                    }`}
                                  />
                                </button>
                                {showAdvancedDividend && (
                                  <div className="px-3.5 pb-3.5 pt-1 space-y-3 border-t border-white/[0.06]">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                      {!isNetOnly && (
                                        <div>
                                          <label className={labelClass}>
                                            ค่าธรรมเนียม ({expectedCurrency})
                                          </label>
                                          <input
                                            type="number"
                                            min="0"
                                            step="any"
                                            placeholder="0.00"
                                            className={`${inputClass} font-mono tabular-nums`}
                                            value={formData.fee}
                                            onChange={(e) =>
                                              setFormData({ ...formData, fee: e.target.value })
                                            }
                                          />
                                        </div>
                                      )}
                                      <div>
                                        <label className={labelClass}>
                                          เลขอ้างอิงโบรกเกอร์ (ถ้ามี)
                                        </label>
                                        <input
                                          className={inputClass}
                                          maxLength={120}
                                          value={brokerReference}
                                          onChange={(e) => setBrokerReference(e.target.value)}
                                        />
                                      </div>
                                    </div>
                                    <div>
                                      <label className={labelClass}>บันทึกเพิ่มเติม</label>
                                      <input
                                        type="text"
                                        className={inputClass}
                                        placeholder="เช่น ปันผลไตรมาส 4"
                                        value={formData.note}
                                        onChange={(e) =>
                                          setFormData({ ...formData, note: e.target.value })
                                        }
                                      />
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setDividendMode((prev) =>
                                          prev === 'perShare' ? 'gross' : 'perShare'
                                        )
                                      }
                                      className="text-xs text-indigo-400 hover:text-indigo-300 font-medium underline cursor-pointer"
                                    >
                                      {dividendMode === 'perShare'
                                        ? 'เปลี่ยนเป็นกรอกยอดรวมเป็นก้อน (แนะนำ)'
                                        : 'ต้องการกรอกแบบจำนวนหุ้น × ปันผลต่อหุ้นแทน?'}
                                    </button>
                                  </div>
                                )}
                              </div>
                            </>
                          )
                        })()}
                      </>
                    ) : (
                      <>
                        {/* Quick Asset Category Selector (Supports Dime! Gold 99.99% & Thai Gold 96.5%) */}
                        <div>
                          <label className={labelClass}>ประเภทสินทรัพย์ที่ต้องการบันทึก</label>
                          <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                            {[
                              {
                                id: 'US' as const,
                                label: '🇺🇸 หุ้นสหรัฐฯ',
                                active: formData.market === 'US' && formData.assetType !== 'gold',
                              },
                              {
                                id: 'TH' as const,
                                label: '🇹🇭 หุ้นไทย / กองทุน',
                                active: formData.market === 'TH' && formData.assetType !== 'gold',
                              },
                              {
                                id: 'DIME_GOLD' as const,
                                label: '🪙 ทอง Dime! 99.99%',
                                active:
                                  formData.assetType === 'gold' && !isThai965GoldTicker(formData.ticker),
                              },
                              {
                                id: 'THAI_GOLD' as const,
                                label: '🥇 ทองไทย 96.5%',
                                active:
                                  formData.assetType === 'gold' && isThai965GoldTicker(formData.ticker),
                              },
                              {
                                id: 'CRYPTO' as const,
                                label: '₿ คริปโต',
                                active: formData.market === 'CRYPTO' || formData.assetType === 'crypto',
                              },
                            ].map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => selectManualCategory(opt.id)}
                                className={`px-2.5 py-2 rounded-xl text-[11px] font-bold border transition-all cursor-pointer text-center ${
                                  opt.active
                                    ? opt.id === 'DIME_GOLD' || opt.id === 'THAI_GOLD'
                                      ? 'bg-amber-500/20 text-amber-200 border-amber-400/50 shadow-sm'
                                      : 'bg-indigo-600/25 text-indigo-200 border-indigo-400/50 shadow-sm'
                                    : 'bg-[#181C25] text-zinc-400 hover:text-white border-white/[0.08]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Account Selection */}
                        <div>
                          <label className={labelClass}>บัญชีการเงิน *</label>
                          <select
                            className={inputClass}
                            value={accountId}
                            onChange={(e) => setFormData({ ...formData, accountId: e.target.value })}
                            required
                          >
                            {accounts.map((acc) => (
                              <option key={acc.id} value={acc.id}>
                                {acc.accountName} ({accountTypeLabel(acc.accountType)} — {acc.currency})
                              </option>
                            ))}
                          </select>
                          {hasCurrencyMismatch && matchingCurrencyAccounts[0] && (
                            <p className="mt-1 text-[11px] text-amber-300 flex items-center justify-between gap-2">
                              <span>
                                สกุลเงินบัญชี ({selectedAccount?.currency}) ไม่ตรงกับตลาด (
                                {expectedCurrency})
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setFormData((prev) => ({
                                    ...prev,
                                    accountId: matchingCurrencyAccounts[0].id,
                                  }))
                                }
                                className="font-semibold underline cursor-pointer shrink-0"
                              >
                                สลับเป็น {matchingCurrencyAccounts[0].accountName}
                              </button>
                            </p>
                          )}
                        </div>

                  {/* Transaction Type & Date */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className={labelClass}>ประเภทรายการ *</label>
                      <select
                        className={inputClass}
                        value={formData.txnType}
                        onChange={(e) => setFormData({ ...formData, txnType: e.target.value as TransactionType })}
                      >
                        <option value="BUY">ซื้อ (BUY)</option>
                        <option value="SELL">ขาย (SELL)</option>
                        <option value="DIVIDEND">ปันผล (DIVIDEND)</option>
                        <option value="DEPOSIT">ฝากเงิน (DEPOSIT)</option>
                        <option value="WITHDRAW">ถอนเงิน (WITHDRAW)</option>
                        <option value="FEE">ค่าธรรมเนียม (FEE)</option>
                      </select>
                    </div>
                    <div>
                      <label className={labelClass}>วันที่ทำรายการ *</label>
                      <input
                        type="date"
                        className={inputClass}
                        value={formData.txnDate}
                        onChange={(e) => setFormData({ ...formData, txnDate: e.target.value })}
                        required
                      />
                    </div>
                  </div>

                  {/* Ticker & Market */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div className="col-span-1">
                      <label className={labelClass}>{isGoldMode ? 'ประเภทสินทรัพย์' : 'ตลาด'}</label>
                      {isGoldMode ? (
                        <select
                          className={inputClass}
                          value={isThai965GoldTicker(formData.ticker) ? 'GOLD965' : 'XAU'}
                          onChange={(e) =>
                            selectManualCategory(e.target.value === 'GOLD965' ? 'THAI_GOLD' : 'DIME_GOLD')
                          }
                        >
                          <option value="XAU">🪙 ทอง Dime! 99.99% (USD/oz)</option>
                          <option value="GOLD965">🥇 ทองไทย 96.5% (THB/บาททอง)</option>
                        </select>
                      ) : (
                        <select
                          className={inputClass}
                          value={formData.market}
                          onChange={(e) => {
                            const nextMkt = e.target.value as Market
                            const nextCurr = nextMkt === 'TH' ? 'THB' : 'USD'
                            const currAcc = accounts.find((a) => a.id === accountId)
                            const autoAcc =
                              currAcc && currAcc.currency?.toUpperCase() === nextCurr
                                ? currAcc.id
                                : accounts.find((a) => a.currency?.toUpperCase() === nextCurr)?.id ||
                                  accountId
                            setFormData({
                              ...formData,
                              market: nextMkt,
                              assetType: nextMkt === 'CRYPTO' ? 'crypto' : 'stock',
                              accountId: autoAcc,
                            })
                          }}
                        >
                          <option value="US">หุ้นสหรัฐ</option>
                          <option value="TH">หุ้นไทย / กองทุน</option>
                          <option value="CRYPTO">คริปโต</option>
                        </select>
                      )}
                    </div>
                    <div className="col-span-1 sm:col-span-2">
                      <label className={labelClass}>
                        {isGoldMode ? 'รหัสอ้างอิงทองคำ *' : 'ชื่อย่อสินทรัพย์ *'}
                      </label>
                      <input
                        type="text"
                        className={`${inputClass} font-mono uppercase font-semibold`}
                        placeholder={isGoldMode ? 'XAU หรือ GOLD965' : 'GOOGL, MU, AAPL, BTC'}
                        value={formData.ticker}
                        onChange={(e) => setFormData({ ...formData, ticker: e.target.value.toUpperCase() })}
                        required
                      />
                    </div>
                  </div>

              {/* Dime! Gold Live Price & Smart Unit/Spend Calculator */}
              {!isDividend && isGoldMode && (
                <div className="p-3.5 rounded-xl bg-amber-500/[0.07] border border-amber-500/25 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs">
                      <span className="font-bold text-amber-300 flex items-center gap-1.5">
                        🪙 ตัวช่วยคำนวณทองคำ ({isThai965GoldTicker(formData.ticker) ? 'ไทย 96.5%' : 'Dime! Gold 99.99%'})
                      </span>
                      {goldLiveQuote && goldLiveQuote.xauUsdPerOz != null && (
                        <p className="text-[11px] text-amber-200/80 font-mono mt-0.5">
                          Spot โลก: ${goldLiveQuote.xauUsdPerOz.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/oz
                          {' · '}USD/THB {goldLiveQuote.usdThbRate?.toFixed(2) ?? 'รอยืนยัน'}
                          {goldLiveQuote.thai965ThbPerBaht != null && ' · ทอง 96.5% ประมาณ ฿' + goldLiveQuote.thai965ThbPerBaht.toLocaleString() + '/บาททอง'}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => fetchLiveGoldPrice(true)}
                      disabled={fetchingGoldPrice}
                      className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-400/30 transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      {fetchingGoldPrice ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <TrendingUp className="w-3 h-3" />
                      )}
                      <span>ดึงราคาทองสด</span>
                    </button>
                  </div>

                  {/* Mode Pills */}
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {(isThai965GoldTicker(formData.ticker)
                      ? [
                          { id: 'weight_oz' as const, label: '⚖️ กรอกเป็นบาททอง' },
                          { id: 'amount_thb' as const, label: '฿ กรอกยอดเงินบาท' },
                          { id: 'weight_grams' as const, label: '📏 กรอกเป็นกรัม' },
                        ]
                      : [
                          { id: 'amount_usd' as const, label: '$ กรอกยอดเงิน USD' },
                          { id: 'amount_thb' as const, label: '฿ กรอกยอดเงินบาท (THB)' },
                          { id: 'weight_oz' as const, label: '⚖️ กรอกน้ำหนัก (oz)' },
                          { id: 'weight_grams' as const, label: '📏 กรอกน้ำหนัก (กรัม)' },
                        ]
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setGoldInputMode(m.id)
                          setGoldCalcInput('')
                        }}
                        className={`px-2.5 py-1 rounded-lg font-semibold border transition-all cursor-pointer ${
                          goldInputMode === m.id
                            ? 'bg-amber-400/25 text-amber-100 border-amber-300/50'
                            : 'bg-black/30 text-zinc-400 hover:text-white border-white/[0.06]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {goldInputMode !== 'weight_oz' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
                      <div>
                        <label className="text-[11px] text-amber-200/90 block mb-1">
                          {goldInputMode === 'amount_usd'
                            ? 'จำนวนเงินที่ซื้อ/ขาย (USD)'
                            : goldInputMode === 'amount_thb'
                            ? 'จำนวนเงินที่ซื้อ/ขาย (THB)'
                            : 'น้ำหนักทองคำ (กรัม)'}
                        </label>
                        <input
                          type="number"
                          step="any"
                          value={goldCalcInput}
                          onChange={(e) => setGoldCalcInput(e.target.value)}
                          placeholder={
                            goldInputMode === 'amount_usd'
                              ? 'เช่น 100.00'
                              : goldInputMode === 'amount_thb'
                              ? 'เช่น 3500'
                              : 'เช่น 1.55'
                          }
                          className="w-full bg-[#12151C] border border-amber-400/30 rounded-lg px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-amber-400"
                        />
                      </div>
                      <div className="text-[11px] text-amber-200/80 font-mono pb-2">
                        {quantityNum > 0
                          ? `➔ น้ำหนักที่บันทึก: ${quantityNum} ${getAssetUnitLabel(
                              formData.ticker,
                              formData.assetType
                            )} (${formatGoldWeightSublabel(
                              quantityNum,
                              formData.ticker,
                              formData.assetType
                            )})`
                          : 'ใส่จำนวนเงิน/น้ำหนัก + ราคาต่อหน่วย เพื่อคำนวณอัตโนมัติ'}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Quantity & Price (non-dividend) */}
              {!isDividend && <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className={labelClass}>
                    จำนวน ({getAssetUnitLabel(formData.ticker, formData.assetType)}) *
                  </label>
                  <input
                    type="number"
                    step="any"
                    className={`${inputClass} font-mono`}
                    placeholder={isGoldMode ? '0.000000' : '0.00'}
                    value={formData.quantity}
                    onChange={(e) => {
                      if (isGoldMode) setGoldInputMode('weight_oz')
                      setFormData({ ...formData, quantity: e.target.value })
                    }}
                    required
                  />
                  {isGoldMode && quantityNum > 0 && (
                    <p className="text-[11px] text-amber-300/80 font-mono mt-1">
                      {formatGoldWeightSublabel(quantityNum, formData.ticker, formData.assetType)}
                    </p>
                  )}
                </div>
                <div>
                  <label className={labelClass}>
                    {isGoldMode
                      ? isThai965GoldTicker(formData.ticker)
                        ? 'ราคาต่อบาททอง (THB) *'
                        : 'ราคาทองต่อออนซ์ (USD/oz) *'
                      : isDividend ? 'ปันผลต่อหุ้น *' : 'ราคาต่อหน่วย *'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    className={`${inputClass} font-mono`}
                    placeholder="0.00"
                    value={formData.pricePerUnit}
                    onChange={(e) => setFormData({ ...formData, pricePerUnit: e.target.value })}
                    required
                  />
                </div>
              </div>}

              {/* Fee & Tax (non-dividend) */}
              {!isDividend && <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className={labelClass}>ค่าธรรมเนียม</label>
                    {!isDividend && <button
                      type="button"
                      onClick={() => setShowFeeCalculator(!showFeeCalculator)}
                      className="inline-flex items-center gap-1 text-[11px] text-indigo-400 hover:text-indigo-300 font-medium transition-colors cursor-pointer"
                    >
                      <Calculator className="w-3 h-3" />
                      <span>{showFeeCalculator ? 'ซ่อนตัวช่วยคำนวณ' : 'แจกแจงค่าธรรมเนียม'}</span>
                    </button>}
                  </div>
                  <input
                    type="number"
                    step="any"
                    className={`${inputClass} font-mono`}
                    placeholder="0.00"
                    value={formData.fee}
                    onChange={(e) => setFormData({ ...formData, fee: e.target.value })}
                  />
                </div>
                <div>
                  <label className={labelClass}>ภาษีหัก ณ ที่จ่าย</label>
                  <input
                    type="number"
                    step="any"
                    className={`${inputClass} font-mono`}
                    placeholder="0.00"
                    value={formData.taxWithheld}
                    onChange={(e) => setFormData({ ...formData, taxWithheld: e.target.value })}
                  />
                </div>
              </div>}

              {/* Fee Breakdown Calculator Expandable Box */}
              {showFeeCalculator && !isDividend && (
                <div className="p-3.5 rounded-xl bg-[#141722] border border-indigo-500/20 space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white flex items-center gap-1.5">
                      <Calculator className="w-3.5 h-3.5 text-indigo-400" />
                      แจกแจงค่าธรรมเนียม ({isThaiMarket ? 'หุ้นไทย THB' : 'หุ้นนอก USD'})
                    </span>
                    <span className="text-[10px] text-zinc-400 font-mono">VAT 7% อัตโนมัติ</span>
                  </div>

                  {isThaiMarket ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      <div>
                        <label className="text-[10px] text-zinc-400 block mb-0.5">ค่าคอมมิชชั่น (THB)</label>
                        <input
                          type="number"
                          step="any"
                          placeholder="0.00"
                          value={feeBreakdown.commission}
                          onChange={(e) => setFeeBreakdown({ ...feeBreakdown, commission: e.target.value })}
                          className="w-full bg-[#12151C] border border-white/10 rounded px-2.5 py-1 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-zinc-400 block mb-0.5">ค่าธรรมเนียมอื่นๆ ตลาดฯ (THB)</label>
                        <input
                          type="number"
                          step="any"
                          placeholder="0.00"
                          value={feeBreakdown.otherFees}
                          onChange={(e) => setFeeBreakdown({ ...feeBreakdown, otherFees: e.target.value })}
                          className="w-full bg-[#12151C] border border-white/10 rounded px-2.5 py-1 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div className="sm:col-span-2 text-[10px] text-zinc-400 font-mono">
                        + VAT 7%: ฿{vatCalculated.toFixed(2)} THB
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      <div>
                        <label className="text-[10px] text-zinc-400 block mb-0.5">ค่าคอมมิชชั่น (USD)</label>
                        <input
                          type="number"
                          step="any"
                          placeholder="0.00"
                          value={feeBreakdown.commission}
                          onChange={(e) => setFeeBreakdown({ ...feeBreakdown, commission: e.target.value })}
                          className="w-full bg-[#12151C] border border-white/10 rounded px-2.5 py-1 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-zinc-400 block mb-0.5">VAT 7% (คำนวณจากคอมฯ)</label>
                        <input
                          type="text"
                          readOnly
                          value={`$${vatCalculated.toFixed(4)}`}
                          className="w-full bg-[#12151C]/60 border border-white/5 rounded px-2.5 py-1 text-zinc-400 font-mono text-xs cursor-not-allowed"
                        />
                      </div>
                      {isSellTxn && (
                        <>
                          <div>
                            <label className="text-[10px] text-zinc-400 block mb-0.5">ค่าธรรมเนียมตลาดฯ (SEC Fee)</label>
                            <input
                              type="number"
                              step="any"
                              placeholder="0.00"
                              value={feeBreakdown.secFee}
                              onChange={(e) => setFeeBreakdown({ ...feeBreakdown, secFee: e.target.value })}
                              className="w-full bg-[#12151C] border border-white/10 rounded px-2.5 py-1 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-zinc-400 block mb-0.5">ค่าธรรมเนียมการขาย (TAF Fee)</label>
                            <input
                              type="number"
                              step="any"
                              placeholder="0.00"
                              value={feeBreakdown.tafFee}
                              onChange={(e) => setFeeBreakdown({ ...feeBreakdown, tafFee: e.target.value })}
                              className="w-full bg-[#12151C] border border-white/10 rounded px-2.5 py-1 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                            />
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2 border-t border-white/[0.06]">
                    <div className="text-[11px] text-zinc-300 font-mono">
                      รวมค่าธรรมเนียม:{' '}
                      <span className="font-bold text-white">
                        {isThaiMarket ? '฿' : '$'}
                        {totalBreakdownFee.toFixed(2)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setFormData({ ...formData, fee: totalBreakdownFee.toFixed(2) })
                        setShowFeeCalculator(false)
                      }}
                      className="px-3 py-1 rounded-lg text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-500 transition-colors cursor-pointer"
                    >
                      นำไปใช้ในฟอร์ม
                    </button>
                  </div>
                </div>
              )}

              {/* Total Box & Note (non-dividend) */}
              {!isDividend && (
                <>
                  <div className="p-4 rounded-xl bg-[#181C25] border border-white/[0.06] flex items-center justify-between gap-4">
                    <div>
                      <p className="text-[11px] text-zinc-400 font-semibold uppercase tracking-wider">
                        ยอดรวมโดยประมาณ
                      </p>
                      <p className="text-[11px] text-zinc-400 font-mono mt-0.5">
                        {formData.txnType === 'SELL'
                          ? '(จำนวน × ราคา) - ค่าธรรมเนียม - ภาษี'
                          : formData.txnType === 'FEE'
                          ? 'ค่าธรรมเนียม'
                          : '(จำนวน × ราคา) + ค่าธรรมเนียม'}
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="text-xl font-bold text-white font-mono tabular-nums">
                        {formData.market === 'TH' ? '฿' : '$'}
                        {isNaN(Number(totalAmount)) ? '0.00' : Number(totalAmount).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                      </span>
                    </div>
                  </div>

                  {/* Note */}
                  <div>
                    <label className={labelClass}>บันทึกเพิ่มเติม</label>
                    <input
                      type="text"
                      className={inputClass}
                      placeholder="เช่น DCA ประจำเดือน, ซื้อตามแผน"
                      value={formData.note}
                      onChange={(e) => setFormData({ ...formData, note: e.target.value })}
                    />
                  </div>
                </>
              )}
                      </>
                    )}
            </form>
          </div>
        )}
      </>
    )}
  </div>

        {duplicateWarning && (
          <label className="mx-4 mb-3 flex items-center gap-2 text-xs text-amber-200">
            <input type="checkbox" checked={allowPotentialDuplicate} onChange={event => setAllowPotentialDuplicate(event.target.checked)} />
            ตรวจประวัติแล้ว ยืนยันว่าปันผลที่พบว่าอาจซ้ำเป็นคนละรายการ
          </label>
        )}
        {/* Sticky Modal Footer Action Bar (Always reachable on mobile & desktop) */}
        {(hasExtracted || tab !== 'photos' || uploadedFiles.length > 0) && (
          <div className="shrink-0 border-t border-white/[0.08] bg-[#12151C]/95 backdrop-blur-md px-4 sm:px-6 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {hasExtracted ? (
              <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-3">
                <button
                  type="button"
                  onClick={() => setHasExtracted(false)}
                  className="text-xs text-zinc-400 hover:text-white px-3 py-2.5 rounded-xl border border-white/10 hover:bg-white/[0.04] transition-colors cursor-pointer"
                >
                  ย้อนกลับ
                </button>
                <button
                  type="button"
                  onClick={handleAddBlankRow}
                  className="inline-flex items-center justify-center gap-1.5 text-xs text-indigo-300 hover:text-white px-3 py-2.5 border border-white/10 rounded-xl hover:bg-white/[0.04] transition-all cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>เพิ่มอีกรายการ</span>
                </button>
                <button
                  type="button"
                  onClick={handleBatchSave}
                  disabled={
                    submitting ||
                    (extractedTxns.filter((t) => t.selected).length === 0 &&
                      extractedCash.filter((c) => c.selected).length === 0)
                  }
                  className="w-full sm:w-auto sm:flex-1 bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 py-2.5 px-4 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-lg shadow-emerald-600/25 cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>กำลังบันทึกทุกรายการ...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      <span>
                        บันทึกทุกรายการเข้าสู่ระบบ (
                        {extractedTxns.filter((t) => t.selected).length +
                          extractedCash.filter((c) => c.selected).length}{' '}
                        รายการ)
                      </span>
                    </>
                  )}
                </button>
              </div>
            ) : tab === 'photos' && uploadedFiles.length > 0 ? (
              <button
                type="button"
                onClick={handleAnalyzeMultiImages}
                disabled={parsing}
                className="w-full bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 py-3 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-lg shadow-indigo-600/25 cursor-pointer"
              >
                {parsing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>AI กำลังวิเคราะห์สลิปทั้ง {uploadedFiles.length} ภาพ...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4 text-amber-300" />
                    <span>วิเคราะห์ข้อมูลทุกภาพด้วย AI ({uploadedFiles.length} ภาพ)</span>
                  </>
                )}
              </button>
            ) : tab === 'ai' ? (
              <button
                type="submit"
                form="ai-parse-form"
                disabled={parsing || !nlText.trim()}
                className="w-full bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 py-3 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-lg shadow-indigo-600/25 cursor-pointer"
              >
                {parsing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>AI กำลังวิเคราะห์ข้อความและแยกทุกรายการธุรกรรม...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4 text-amber-300" />
                    <span>วิเคราะห์ข้อความด้วย AI (ดึงทุกหุ้นพร้อมกัน)</span>
                  </>
                )}
              </button>
            ) : tab === 'manual' ? (
              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 rounded-xl text-xs text-zinc-400 hover:text-white border border-white/10 hover:bg-white/[0.04] transition-colors cursor-pointer"
                  disabled={submitting}
                >
                  ยกเลิก
                </button>
                <button
                  type="submit"
                  form="manual-form"
                  disabled={submitting}
                  className="flex-1 sm:flex-initial bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 px-6 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 shadow-lg shadow-indigo-600/25 cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>กำลังบันทึก...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>{isDividend ? 'บันทึกปันผล' : 'บันทึกรายการ'}</span>
                    </>
                  )}
                </button>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* ── Source Slip Lightbox Preview ── */}
      {previewImageIndex !== null && uploadedFiles[previewImageIndex] && (
        <div
          onClick={() => setPreviewImageIndex(null)}
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/90 backdrop-blur-sm p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-3xl w-full bg-[#12151C] border border-white/10 rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
          >
            <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-bold text-white truncate">
                  สลิป #{previewImageIndex + 1}: {uploadedFiles[previewImageIndex].name}
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {uploadedFiles.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewImageIndex(
                          (previewImageIndex - 1 + uploadedFiles.length) % uploadedFiles.length
                        )
                      }
                      className="p-1.5 rounded-lg bg-[#181C25] text-zinc-300 hover:text-white border border-white/10 cursor-pointer"
                      aria-label="ภาพก่อนหน้า"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewImageIndex((previewImageIndex + 1) % uploadedFiles.length)
                      }
                      className="p-1.5 rounded-lg bg-[#181C25] text-zinc-300 hover:text-white border border-white/10 cursor-pointer"
                      aria-label="ภาพถัดไป"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewImageIndex(null)}
                  className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] cursor-pointer"
                  aria-label="ปิดภาพตัวอย่าง"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4 bg-black/60 flex items-center justify-center">
              <img
                src={uploadedFiles[previewImageIndex].base64}
                alt={uploadedFiles[previewImageIndex].name}
                className="max-h-[75vh] w-auto object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}

      {/* ── Status Modal (Loading / Success / Error Popups) ── */}
      {statusModal && (
        <StatusModal
          isOpen={statusModal.isOpen}
          type={statusModal.type}
          title={statusModal.title}
          description={statusModal.description}
          progressStep={statusModal.progressStep}
          details={statusModal.details}
          primaryAction={statusModal.primaryAction}
          secondaryAction={statusModal.secondaryAction}
          onClose={() => {
            const wasSuccess = statusModal.type === 'success'
            setStatusModal(null)
            if (wasSuccess) {
              if (onSuccess) onSuccess()
              onClose()
            }
          }}
          autoCloseMs={statusModal.autoCloseMs}
        />
      )}
    </div>,
    document.body
  )
}
