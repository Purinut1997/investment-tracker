'use client'

import Link from 'next/link'
import { buildCopilotDeepLink } from '@/lib/ai/quick-questions'
import type { DailyBriefFreshness } from '@/lib/ai/daily-brief-freshness'
import { AdvisorPlanPanel } from '@/components/advisor/AdvisorPlanPanel'

import React, { useState, useEffect, useRef, useMemo } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import { AppShell } from '@/components/AppShell'
import { PageHeader } from '@/components/PageHeader'
import { QuickAddModal } from '@/components/QuickAddModal'
import { StockLogo } from '@/components/StockLogo'
import { AiBriefViewer } from '@/components/daily-plan/AiBriefViewer'
import { MarketRegimeGauge } from '@/components/daily-plan/MarketRegimeGauge'
import { BenchmarkCard } from '@/components/daily-plan/BenchmarkCard'
import { MarketRadarPanel } from '@/components/daily-plan/MarketRadarPanel'
import { ChecklistDetailModal } from '@/components/daily-plan/ChecklistDetailModal'
import { StockDetailModal } from '@/components/market-watch/StockDetailModal'
import {
  CalendarCheck,
  Calendar,
  ChevronLeft,
  ChevronRight,
  TrendingUp,
  TrendingDown,
  Compass,
  ShieldCheck,
  AlertTriangle,
  Flame,
  CheckCircle2,
  Circle,
  Plus,
  Trash2,
  RefreshCw,
  Loader2,
  ArrowRight,
  DollarSign,
  Wallet,
  Activity,
  Target,
  FileText,
  Save,
  Check,
  Zap,
  Info,
  SlidersHorizontal,
  Layers,
  ArrowUpRight,
  ArrowDownRight,
  Sparkles,
} from 'lucide-react'

interface ChecklistItem {
  id: string
  text: string
  done: boolean
  category?: 'routine' | 'action' | 'review'
}

interface TargetAction {
  id: string
  ticker: string
  action: 'BUY' | 'SELL' | 'HOLD' | 'WATCH'
  targetPrice?: number
  note?: string
  status: 'PENDING' | 'EXECUTED' | 'CANCELLED'
}

interface MarketBenchmark {
  symbol: string
  name: string
  price: number
  changePercent: number
  change?: number
  high?: number
  low?: number
  previousClose?: number
  currency: string
  category?: string
}

interface PortfolioTriggerItem {
  ticker: string
  assetName: string
  market: string
  currency: string
  observedAt?: string | null
  currentPrice: number
  unrealizedPnLPercent: number
  allocationPercent: number
  positionWeight: number | null
  currentValueBase: number
  rsi14: number | null
  supportS1: number | null
  resistanceR1: number | null
  sma50: number | null
  pullbackFromHigh: number
  distanceToS1Percent: number | null
  distanceToR1Percent: number | null
  signalType: 'STRONG_DIP_BUY' | 'NEAR_SUPPORT' | 'ACCUMULATE' | 'OVERBOUGHT_RESISTANCE' | 'NEUTRAL'
  badgeText: string
  badgeClass: string
  actionPriority: 'HIGH' | 'MEDIUM' | 'NORMAL'
  actionTag: string
  actionTagColor: string
  technicalReason: string
}

interface DailyPlanApiResponse {
  planDate: string
  isToday: boolean
  baseCurrency: string
  totalPortfolioValue: number
  investedValue: number
  positionCap: number
  positionCapBasis?: 'totalPortfolio' | 'investedAssets'
  valuationIssues?: string[]
  totalCash: number
  marketOverview: {
    regime: {
      type: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'VOLATILE'
      title: string
      description: string
      color: string
      bg: string
      score?: number
      tierLabel?: string
      drivers?: {
        equityMomentum: number
        vixPrice: number
        btcChange: number
      }
      fearGreed?: {
        score: number
        rating: string
        ratingLabelTh: string
        previousClose: number
        previous1Week?: number
        source: string
      }
      playbook?: {
        donts: string[]
        dos: string[]
      }
    }
    benchmarks: MarketBenchmark[]
    usdThbRate: number | null
    macro?: {
      dxy?: { price: number; changePercent: number; observedAt?: string; source?: string } | null
      tnx?: { price: number; changePercent: number; observedAt?: string; source?: string } | null
    }
  }
  portfolioTriggers: PortfolioTriggerItem[]
  plan: {
    id: string | null
    marketBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'VOLATILE'
    notes: string
    checklist: ChecklistItem[]
    targetActions: TargetAction[]
    updatedAt: string | null
  }
  portfolioKey?: string | null
  aiBriefing: {
    text: string
    modelUsed: string
    updatedAt: string
    asOf?: string | null
    freshness: DailyBriefFreshness
  } | null
  lastUpdated: string
}

const fetcher = async (url: string) => {
  const response = await fetch(url)
  if (!response.ok) throw new Error('โหลดแผนประจำวันไม่สำเร็จ')
  return response.json()
}

function getTodayDateString(): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  return formatter.format(new Date())
}

function formatThaiDate(dateStr: string): string {
  try {
    const [year, month, day] = dateStr.split('-').map(Number)
    const date = new Date(year, month - 1, day)
    return date.toLocaleDateString('th-TH', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })
  } catch {
    return dateStr
  }
}

function shiftDate(dateStr: string, days: number): string {
  const [year, month, day] = dateStr.split('-').map(Number)
  const d = new Date(year, month - 1, day)
  d.setDate(d.getDate() + days)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

export default function DailyPlanPage() {
  const todayStr = useMemo(() => getTodayDateString(), [])
  const [selectedDate, setSelectedDate] = useState<string>(todayStr)
  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const [selectedStock, setSelectedStock] = useState<{
    symbol: string
    name?: string
    market?: 'US' | 'TH'
  } | null>(null)
  const [quickAddInitialData, setQuickAddInitialData] = useState<{
    ticker?: string
    action?: 'BUY' | 'SELL' | 'DIVIDEND' | 'DEPOSIT' | 'WITHDRAW' | 'FEE'
    price?: number
    market?: 'US' | 'TH' | 'CRYPTO'
    assetName?: string
  } | undefined>(undefined)

  const handleOpenQuickAddForAction = (action: TargetAction) => {
    setQuickAddInitialData({
      ticker: action.ticker,
      action: action.action as any,
      price: action.targetPrice,
    })
    setQuickAddOpen(true)
  }

  // Local state for interactive editing
  const [marketBias, setMarketBias] = useState<'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'VOLATILE'>('NEUTRAL')
  const [notesDrafts, setNotesDrafts] = useState<Record<string, string>>({})
  const [checklist, setChecklist] = useState<ChecklistItem[]>([])
  const [targetActions, setTargetActions] = useState<TargetAction[]>([])
  const [newChecklistText, setNewChecklistText] = useState('')
  const [activeChecklistModalItem, setActiveChecklistModalItem] = useState<ChecklistItem | null>(null)

  // New action form state
  const [newTicker, setNewTicker] = useState('')
  const [newActionType, setNewActionType] = useState<'BUY' | 'SELL' | 'HOLD' | 'WATCH'>('BUY')
  const [newTargetPrice, setNewTargetPrice] = useState<string>('')
  const [newActionNote, setNewActionNote] = useState('')

  // Trigger filter
  const [triggerTab, setTriggerTab] = useState<'ALL' | 'ALERTS_ONLY'>('ALERTS_ONLY')

  // Save & AI Status
  const [savingPlan, setSavingPlan] = useState(false)
  const [saveSuccess, setSaveSuccess] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const saveInFlight = useRef(false)
  const [generatingAi, setGeneratingAi] = useState(false)
  const [aiError, setAiError] = useState<string | null>(null)

  const apiUrl = `/api/daily-plan?date=${selectedDate}`
  const { mutate: updatePlanCache } = useSWRConfig()
  const { data, error, isLoading, mutate: revalidatePlan } = useSWR<DailyPlanApiResponse>(apiUrl, fetcher, {
    revalidateOnFocus: false,
  })

  const notes = notesDrafts[selectedDate] ?? data?.plan.notes ?? ''
  const setNotes = (value: string) => setNotesDrafts(previous => ({ ...previous, [selectedDate]: value }))

  // Sync server data to local state
  useEffect(() => {
    if (data?.plan) {
      setMarketBias(data.plan.marketBias || data.marketOverview?.regime?.type || 'NEUTRAL')
      setChecklist(data.plan.checklist || [])
      setTargetActions(data.plan.targetActions || [])
    }
  }, [data])

  // Save daily plan to server
  const handleSavePlan = async (
    customBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'VOLATILE',
    customChecklist?: ChecklistItem[],
    customActions?: TargetAction[],
    customNotes?: string
  ) => {
    if (saveInFlight.current || !data?.plan) return false
    saveInFlight.current = true
    setSavingPlan(true)
    setSaveSuccess(false)
    setSaveError(null)
    const changes = {
      marketBias: customBias,
      checklist: customChecklist,
      targetActions: customActions,
      notes: customNotes ?? (customBias === undefined && !customChecklist && !customActions ? notes : undefined),
    }
    try {
      const res = await fetch('/api/daily-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planDate: selectedDate, expectedUpdatedAt: data.plan.updatedAt, ...changes }),
      })
      const result = await res.json()
      if (!res.ok) throw new Error(result.error || 'บันทึกแผนไม่สำเร็จ')
      await updatePlanCache<DailyPlanApiResponse>(apiUrl, current => current ? { ...current, plan: { ...current.plan, ...result.plan } } : current, {
        revalidate: false,
      })
      if (changes.notes !== undefined) {
        setNotesDrafts(previous => {
          if (previous[selectedDate] !== changes.notes) return previous
          const next = { ...previous }
          delete next[selectedDate]
          return next
        })
      }
      setSaveSuccess(true)
      setTimeout(() => setSaveSuccess(false), 3000)
      return true
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'บันทึกแผนไม่สำเร็จ')
      return false
    } finally {
      saveInFlight.current = false
      setSavingPlan(false)
    }
  }

  // Toggle checklist item or open modal
  const handleItemClick = (item: ChecklistItem) => {
    if (!item.done) {
      setActiveChecklistModalItem(item)
    } else {
      // If already done, clicking toggles it back to undone
      handleToggleChecklist(item.id, false)
    }
  }

  const handleToggleChecklist = (id: string, forceDone?: boolean) => {
    const updated = checklist.map((item) =>
      item.id === id ? { ...item, done: forceDone !== undefined ? forceDone : !item.done } : item
    )
    handleSavePlan(undefined, updated)
  }

  // Add checklist item
  const handleAddChecklist = (e?: React.FormEvent) => {
    if (e) e.preventDefault()
    if (!newChecklistText.trim()) return
    const newItem: ChecklistItem = {
      id: Date.now().toString(),
      text: newChecklistText.trim(),
      done: false,
      category: 'action',
    }
    const updated = [...checklist, newItem]
    void handleSavePlan(undefined, updated).then(saved => { if (saved) setNewChecklistText('') })
  }

  // Add checklist item directly from AI Recommendation
  const handleAddToChecklistFromAi = (actionText: string) => {
    const cleanText = actionText.replace(/^[\d+.\-•*]\s*/, '').trim()
    if (!cleanText || savingPlan || checklist.some(item => item.text === cleanText)) return
    const newItem: ChecklistItem = {
      id: Date.now().toString(),
      text: cleanText,
      done: false,
      category: 'action',
    }
    const updated = [...checklist, newItem]
    handleSavePlan(undefined, updated)
  }

  // Delete checklist item
  const handleDeleteChecklist = (id: string) => {
    const updated = checklist.filter((item) => item.id !== id)
    handleSavePlan(undefined, updated)
  }

  // Add Target Action
  const handleAddAction = (ticker: string, defaultNote: string) => {
    const exists = targetActions.find((a) => a.ticker.toUpperCase() === ticker.toUpperCase() && a.status === 'PENDING')
    if (exists || savingPlan) return
    const newAction: TargetAction = {
      id: Date.now().toString(),
      ticker: ticker.toUpperCase(),
      action: 'WATCH',
      note: defaultNote,
      status: 'PENDING',
    }
    const updated = [...targetActions, newAction]
    handleSavePlan(undefined, undefined, updated)
  }

  // Add custom action from form
  const handleAddCustomAction = (e: React.FormEvent) => {
    e.preventDefault()
    if (!newTicker.trim()) return
    const newAction: TargetAction = {
      id: Date.now().toString(),
      ticker: newTicker.trim().toUpperCase(),
      action: newActionType,
      targetPrice: newTargetPrice ? Number(newTargetPrice) : undefined,
      note: newActionNote.trim() || undefined,
      status: 'PENDING',
    }
    const updated = [...targetActions, newAction]
    void handleSavePlan(undefined, undefined, updated).then(saved => {
      if (!saved) return
      setNewTicker('')
      setNewTargetPrice('')
      setNewActionNote('')
    })
  }

  // Toggle Action Status
  const handleToggleActionStatus = (id: string, status: 'PENDING' | 'EXECUTED' | 'CANCELLED') => {
    const updated = targetActions.map((a) => (a.id === id ? { ...a, status } : a))
    handleSavePlan(undefined, undefined, updated)
  }

  // Delete Action
  const handleDeleteAction = (id: string) => {
    const updated = targetActions.filter((a) => a.id !== id)
    handleSavePlan(undefined, undefined, updated)
  }

  // Generate AI Daily Brief
  const handleGenerateAiBrief = async () => {
    if (!data?.isToday) return
    setGeneratingAi(true)
    setAiError(null)
    try {
      const res = await fetch('/api/daily-plan/ai-brief', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planDate: selectedDate,
          marketOverview: data.marketOverview,
          portfolioTriggers: data.portfolioTriggers,
          totalPortfolioValue: data.totalPortfolioValue,
          totalCash: data.totalCash,
          baseCurrency: data.baseCurrency,
          forceRefresh: true,
          requestId: crypto.randomUUID(),
          portfolioKey: data.portfolioKey,
        }),
      })
      const result = await res.json()
      if (res.status === 202) {
        await revalidatePlan()
        throw new Error('กำลังสร้างรายงานจากคำขอก่อนหน้า กรุณารอสักครู่แล้วโหลดหน้าใหม่')
      }
      if (!res.ok) throw new Error(result.error || 'สร้างสรุปไม่สำเร็จ')
      if (result.status === 'refresh_failed') throw new Error('อัปเดตไม่สำเร็จ กำลังแสดงรายงานเดิม')

      await revalidatePlan()
    } catch (err: any) {
      console.error('AI generation error:', err)
      setAiError(err.message || 'เกิดข้อผิดพลาดในการประมวลผล AI')
    } finally {
      setGeneratingAi(false)
    }
  }

  // Copy AI Brief into user's notes
  const handleCopyAiToNotes = () => {
    if (!data?.aiBriefing?.text) return
    const combined = notes
      ? `${notes}\n\n---\n[สรุปโดย AI เมื่อ ${new Date(data.aiBriefing.updatedAt).toLocaleTimeString('th-TH')}]\n${data.aiBriefing.text}`
      : `[สรุปโดย AI เมื่อ ${new Date(data.aiBriefing.updatedAt).toLocaleTimeString('th-TH')}]\n${data.aiBriefing.text}`
    setNotes(combined)
    handleSavePlan(undefined, undefined, undefined, combined)
  }

  // Filtered triggers
  const displayedTriggers = useMemo(() => {
    if (!data?.portfolioTriggers) return []
    if (triggerTab === 'ALERTS_ONLY') {
      return data.portfolioTriggers.filter(
        (t) => t.actionPriority === 'HIGH' || t.actionPriority === 'MEDIUM'
      )
    }
    return data.portfolioTriggers
  }, [data?.portfolioTriggers, triggerTab])

  // Checklist completion stats
  const completedCount = checklist.filter((c) => c.done).length
  const progressPercent = checklist.length > 0 ? Math.round((completedCount / checklist.length) * 100) : 0
  const currentData = data?.planDate === selectedDate ? data : undefined
  const nextTask = checklist.find(item => !item.done && item.category !== 'routine') ?? checklist.find(item => !item.done)
  const currentSignals = currentData?.isToday ? currentData.portfolioTriggers : []
  const overweight = (currentData?.valuationIssues?.length ? [] : currentSignals)
    .filter(item => (item.positionWeight ?? item.allocationPercent) > (currentData?.positionCap ?? 100))
    .sort((a, b) => (b.positionWeight ?? b.allocationPercent) - (a.positionWeight ?? a.allocationPercent))[0]
  const watch = currentSignals.find(item => item.actionPriority === 'HIGH' && item.ticker !== overweight?.ticker && item.observedAt)


  return (
    <AppShell>
      <div className="space-y-8 pb-24">
        {/* Top Header & Date Bar */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <PageHeader
            title="แผนลงทุนประจำวัน"
            description="จัดลำดับสิ่งที่ต้องตรวจ ติดตามงาน และดูข้อมูลประกอบ"
          />

          {/* Date Selector Pill */}
          <div className="flex items-center gap-2 bg-slate-900/90 border-2 border-white/[0.1] p-2 rounded-2xl shadow-2xl backdrop-blur-xl self-start md:self-auto">
            <button
              onClick={() => setSelectedDate(shiftDate(selectedDate, -1))}
              className="p-2 text-slate-300 hover:text-white hover:bg-white/[0.08] rounded-xl transition-colors"
              title="วันก่อนหน้า"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>

            <button
              onClick={() => setSelectedDate(todayStr)}
              className={`px-4 py-2 rounded-xl text-sm font-bold transition-all ${
                selectedDate === todayStr
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/30'
                  : 'text-slate-300 hover:text-white hover:bg-white/[0.06]'
              }`}
            >
              วันนี้
            </button>

            <div className="flex items-center gap-2 px-3 py-1.5 text-base font-bold text-white">
              <Calendar className="w-5 h-5 text-blue-400" />
              <span>{formatThaiDate(selectedDate)}</span>
            </div>

            <button
              onClick={() => setSelectedDate(shiftDate(selectedDate, 1))}
              className="p-2 text-slate-300 hover:text-white hover:bg-white/[0.08] rounded-xl transition-colors"
              title="วันถัดไป"
            >
              <ChevronRight className="w-5 h-5" />
            </button>

            <button
              onClick={() => revalidatePlan()}
              disabled={isLoading}
              className="p-2 text-slate-300 hover:text-blue-400 hover:bg-blue-500/10 rounded-xl transition-colors disabled:opacity-50"
              title="รีเฟรชข้อมูล"
            >
              <RefreshCw className={`w-5 h-5 ${isLoading ? 'animate-spin text-blue-400' : ''}`} />
            </button>
          </div>
        </div>

        {!currentData && (error ? (
          <p role="alert" className="text-sm text-amber-200">โหลดแผนไม่สำเร็จ <button className="min-h-11 underline" onClick={() => void revalidatePlan()}>ลองอีกครั้ง</button></p>
        ) : <p role="status" className="text-sm text-slate-300">กำลังโหลดแผน…</p>)}

        {currentData && <>
          <section className="rounded-2xl border border-indigo-300/25 bg-slate-900 p-4 sm:p-6" aria-labelledby="daily-next-heading">
            <h2 id="daily-next-heading" className="text-xl font-semibold text-white">{currentData.isToday ? 'วันนี้ให้ดูเรื่องนี้ก่อน' : 'งานและแผนของวันที่เลือก'}</h2>
            {currentData.isToday && !!currentData.valuationIssues?.length && <p className="mt-1 text-sm text-amber-200">
              รอยืนยันมูลค่าพอร์ตก่อนตรวจเพดานสัดส่วน · <Link href="/dashboard" className="underline">ดูรายละเอียดที่หน้าพอร์ต</Link>
            </p>}
            <p className="mt-1 text-sm text-slate-300">{checklist.length - completedCount} งานค้าง · เสร็จแล้ว {completedCount} งาน · {targetActions.filter(action => action.status === 'PENDING').length} รายการในแผนที่ยังเปิดอยู่</p>
            <div className="mt-4 grid gap-3 md:grid-cols-3">
              {overweight && <article className="rounded-xl border border-amber-300/25 bg-slate-950/60 p-4">
                <p className="text-xs font-semibold text-amber-200">ตรวจความเสี่ยง</p>
                <h3 className="mt-1 font-semibold text-white">ทบทวนสัดส่วน {overweight.ticker}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-300">ถือ {(overweight.positionWeight ?? overweight.allocationPercent).toFixed(1)}% {currentData.positionCapBasis === 'totalPortfolio' ? 'ของพอร์ตรวมเงินสด เทียบเพดานจากแผนเติมเงิน' : 'ของมูลค่าสินทรัพย์ลงทุน เทียบเพดานในโปรไฟล์'} {currentData.positionCap}% ตรวจทั้งน้ำหนักและเหตุผลที่ถือก่อนปรับพอร์ต</p>
                <Link className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-indigo-200"
                  href={buildCopilotDeepLink('ช่วยตรวจสัดส่วน ' + overweight.ticker + ' (' + overweight.market + ') เทียบเพดานในโปรไฟล์ ระบุฐานคำนวณและสิ่งที่ต้องตรวจต่อ')}>ตรวจสัดส่วนใน Copilot <ArrowRight className="ml-2 size-4" /></Link>
              </article>}
              <article className="rounded-xl border border-white/10 bg-slate-950/60 p-4">
                <p className="text-xs font-semibold text-indigo-200">งานในแผน</p>
                <h3 className="mt-1 break-words font-semibold text-white">{nextTask?.text ?? 'จัดการเช็กลิสต์'}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-300">{nextTask ? 'เปิดเช็กลิสต์เพื่อบันทึกผลหลังตรวจเสร็จ' : 'เพิ่มงานเพื่อติดตามผล หรือเปิดดูรายการที่ทำเสร็จแล้ว'}</p>
                <a href="#daily-checklist" className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-indigo-200">เปิดเช็กลิสต์ <ArrowRight className="ml-2 size-4" /></a>
              </article>
              {watch && <article className="rounded-xl border border-white/10 bg-slate-950/60 p-4">
                <p className="text-xs font-semibold text-slate-300">เฝ้าดู</p>
                <h3 className="mt-1 font-semibold text-white">ติดตามกราฟ {watch.ticker}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-300">{watch.actionTag} · ทบทวนเมื่อได้ราคาปิดถัดไป แล้วตรวจว่าสัญญาณยังอยู่หรือเปลี่ยนไป</p>
                <button type="button" disabled={savingPlan || targetActions.some(action => action.ticker === watch.ticker && action.status === 'PENDING')}
                  onClick={() => handleAddAction(watch.ticker, watch.actionTag + ' · ตรวจอีกครั้งหลังราคาปิดถัดไป')}
                  className="mt-1 min-h-11 text-sm font-semibold text-indigo-200 disabled:text-slate-400">{targetActions.some(action => action.ticker === watch.ticker && action.status === 'PENDING') ? 'มีในแผนแล้ว' : 'เพิ่มเฝ้าดู'}</button>
              </article>}
            </div>
          </section>

          {saveError && <p role="alert" className="text-sm text-amber-200">{saveError} <button type="button" disabled={savingPlan} onClick={() => void revalidatePlan()} className="min-h-11 underline">โหลดแผนล่าสุด</button></p>}
        {/* SECTION 4: TODAY'S EXECUTION PLAN & INTERACTIVE CHECKLIST */}
        <div id="daily-checklist" className="scroll-mt-32 grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* Left Column: Interactive Daily Checklist */}
          <div className="lg:col-span-5 bg-slate-900/80 border-2 border-white/[0.08] rounded-3xl p-6 md:p-8 shadow-2xl backdrop-blur-2xl flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-5 flex-wrap gap-2">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                    <CalendarCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider block">
                      Daily Routine
                    </span>
                    <h3 className="text-xl font-black text-white tracking-tight">
                      เช็กลิสต์ประจำวัน
                    </h3>
                  </div>
                </div>
                <span className="text-sm font-mono font-bold text-emerald-300 bg-emerald-500/20 px-3.5 py-1.5 rounded-xl border border-emerald-500/30">
                  {completedCount}/{checklist.length} สำเร็จ ({progressPercent}%)
                </span>
              </div>

              {/* Progress Bar */}
              <div className="w-full bg-slate-800 rounded-full h-2 mb-6 overflow-hidden">
                <div
                  className="bg-emerald-500 h-2 rounded-full transition-all duration-500 shadow-md shadow-emerald-500/50"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>

              {/* Checklist Items */}
              <div className="space-y-3 mb-5">
                {checklist.map((item) => (
                  <div
                    key={item.id}
                    onClick={() => handleItemClick(item)}
                    className={`group flex items-start justify-between gap-3.5 p-4 rounded-2xl border-2 transition-all cursor-pointer ${
                      item.done
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-slate-400'
                        : 'bg-slate-950/60 hover:bg-slate-950/90 border-white/[0.08] text-slate-100 hover:border-emerald-500/40 shadow-sm hover:shadow-md'
                    }`}
                  >
                    <div className="flex items-start gap-3.5 flex-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleItemClick(item)
                        }}
                        className="mt-0.5 text-emerald-400 hover:text-emerald-300 shrink-0"
                        title={item.done ? "คลิกเพื่อยกเลิกการติ๊ก" : "คลิกเพื่อเปิดอ่านคำแนะนำและติ๊กบันทึก"}
                      >
                        {item.done ? (
                          <CheckCircle2 className="w-5 h-5 fill-emerald-500/30 text-emerald-400" />
                        ) : (
                          <Circle className="w-5 h-5 text-slate-400 group-hover:text-emerald-400 transition-colors" />
                        )}
                      </button>
                      <div className="flex-1">
                        <span className={`text-sm md:text-base leading-relaxed font-medium block ${item.done ? 'line-through text-slate-500' : 'text-slate-100'}`}>
                          {item.text}
                        </span>
                        {!item.done && (
                          <span className="text-[11px] text-slate-400 mt-1 flex items-center gap-1 group-hover:text-emerald-400 transition-colors">
                            คลิกเพื่อเปิดอ่านคำแนะนำและบันทึกอัตโนมัติ ↗
                          </span>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        handleDeleteChecklist(item.id)
                      }}
                      className="text-slate-500 hover:text-rose-400 p-1.5 transition-colors"
                      title="ลบข้อนี้"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Add Custom Task Form */}
              <form onSubmit={handleAddChecklist} className="flex gap-2.5 mt-4">
                <input
                  type="text"
                  placeholder="+ เพิ่มสิ่งที่ต้องทำวันนี้..."
                  value={newChecklistText}
                  onChange={(e) => setNewChecklistText(e.target.value)}
                  className="flex-1 bg-slate-950/80 border-2 border-white/[0.1] focus:border-emerald-500/60 rounded-2xl px-4 py-3 text-sm text-white placeholder-slate-400 outline-none transition-all shadow-inner"
                />
                <button
                  type="submit"
                  disabled={!newChecklistText.trim()}
                  className="px-5 py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-sm font-bold transition-all shadow-lg shadow-emerald-600/30"
                >
                  เพิ่ม
                </button>
              </form>
            </div>

            <div className="text-xs font-medium text-slate-400 mt-6 pt-4 border-t border-white/[0.08] flex items-center justify-between">
              <span>* การติ๊กเลือกจะบันทึกอัตโนมัติลงฐานข้อมูลทันที</span>
              {saveSuccess && (
                <span className="text-emerald-400 font-bold flex items-center gap-1.5">
                  <Check className="w-4 h-4" /> บันทึกแล้ว
                </span>
              )}
            </div>
          </div>

          {/* Right Column: Strategy Notes & Target Orders Plan */}
          <div className="lg:col-span-7 bg-slate-900/80 border-2 border-white/[0.08] rounded-3xl p-6 md:p-8 shadow-2xl backdrop-blur-2xl flex flex-col justify-between">
            <div className="space-y-6">
              {/* Header & Market Bias selector */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-blue-500/20 border border-blue-500/40 flex items-center justify-center text-blue-400">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-blue-400 uppercase tracking-wider block">
                      Execution Strategy
                    </span>
                    <h3 className="text-xl font-black text-white tracking-tight">
                      บันทึกกลยุทธ์ & แผนตั้งรับ
                    </h3>
                  </div>
                </div>

                {/* Bias Selector */}
                <div className="flex items-center gap-1.5 bg-slate-950/80 p-1.5 rounded-2xl border border-white/[0.08] text-xs">
                  {(['BULLISH', 'NEUTRAL', 'BEARISH', 'VOLATILE'] as const).map((b) => {
                    const isSelected = marketBias === b
                    const label =
                      b === 'BULLISH'
                        ? '🟢 Bullish'
                        : b === 'NEUTRAL'
                        ? '⚪ Neutral'
                        : b === 'BEARISH'
                        ? '🔴 Bearish'
                        : '⚡ Volatile'
                    return (
                      <button
                        key={b}
                        onClick={() => {
                          handleSavePlan(b)
                        }}
                        className={`px-3 py-1.5 rounded-xl font-bold transition-all ${
                          isSelected
                            ? 'bg-blue-600 text-white shadow-md shadow-blue-600/30'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Planned Target Orders Table */}
              <div className="bg-slate-950/60 border border-white/[0.08] rounded-2xl p-4 md:p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-slate-200">
                    🎯 สินทรัพย์เป้าหมายของวันนี้ (Target Orders)
                  </span>
                  <span className="text-xs font-bold text-slate-400 font-mono">
                    {targetActions.length} รายการ
                  </span>
                </div>

                {targetActions.length === 0 ? (
                  <div className="p-5 bg-slate-900/60 border-2 border-dashed border-white/[0.06] rounded-xl text-center text-sm text-slate-400">
                    ยังไม่มีรายการสั่งซื้อขายที่วางแผนไว้สำหรับวันนี้ (กด &quot;เพิ่มเฝ้าดู&quot; จากตารางด้านบน หรือเพิ่มด้านล่าง)
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-52 overflow-y-auto pr-1">
                    {targetActions.map((action) => (
                      <div
                        key={action.id}
                        className="bg-slate-900/90 border border-white/[0.08] p-3.5 rounded-xl flex items-center justify-between gap-3 text-sm"
                      >
                        <div className="flex items-center gap-3">
                          <span
                            className={`px-2.5 py-1 rounded-lg font-black text-xs ${
                              action.action === 'BUY'
                                ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                                : action.action === 'SELL'
                                ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                                : 'bg-slate-800 text-slate-200'
                            }`}
                          >
                            {action.action}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedStock({
                                symbol: action.ticker,
                                market: 'US',
                              })
                            }
                            className="font-black text-white font-mono text-base hover:text-blue-400 hover:underline transition-colors"
                            title="ดูข้อมูลทางเทคนิคและกราฟ"
                          >
                            {action.ticker}
                          </button>
                          {action.targetPrice && (
                            <span className="text-slate-200 font-mono font-bold text-sm">
                              @ ${action.targetPrice.toFixed(2)}
                            </span>
                          )}
                          {action.note && (
                            <span className="text-slate-300 text-xs hidden sm:inline break-words">
                              ({action.note})
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          {(action.action === 'BUY' || action.action === 'SELL') && <button
                            type="button"
                            onClick={() => handleOpenQuickAddForAction(action)}
                            className="px-2.5 py-1.5 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/30 text-xs font-bold transition-all flex items-center gap-1"
                            title="เปิดบันทึกธุรกรรมสำหรับเป้าหมายนี้"
                          >
                            <Zap className="w-3.5 h-3.5 text-blue-400" />
                            <span className="hidden sm:inline">บันทึกธุรกรรม</span>
                          </button>}

                          <select
                            value={action.status}
                            onChange={(e) =>
                              handleToggleActionStatus(
                                action.id,
                                e.target.value as 'PENDING' | 'EXECUTED' | 'CANCELLED'
                              )
                            }
                            className={`text-xs font-bold px-3 py-1.5 rounded-xl border bg-slate-900 outline-none ${
                              action.status === 'EXECUTED'
                                ? 'text-emerald-400 border-emerald-500/40 bg-emerald-950/20'
                                : action.status === 'CANCELLED'
                                ? 'text-rose-400 border-rose-500/40 bg-rose-950/20'
                                : 'text-amber-400 border-amber-500/40 bg-amber-950/20'
                            }`}
                          >
                            <option value="PENDING">รอดำเนินการ</option>
                            <option value="EXECUTED">ทำตามแผนแล้ว</option>
                            <option value="CANCELLED">ยกเลิก</option>
                          </select>

                          <button
                            type="button"
                            onClick={() => handleDeleteAction(action.id)}
                            className="text-slate-500 hover:text-rose-400 p-1.5"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Inline add action form */}
                <form onSubmit={handleAddCustomAction} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 pt-2">
                  <input
                    type="text"
                    placeholder="Ticker (เช่น NVDA)"
                    value={newTicker}
                    onChange={(e) => setNewTicker(e.target.value)}
                    className="bg-slate-950/90 border border-white/[0.1] rounded-xl px-3.5 py-2 text-sm text-white placeholder-slate-400 uppercase outline-none font-bold"
                  />
                  <select
                    value={newActionType}
                    onChange={(e) => setNewActionType(e.target.value as any)}
                    className="bg-slate-950/90 border border-white/[0.1] rounded-xl px-3 py-2 text-sm text-white outline-none font-semibold"
                  >
                    <option value="BUY">BUY (ซื้อ)</option>
                    <option value="SELL">SELL (ขาย)</option>
                    <option value="HOLD">HOLD (ถือ)</option>
                    <option value="WATCH">WATCH (เฝ้าดู)</option>
                  </select>
                  <input
                    type="number"
                    step="any"
                    placeholder="ราคาเป้าหมาย ($)"
                    value={newTargetPrice}
                    onChange={(e) => setNewTargetPrice(e.target.value)}
                    className="bg-slate-950/90 border border-white/[0.1] rounded-xl px-3.5 py-2 text-sm text-white placeholder-slate-400 outline-none font-mono"
                  />
                  <button
                    type="submit"
                    disabled={!newTicker.trim()}
                    className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-sm font-bold transition-all flex items-center justify-center gap-1.5 shadow-md shadow-blue-600/30"
                  >
                    <Plus className="w-4 h-4" />
                    <span>เพิ่มออร์เดอร์</span>
                  </button>
                </form>
              </div>

              {/* Free-form Strategy Notes */}
              <div>
                <label className="text-sm font-bold text-slate-200 block mb-2">
                  📝 บันทึกกลยุทธ์ & Trading Journal ส่วนตัว
                </label>
                <textarea
                  rows={5}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="เขียนแผนการตัดสินใจวันนี้ เช่น 'วันนี้ตั้งรับ NVDA ที่ $118 แบ่งซื้อ 1 ไม้ ไม่ไล่ราคาถ้ารีบาวด์แรง...'"
                  className="w-full bg-slate-950/80 border-2 border-white/[0.1] focus:border-blue-500/60 rounded-2xl p-4 text-sm md:text-base text-slate-100 placeholder-slate-400 outline-none transition-all resize-none leading-relaxed shadow-inner"
                />
              </div>
            </div>

            {/* Save Button Bar */}
            <div className="flex items-center justify-between mt-6 pt-4 border-t border-white/[0.08]">
              <span className="text-xs text-slate-400 font-medium">
                {data?.plan?.updatedAt ? `บันทึกล่าสุด: ${new Date(data.plan.updatedAt).toLocaleTimeString('th-TH')}` : ''}
              </span>

              <button
                onClick={() => handleSavePlan()}
                disabled={savingPlan}
                className="px-6 py-3 rounded-2xl text-sm font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-xl shadow-emerald-600/30 transition-all flex items-center gap-2 disabled:opacity-50"
              >
                {savingPlan ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>กำลังบันทึก...</span>
                  </>
                ) : saveSuccess ? (
                  <>
                    <Check className="w-4 h-4" />
                    <span>บันทึกสำเร็จ!</span>
                  </>
                ) : (
                  <>
                    <Save className="w-4 h-4" />
                    <span>บันทึกแผนงานวันนี้</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
          {currentData.isToday && <AdvisorPlanPanel />}
          <details className="rounded-2xl border border-white/10 bg-slate-900/80">
            <summary className="cursor-pointer px-4 py-4 font-semibold text-white">
              บทวิเคราะห์และเหตุผลจาก AI
              {(data?.aiBriefing?.freshness === 'stale' || data?.aiBriefing?.freshness === 'unverified') &&
                <span className="ml-2 text-sm text-amber-200">ควรอัปเดตสรุป</span>}
            </summary>
            <div className="px-2 pb-3 sm:px-4">
        {/* SECTION 2: AI MARKET STRATEGIST BENTO VIEWER */}
        <AiBriefViewer
          text={data?.aiBriefing?.text || ''}
          modelUsed={data?.aiBriefing?.modelUsed}
          updatedAt={data?.aiBriefing?.updatedAt}
          asOf={data?.aiBriefing?.asOf}
          freshness={data?.aiBriefing?.freshness}
          isHistorical={selectedDate !== todayStr}
          isGenerating={generatingAi}
          error={aiError}
          onRegenerate={data?.isToday ? handleGenerateAiBrief : undefined}
          onCopyNotes={handleCopyAiToNotes}
          onAddToChecklist={handleAddToChecklistFromAi}
        />
            </div>
          </details>
          {currentData.isToday && <>
            <details className="rounded-2xl border border-white/10 bg-slate-900/80">
              <summary className="cursor-pointer px-4 py-4 font-semibold text-white">สัญญาณหุ้นในพอร์ต · {currentData.portfolioTriggers.length} รายการ</summary>
        {/* SECTION 3: PORTFOLIO ACTIONABLE TRIGGERS & S/R WATCH */}
        <div className="border-t border-white/10 px-3 py-4 sm:p-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
            <div>
              <div className="flex items-center gap-2.5">
                <Target className="w-6 h-6 text-teal-400" />
                <h3 className="text-xl font-black text-white tracking-tight">
                  สัญญาณหุ้นในพอร์ต
                </h3>
              </div>
              <p className="text-sm text-slate-300 mt-1">
                ใช้กราฟกำหนดสิ่งที่จะติดตามควบคู่กับสัดส่วนและเหตุผลที่ถือ
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex flex-wrap items-center bg-slate-950/80 p-1.5 rounded-2xl border border-white/[0.08] text-sm">
                <button
                  onClick={() => setTriggerTab('ALERTS_ONLY')}
                  className={`px-4 py-2 rounded-xl font-bold transition-all ${
                    triggerTab === 'ALERTS_ONLY'
                      ? 'bg-teal-500/25 text-teal-300 border border-teal-500/40 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  เฉพาะมีสัญญาณเตือน ({data?.portfolioTriggers?.filter((t) => t.actionPriority !== 'NORMAL').length || 0})
                </button>
                <button
                  onClick={() => setTriggerTab('ALL')}
                  className={`px-4 py-2 rounded-xl font-bold transition-all ${
                    triggerTab === 'ALL'
                      ? 'bg-teal-500/25 text-teal-300 border border-teal-500/40 shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  ทั้งหมดในพอร์ต ({data?.portfolioTriggers?.length || 0})
                </button>
              </div>

              <button
                onClick={() => {
                  setQuickAddInitialData(undefined)
                  setQuickAddOpen(true)
                }}
                className="px-4 py-2.5 rounded-2xl text-sm font-bold bg-blue-600 hover:bg-blue-500 text-white transition-all flex items-center gap-2 shadow-lg shadow-blue-600/30"
              >
                <Plus className="w-4 h-4" />
                <span>บันทึกธุรกรรม</span>
              </button>
            </div>
          </div>

          {/* Triggers Table & Mobile Cards */}
          {displayedTriggers.length === 0 ? (
            <div className="py-14 text-center text-sm text-slate-300 border-2 border-dashed border-white/[0.08] rounded-2xl space-y-2">
              <ShieldCheck className="w-12 h-12 text-emerald-400/80 mx-auto" />
              <p className="text-base font-bold text-white">
                {triggerTab === 'ALERTS_ONLY'
                  ? 'ไม่พบสินทรัพย์ที่มีสัญญาณเตือนรุนแรงในวันนี้'
                  : 'ยังไม่มีสินทรัพย์ในพอร์ต'}
              </p>
              <p className="text-slate-400 text-sm max-w-md mx-auto">
                {triggerTab === 'ALERTS_ONLY'
                  ? 'สินทรัพย์ส่วนใหญ่เคลื่อนไหวในกรอบปกติ ไม่มีตัวใดหลุดแนวรับรุนแรงหรือเข้าเขต Oversold'
                  : 'เพิ่มธุรกรรมการซื้อเพื่อเริ่มระบบสแกนรายวัน'}
              </p>
            </div>
          ) : (
            <>
              {/* Desktop View: Wide Table with Scroll */}
              <div className="hidden lg:block overflow-x-auto pb-3 -mx-2 px-2 scrollbar-thin">
                <table className="w-full min-w-[1200px] text-left text-sm border-collapse">
                  <thead>
                    <tr className="border-b-2 border-white/[0.08] text-slate-300 text-xs tracking-wider uppercase font-bold">
                      <th className="pb-3.5 pr-4 min-w-[200px] whitespace-nowrap">สินทรัพย์</th>
                      <th className="pb-3.5 px-4 text-right min-w-[140px] whitespace-nowrap">ราคาปัจจุบัน</th>
                      <th className="pb-3.5 px-4 text-center min-w-[110px] whitespace-nowrap">RSI(14)</th>
                      <th className="pb-3.5 px-4 text-right min-w-[110px] whitespace-nowrap">แนวรับ S1</th>
                      <th className="pb-3.5 px-4 text-right min-w-[140px] whitespace-nowrap">ระยะห่างถึงแนวรับ</th>
                      <th className="pb-3.5 px-4 min-w-[360px] whitespace-nowrap">สัญญาณทางเทคนิค & เหตุผล</th>
                      <th className="pb-3.5 pl-4 text-right min-w-[140px] whitespace-nowrap">การกระทำ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {displayedTriggers.map((item) => {
                      const rsi = item.rsi14
                      const isOversold = rsi !== null && rsi <= 35
                      const isOverbought = rsi !== null && rsi >= 68
                      const isNearS1 = item.distanceToS1Percent !== null && item.distanceToS1Percent <= 2.5

                      return (
                        <tr
                          key={item.ticker}
                          className="hover:bg-white/[0.03] transition-colors group"
                        >
                          {/* Ticker & Name with Click Target */}
                          <td className="py-4 pr-4">
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedStock({
                                  symbol: item.ticker,
                                  name: item.assetName,
                                  market: (item.market as 'US' | 'TH') || 'US',
                                })
                              }
                              className="flex items-center gap-3 text-left group/ticker"
                            >
                              <StockLogo
                                ticker={item.ticker}
                                name={item.assetName}
                                className="w-10 h-10 rounded-2xl shrink-0 group-hover/ticker:scale-105 transition-transform"
                              />
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="text-base font-black text-white tracking-wide group-hover/ticker:text-blue-400 group-hover/ticker:underline transition-colors">
                                    {item.ticker}
                                  </span>
                                  <span className="text-xs px-2 py-0.5 rounded-md bg-white/[0.08] text-slate-300 font-semibold">
                                    {item.market === 'US' ? '🇺🇸' : item.market === 'TH' ? '🇹🇭' : '🪙'} {item.market}
                                  </span>
                                </div>
                                {item.assetName && item.assetName.trim().toUpperCase() !== item.ticker.trim().toUpperCase() && (
                                  <span className="text-xs font-semibold text-slate-400 block break-words mt-0.5 max-w-[180px]">
                                    {item.assetName}
                                  </span>
                                )}
                              </div>
                            </button>
                          </td>

                          {/* Current Price */}
                          <td className="py-4 px-4 text-right font-mono">
                            <span className="text-base font-black text-white">
                              {item.currency === 'USD' ? '$' : item.currency === 'THB' ? '฿' : ''}
                              {item.currentPrice.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </span>
                            <span
                              className={`block text-xs font-bold ${
                                item.unrealizedPnLPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {item.unrealizedPnLPercent >= 0 ? '+' : ''}
                              {item.unrealizedPnLPercent.toFixed(1)}% ในพอร์ต
                            </span>
                          </td>

                          {/* RSI 14 Gauge */}
                          <td className="py-4 px-4 text-center">
                            {rsi !== null ? (
                              <div className="inline-flex flex-col items-center">
                                <span
                                  className={`font-mono font-black text-sm px-3 py-1 rounded-xl border ${
                                    isOversold
                                      ? 'bg-emerald-500/25 text-emerald-300 border-emerald-500/40 shadow-xs'
                                      : isOverbought
                                      ? 'bg-amber-500/25 text-amber-300 border-amber-500/40'
                                      : 'bg-slate-800/90 text-slate-200 border-white/[0.08]'
                                  }`}
                                >
                                  {rsi.toFixed(1)}
                                </span>
                                <span className="text-[11px] font-semibold text-slate-400 mt-1">
                                  {isOversold ? 'Oversold 🔥' : isOverbought ? 'Overbought ⚠️' : 'โซนปกติ'}
                                </span>
                              </div>
                            ) : (
                              <span className="text-slate-500">-</span>
                            )}
                          </td>

                          {/* Support S1 */}
                          <td className="py-4 px-4 text-right font-mono">
                            {item.supportS1 ? (
                              <span className="text-base font-black text-slate-100">
                                ${item.supportS1.toFixed(2)}
                              </span>
                            ) : (
                              <span className="text-slate-500">N/A</span>
                            )}
                          </td>

                          {/* Distance to S1 */}
                          <td className="py-4 px-4 text-right font-mono">
                            {item.distanceToS1Percent !== null ? (
                              <span
                                className={`text-sm font-black ${
                                  isNearS1
                                    ? 'text-teal-300 bg-teal-500/20 px-2 py-0.5 rounded-lg border border-teal-500/30'
                                    : item.distanceToS1Percent <= 5
                                    ? 'text-cyan-300'
                                    : 'text-slate-300'
                                }`}
                              >
                                {item.distanceToS1Percent > 0 ? '+' : ''}
                                {item.distanceToS1Percent.toFixed(1)}%
                              </span>
                            ) : (
                              <span className="text-slate-500">-</span>
                            )}
                          </td>

                          {/* Technical Signal Tag & Reason */}
                          <td className="py-4 px-4">
                            <div className="space-y-1.5 max-w-[400px]">
                              <span
                                className={`inline-block px-3 py-1 rounded-xl text-xs font-bold border ${item.actionTagColor}`}
                              >
                                {item.actionTag}
                              </span>
                              <p className="text-xs sm:text-sm font-medium text-slate-200 leading-relaxed break-words whitespace-normal">
                                {item.technicalReason}
                              </p>
                            </div>
                          </td>

                          {/* Actions */}
                          <td className="py-4 pl-4 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-2">
                              <button
                                onClick={() => handleAddAction(item.ticker, item.actionTag)}
                                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-teal-500/15 hover:bg-teal-500/25 text-teal-300 border border-teal-500/30 transition-all flex items-center gap-1.5 shadow-xs whitespace-nowrap"
                                title="เพิ่มสินทรัพย์นี้ลงในแผนปฏิบัติการวันนี้"
                              >
                                <Plus className="w-3.5 h-3.5" />
                                <span>เพิ่มเฝ้าดู</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Card View (Responsive, No Overflow Scrolling Required) */}
              <div className="lg:hidden space-y-4">
                {displayedTriggers.map((item) => {
                  const rsi = item.rsi14
                  const isOversold = rsi !== null && rsi <= 35
                  const isOverbought = rsi !== null && rsi >= 68
                  const isNearS1 = item.distanceToS1Percent !== null && item.distanceToS1Percent <= 2.5

                  return (
                    <div
                      key={item.ticker}
                      className="p-5 rounded-2xl bg-slate-950/70 border border-white/[0.08] hover:border-white/[0.16] transition-all space-y-4 shadow-lg"
                    >
                      {/* Top Row: Logo, Ticker, Market & Tag */}
                      <div className="flex items-start justify-between gap-3">
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedStock({
                              symbol: item.ticker,
                              name: item.assetName,
                              market: (item.market as 'US' | 'TH') || 'US',
                            })
                          }
                          className="flex items-center gap-3 text-left group"
                        >
                          <StockLogo
                            ticker={item.ticker}
                            name={item.assetName}
                            className="w-11 h-11 rounded-2xl shrink-0"
                          />
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-base font-black text-white group-hover:text-blue-400 transition-colors">
                                {item.ticker}
                              </span>
                              <span className="text-[11px] px-2 py-0.5 rounded-md bg-white/[0.08] text-slate-300 font-semibold">
                                {item.market === 'US' ? '🇺🇸' : item.market === 'TH' ? '🇹🇭' : '🪙'} {item.market}
                              </span>
                            </div>
                            {item.assetName && item.assetName.trim().toUpperCase() !== item.ticker.trim().toUpperCase() && (
                              <span className="text-xs text-slate-400 font-medium block truncate max-w-[200px] mt-0.5">
                                {item.assetName}
                              </span>
                            )}
                          </div>
                        </button>

                        <span
                          className={`px-2.5 py-1 rounded-xl text-xs font-bold border shrink-0 ${item.actionTagColor}`}
                        >
                          {item.actionTag}
                        </span>
                      </div>

                      {/* Technical Metric Badges */}
                      <div className="grid grid-cols-3 gap-2.5 p-3 rounded-xl bg-slate-900/80 border border-white/[0.05] text-xs">
                        <div>
                          <span className="text-[10px] text-slate-400 uppercase font-bold block">
                            ราคาปัจจุบัน
                          </span>
                          <span className="text-sm font-black text-white font-mono block mt-0.5">
                            {item.currency === 'USD' ? '$' : item.currency === 'THB' ? '฿' : ''}
                            {item.currentPrice.toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </span>
                          <span
                            className={`text-[10px] font-bold ${
                              item.unrealizedPnLPercent >= 0 ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {item.unrealizedPnLPercent >= 0 ? '+' : ''}
                            {item.unrealizedPnLPercent.toFixed(1)}%
                          </span>
                        </div>

                        <div className="text-center border-x border-white/[0.06] px-1">
                          <span className="text-[10px] text-slate-400 uppercase font-bold block">
                            RSI (14)
                          </span>
                          {rsi !== null ? (
                            <span
                              className={`inline-block font-mono font-black text-xs px-2 py-0.5 rounded-lg border mt-1 ${
                                isOversold
                                  ? 'bg-emerald-500/25 text-emerald-300 border-emerald-500/40'
                                  : isOverbought
                                  ? 'bg-amber-500/25 text-amber-300 border-amber-500/40'
                                  : 'bg-slate-800 text-slate-200 border-white/[0.08]'
                              }`}
                            >
                              {rsi.toFixed(1)}
                            </span>
                          ) : (
                            <span className="text-slate-500 text-xs mt-1 block">-</span>
                          )}
                        </div>

                        <div className="text-right">
                          <span className="text-[10px] text-slate-400 uppercase font-bold block">
                            แนวรับ S1
                          </span>
                          <span className="text-sm font-black text-slate-100 font-mono block mt-0.5">
                            {item.supportS1 ? `$${item.supportS1.toFixed(2)}` : 'N/A'}
                          </span>
                          {item.distanceToS1Percent !== null && (
                            <span
                              className={`text-[10px] font-bold ${
                                isNearS1 ? 'text-teal-300' : 'text-slate-400'
                              }`}
                            >
                              {item.distanceToS1Percent > 0 ? '+' : ''}
                              {item.distanceToS1Percent.toFixed(1)}%
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Technical Analysis Reason */}
                      <p className="text-xs text-slate-300 leading-relaxed bg-white/[0.02] p-2.5 rounded-xl border border-white/[0.04]">
                        {item.technicalReason}
                      </p>

                      {/* Action Buttons */}
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            handleAddAction(item.ticker, item.actionTag)
                          }
                          className="flex-1 py-2 px-3 rounded-xl text-xs font-bold bg-teal-500/15 hover:bg-teal-500/25 text-teal-300 border border-teal-500/30 transition-all flex items-center justify-center gap-1.5 shadow-xs"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>เพิ่มเข้ารายการเฝ้าดู</span>
                        </button>


                        <button
                          type="button"
                          onClick={() =>
                            setSelectedStock({
                              symbol: item.ticker,
                              name: item.assetName,
                              market: (item.market as 'US' | 'TH') || 'US',
                            })
                          }
                          className="p-2 rounded-xl text-slate-300 hover:text-white bg-slate-900 border border-white/[0.08] transition-colors"
                          title="ดูกราฟและอินไซต์เชิงลึก"
                        >
                          <Activity className="w-4 h-4 text-slate-400" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
            </details>
            <details className="rounded-2xl border border-white/10 bg-slate-900/80">
              <summary className="cursor-pointer px-4 py-4 font-semibold text-white">ภาวะตลาดและตัวเลขประกอบ</summary>
              <div className="px-3 pb-4 sm:px-4">
        {/* SECTION 1: MARKET REGIME & SENTIMENT COMPASS */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Regime Gauge Speedometer Card */}
          <div className="lg:col-span-5 flex flex-col">
            <MarketRegimeGauge
              regime={data?.marketOverview?.regime}
              benchmarks={data?.marketOverview?.benchmarks}
              totalCash={data?.totalCash ?? 0}
              totalPortfolioValue={data?.totalPortfolioValue ?? 0}
              usdThbRate={data?.marketOverview?.usdThbRate}
            />
          </div>

          {/* Benchmark Ticker Tiles & Market Radar (Balanced Layout) */}
          <div className="lg:col-span-7 flex flex-col justify-between gap-3.5">
            {/* Top: 6 Balanced Benchmark Cards (3 cols on sm+, 2 cols on mobile) */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {(data?.marketOverview?.benchmarks || []).map((bm) => (
                <BenchmarkCard
                  key={bm.symbol}
                  benchmark={bm}
                  onClick={() => {
                    const cleanSymbol = bm.symbol.replace('^', '').replace('=X', '')
                    setSelectedStock({
                      symbol: cleanSymbol,
                      name: bm.name,
                      market: bm.currency === 'THB' ? 'TH' : 'US',
                    })
                  }}
                />
              ))}
            </div>

            {/* Bottom: Global Market Trading Sessions & Macro Pulse Radar */}
            <MarketRadarPanel
              macro={data?.marketOverview?.macro}
              usdThbRate={data?.marketOverview?.usdThbRate}
            />
          </div>
        </div>
              </div>
            </details>
          </>}
        </>}

        {/* Quick Add Modal */}
        {quickAddOpen && (
          <QuickAddModal
            onClose={() => {
              setQuickAddOpen(false)
              setQuickAddInitialData(undefined)
            }}
            initialData={quickAddInitialData}
            onSuccess={() => {
              setQuickAddOpen(false)
              setQuickAddInitialData(undefined)
              revalidatePlan()
            }}
          />
        )}

        {/* Stock Detail & Technical Insights Modal */}
        <StockDetailModal
          isOpen={Boolean(selectedStock)}
          onClose={() => setSelectedStock(null)}
          symbol={selectedStock?.symbol ?? null}
          initialName={selectedStock?.name}
          market={selectedStock?.market}
        />

        {/* Checklist Detail Modal */}
        <ChecklistDetailModal
          isOpen={Boolean(activeChecklistModalItem)}
          item={activeChecklistModalItem}
          onClose={() => setActiveChecklistModalItem(null)}
          onConfirmComplete={(id, newDoneState) => {
            handleToggleChecklist(id, newDoneState ?? true)
          }}
          marketOverview={data?.marketOverview}
          portfolioTriggers={data?.portfolioTriggers}
          totalCash={data?.totalCash}
          totalPortfolioValue={data?.totalPortfolioValue}
          baseCurrency={data?.baseCurrency}
        />
      </div>
    </AppShell>
  )
}
