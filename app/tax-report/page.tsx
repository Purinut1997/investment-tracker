'use client'

import React, { useState } from 'react'
import Link from 'next/link'
import useSWR, { useSWRConfig } from 'swr'
import { FOREIGN_INCOME_TAX_RULE, FOREIGN_INCOME_TAX_SOURCE, foreignIncomeAssessment } from '@/lib/analytics/foreign-income-tax'
import { buildCopilotDeepLink } from '@/lib/ai/quick-questions'
import { AppShell } from '@/components/AppShell'
import { PageHeader } from '@/components/PageHeader'
import {
  Sparkles,
  AlertTriangle,
  Calendar,
  Loader2,
  FileSpreadsheet,
  Coins,
  Building2,
  Receipt,
  CheckCircle2,
  DollarSign,
  Clock,
  RefreshCw,
  ExternalLink,
} from 'lucide-react'
import { exportTaxReportToExcel } from '@/lib/export/tax-excel-export'
import { TaxExportModal } from '@/components/export/TaxExportModal'
import { formatTaxFxReference, type IncompleteTaxSale } from '@/lib/analytics/tax-fifo'

// Helper: format a number with the correct currency symbol
function fmt(value: number, currency: 'USD' | 'THB', opts?: { prefix?: boolean }) {
  const sym = currency === 'USD' ? '$' : '฿'
  const formatted = Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${sym}${formatted}`
}

function fmtWithSign(value: number, currency: 'USD' | 'THB') {
  const sym = currency === 'USD' ? '$' : '฿'
  const sign = value >= 0 ? '+' : '-'
  const formatted = Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
  return `${sign}${sym}${formatted}`
}

function cleanMarkdownLabel(value: string) {
  return value
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^\*\*(.*?)\*\*$/, '$1')
    .trim()
}

function renderTaxInline(value: string) {
  return value.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={index} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      )
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={index} className="rounded bg-indigo-500/10 px-1.5 py-0.5 font-mono text-[0.9em] text-indigo-200">
          {part.slice(1, -1)}
        </code>
      )
    }
    return part
  })
}

function TaxAdvisorReport({ content }: { content: string }) {
  const blocks: React.ReactNode[] = []
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  let pendingList: Array<{ text: string; ordered: boolean }> = []

  const flushList = () => {
    if (pendingList.length === 0) return
    const ordered = pendingList[0].ordered
    const List = ordered ? 'ol' : 'ul'
    blocks.push(
      <List
        key={`list-${blocks.length}`}
        className={`${ordered ? 'list-decimal' : 'list-disc'} ml-5 space-y-2.5 pl-1 text-sm sm:text-[15px] leading-7 text-slate-300 marker:text-indigo-400`}
      >
        {pendingList.map((item, index) => (
          <li key={index} className="pl-1">
            {renderTaxInline(item.text)}
          </li>
        ))}
      </List>
    )
    pendingList = []
  }

  lines.forEach((rawLine, index) => {
    const line = rawLine.trim()
    if (!line) {
      flushList()
      return
    }

    if (/^-{3,}$/.test(line)) {
      flushList()
      blocks.push(<div key={`divider-${index}`} className="my-1 border-t border-white/[0.07]" />)
      return
    }

    const heading = line.match(/^(#{2,6})\s+(.+)$/)
    if (heading) {
      flushList()
      blocks.push(
        <section key={`heading-${index}`} className="mt-2 rounded-xl border border-indigo-400/15 bg-indigo-500/[0.07] px-4 py-3 sm:px-5">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-indigo-300">ประเด็นวิเคราะห์</p>
          <h4 className="mt-1 text-base font-bold leading-6 text-white sm:text-lg">{renderTaxInline(cleanMarkdownLabel(heading[2]))}</h4>
        </section>
      )
      return
    }

    const bullet = line.match(/^[-*]\s+(.+)$/)
    const ordered = line.match(/^\d+[.)]\s+(.+)$/)
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered)
      if (pendingList.length > 0 && pendingList[0].ordered !== isOrdered) flushList()
      pendingList.push({ text: bullet?.[1] ?? ordered?.[1] ?? line, ordered: isOrdered })
      return
    }

    if (/^\*\*.+\*\*$/.test(line)) {
      flushList()
      blocks.push(
        <h5 key={`subheading-${index}`} className="pt-2 text-[15px] font-bold leading-6 text-indigo-100 sm:text-base">
          {renderTaxInline(cleanMarkdownLabel(line))}
        </h5>
      )
      return
    }

    flushList()
    blocks.push(
      <p key={`paragraph-${index}`} className="text-sm leading-7 text-slate-300 sm:text-[15px]">
        {renderTaxInline(line)}
      </p>
    )
  })
  flushList()

  return <div className="space-y-3.5">{blocks}</div>
}

export default function TaxReportPage() {
  const currentYear = new Date().getFullYear()
  const [selectedYear, setSelectedYear] = useState<number>(currentYear)
  // showTHB = true -> show THB equivalent everywhere, false -> show native currency (USD for US stocks)
  const [showTHB, setShowTHB] = useState(false)
  // repatriated = true -> user brought money back to Thailand (affects tax liability for foreign gains)
  const [repatriated, setRepatriated] = useState(false)

  const { data: report, isLoading, error } = useSWR(`/api/tax-report/generate?year=${selectedYear}`)

  const [aiLoading, setAiLoading] = useState(false)
  const [aiErrorKey, setAiErrorKey] = useState<string | null>(null)
  const { mutate } = useSWRConfig()
  const taxAssessment = foreignIncomeAssessment(repatriated)

  // Load persistent latest AI tax explanation for this year from database
  const incompleteSales: IncompleteTaxSale[] = report?.incompleteSales ?? []
  const explanationKey = `/api/tax-report/explain?year=${selectedYear}&repatriated=${repatriated}&incompleteSales=${incompleteSales.length}`
  const { data: cachedTaxAi } = useSWR(
    explanationKey,
    { revalidateOnFocus: false }
  )

  const currentExplanation = cachedTaxAi?.explanation
  const currentModel = cachedTaxAi?.modelUsed
  const currentUpdatedAt = cachedTaxAi?.updatedAt

  const usdThbRate: number = report?.usdThbRate ?? 0

  const [exportModalOpen, setExportModalOpen] = useState(false)

  async function handleExplainAI() {
    if (!report) return
    const requestKey = explanationKey
    setAiLoading(true)
    setAiErrorKey(null)
    try {
      const res = await fetch('/api/tax-report/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          year: selectedYear,
          usdThbRate,
          fxSource: report.fxReference?.source,
          incompleteSales: incompleteSales.length,
          netOnlyDividends: report.dividends.netOnlyCount ?? 0,
          repatriated,
          dividends: {
            totalDividendGrossUSD: report.dividends.totalDividendGrossUSD,
            totalTaxWithheldUSD: report.dividends.totalTaxWithheldUSD,
            totalDividendNetUSD: report.dividends.totalDividendNetUSD,
            totalDividendGrossTHB: report.dividends.totalDividendGrossTHB,
            totalTaxWithheldTHB: report.dividends.totalTaxWithheldTHB,
            totalDividendNetTHB: report.dividends.totalDividendNetTHB,
          },
          thaiSetCapitalGains: report.thaiSetCapitalGains,
          foreignAndCryptoGains: {
            totalRealizedGainUSD: report.foreignAndCryptoGains.totalRealizedGainUSD,
            totalProceedsUSD: report.foreignAndCryptoGains.totalProceedsUSD,
            totalCostUSD: report.foreignAndCryptoGains.totalCostUSD,
            totalRealizedGainTHB: report.foreignAndCryptoGains.totalRealizedGainTHB,
            totalProceedsTHB: report.foreignAndCryptoGains.totalProceedsTHB,
            totalCostTHB: report.foreignAndCryptoGains.totalCostTHB,
          },
        }),
      })
      const data = await res.json()
      if (!res.ok || typeof data.explanation !== 'string' || !data.explanation.trim()) throw new Error('Analysis unavailable')
      await mutate(requestKey, data, false)
    } catch {
      setAiErrorKey(requestKey)
    } finally {
      setAiLoading(false)
    }
  }

  const yearsList = [currentYear, currentYear - 1, currentYear - 2, currentYear - 3]

  return (
    <AppShell>
      <div className="space-y-6 max-w-[1600px] mx-auto w-full animate-fade-in">
        {/* Header */}
        <PageHeader
          eyebrow="Tax & Compliance"
          title="รายงานภาษีและการจัดการส่วนบุคคล"
          description="จัดหมวดหมู่กระแสเงินสด เงินปันผล และผลกำไรตามหลักเกณฑ์ FIFO เพื่อเตรียมข้อมูลยื่นแบบแสดงรายการภาษี"
          action={
            <div className="flex items-center gap-2.5 flex-wrap">
              <div className="flex items-center gap-2 bg-[#181C25] border border-white/[0.1] rounded-xl px-3 py-1.5">
                <Calendar className="w-3.5 h-3.5 text-indigo-400" />
                <select
                  className="bg-transparent text-xs text-white outline-none font-mono cursor-pointer"
                  value={selectedYear}
                  onChange={(e) => {
                    setSelectedYear(parseInt(e.target.value))
                  }}
                >
                  {yearsList.map((y) => (
                    <option key={y} value={y} className="bg-[#12151C] text-white">
                      ปีภาษี {y} (พ.ศ. {y + 543})
                    </option>
                  ))}
                </select>
              </div>
              {/* Currency Mode Switcher */}
              <button
                type="button"
                onClick={() => setShowTHB((v) => !v)}
                className={`text-xs font-semibold px-3 py-1.5 rounded-xl border flex items-center gap-1.5 transition-all cursor-pointer ${
                  showTHB
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                    : 'bg-[#181C25] border-white/[0.1] text-slate-300 hover:text-white'
                }`}
                title={showTHB ? 'แสดงสกุลเงินเดิม (USD/THB)' : 'แปลงทุกรายการเป็นเงินบาท'}
              >
                <DollarSign className="w-3.5 h-3.5" />
                {showTHB ? 'แสดง: เงินบาท (฿ THB)' : 'แสดง: สกุลเงินเดิม'}
              </button>
              <button
                onClick={() => setExportModalOpen(true)}
                disabled={!report}
                className="bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 text-xs font-semibold px-4 py-2 rounded-xl flex items-center gap-2 transition-all shadow-lg shadow-emerald-600/25 active:scale-[0.98] cursor-pointer"
                title="เปิดฟอร์มส่งออกรายงานภาษี จัดแบบฟอร์มสวยงาม พร้อมเส้นตารางและสรุปยอด"
              >
                <FileSpreadsheet className="w-4 h-4 text-emerald-200" />
                <span>จัดฟอร์มส่งออก Excel (.xlsx)</span>
              </button>
            </div>
          }
        />

        {incompleteSales.length > 0 && (
          <details open className="rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
            <summary className="cursor-pointer font-semibold">รายการขายที่ต้นทุนไม่ครบ · {incompleteSales.length} รายการ</summary>
            <p className="mt-2">ยอดสรุปกำไรใช้เฉพาะรายการที่จับคู่ต้นทุนได้ครบ ตรวจประวัติซื้อหรือข้อมูลโอนเข้าของรายการด้านล่าง</p>
            <ul className="mt-3 space-y-2">
              {incompleteSales.map(sale => (
                <li key={sale.id} className="flex flex-wrap gap-x-3 gap-y-1">
                  <span className="font-semibold">{sale.ticker}</span>
                  <span>{new Date(sale.sellDate).toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok' })}</span>
                  {sale.accountName && <span>{sale.accountName}</span>}
                  <span>ขาดต้นทุน {sale.unmatchedQuantity.toLocaleString('th-TH', { maximumFractionDigits: 9 })} จาก {sale.quantity.toLocaleString('th-TH', { maximumFractionDigits: 9 })} หน่วย</span>
                </li>
              ))}
            </ul>
          </details>
        )}

        {report?.dividends.netOnlyCount > 0 && (
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">
            ปันผล {report.dividends.netOnlyCount} รายการมีเฉพาะยอดสุทธิ ยอดรวมก่อนหักและภาษีรวมเฉพาะรายการที่มีข้อมูล
          </p>
        )}

        {/* Legal Disclaimer Banner — correct Thai tax rules per ป.161/2566 */}
        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/25 flex items-start gap-3 text-xs text-amber-200/90 leading-relaxed shadow-lg shadow-amber-500/5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold text-amber-300">การพิจารณาเงินได้จากต่างประเทศ</span>
            <p className="mt-1 leading-relaxed">{FOREIGN_INCOME_TAX_RULE}</p>
            <p className="mt-1">
              <a href={FOREIGN_INCOME_TAX_SOURCE} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-4">
                ดูคำอธิบายและตัวอย่างของกรมสรรพากร
              </a>
            </p>
          </div>
        </div>

        {/* Info bar: FX Rate + Repatriation toggle */}
        {report && (
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 rounded-xl bg-[#181C25] border border-white/[0.06] text-xs text-slate-400">
              <span className="font-mono font-semibold text-slate-300">อัตราเทียบยอด 1 USD = ฿{usdThbRate.toFixed(2)} THB</span>
              <span className={report.fxReference?.source === 'Frankfurter' ? 'text-slate-400' : 'text-amber-300'}>
                {formatTaxFxReference(report.fxReference)}
              </span>
              <span className="basis-full text-slate-400">ยอดแปลงจาก USD เป็นค่าประมาณจากอัตราเดียวทั้งรายงาน</span>
              <span className={showTHB ? 'text-amber-400 font-semibold' : 'text-slate-500'}>
                {showTHB ? '⚡ โหมดเงินบาท' : 'โหมดสกุลเงินเดิม'}
              </span>
            </div>
            {/* Repatriation toggle — key for correct tax liability display */}
            <button
              type="button"
              onClick={() => setRepatriated(v => !v)}
              aria-pressed={repatriated}
              className={`text-xs font-semibold px-3 py-2 rounded-xl border flex items-center gap-2 transition-all cursor-pointer ${
                repatriated
                  ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
              }`}
              title="ระบุว่านำเงินได้จากต่างประเทศเข้าไทยในปีที่เลือกหรือไม่"
            >
              <span>{repatriated ? '🔴' : '🟢'}</span>
              <span>{repatriated ? 'ปีนี้นำรายได้เข้าไทย' : 'ปีนี้ยังไม่นำรายได้เข้าไทย'}</span>
            </button>
          </div>
        )}

        {/* 3 Main Tax Category KPI Cards */}
        {isLoading ? (
          <div className="py-24 flex flex-col items-center justify-center gap-3 text-slate-500">
            <Loader2 className="w-8 h-8 animate-spin text-indigo-500" />
            <span className="text-xs font-medium">กำลังคำนวณและสรุปข้อมูลภาษีปี {selectedYear}...</span>
          </div>
        ) : error ? (
          <div className="p-8 rounded-2xl bg-rose-500/10 border border-rose-500/20 text-center text-rose-300 text-xs font-mono">
            เกิดข้อผิดพลาดในการดึงข้อมูลรายงานภาษี
          </div>
        ) : report ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Category 1: Dividends */}
            <div className="p-6 rounded-2xl bg-[#12151C] border border-white/[0.08] space-y-4 flex flex-col justify-between min-h-[160px] shadow-xl shadow-black/30">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-amber-400 flex items-center gap-1.5">
                  <Coins className="w-4 h-4" /> เงินปันผลรับสะสม (Dividends)
                </span>
                <span className="text-[10px] px-2 py-0.5 rounded-md bg-slate-800 font-mono text-slate-400">
                  {report.dividends.items.length} รายการ
                </span>
              </div>
              <div>
                <span className="text-xs text-slate-400">ยอดเงินปันผลรวม (ก่อนหักภาษี)</span>
                <div className="text-3xl font-bold text-white tabular-nums tracking-tight font-mono mt-0.5">
                  {showTHB
                    ? `฿${Number(report.dividends.totalDividendGrossTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                    : report.dividends.totalDividendGrossUSD > 0
                    ? `$${Number(report.dividends.totalDividendGrossUSD).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                    : `฿${Number(report.dividends.totalDividendGrossTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                </div>
                {!showTHB && report.dividends.totalDividendGrossUSD > 0 && (
                  <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                    ≈ ฿{Number(report.dividends.totalDividendGrossTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })} THB
                  </p>
                )}
              </div>
              <div className="text-xs text-slate-400 space-y-1.5 pt-3 border-t border-white/[0.06] font-mono">
                <div className="flex justify-between">
                  <span>ภาษีหัก ณ ที่จ่ายตามบันทึก</span>
                  <span className="font-bold text-rose-400">
                    {showTHB
                      ? `-฿${Number(report.dividends.totalTaxWithheldTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                      : report.dividends.totalTaxWithheldUSD > 0
                      ? `-$${Number(report.dividends.totalTaxWithheldUSD).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                      : `-฿${Number(report.dividends.totalTaxWithheldTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>เงินปันผลรับสุทธิ:</span>
                  <span className="font-bold text-emerald-400">
                    {showTHB
                      ? `฿${Number(report.dividends.totalDividendNetTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                      : report.dividends.totalDividendNetUSD > 0
                      ? `$${Number(report.dividends.totalDividendNetUSD).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                      : `฿${Number(report.dividends.totalDividendNetTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                  </span>
                </div>
              </div>
            </div>

            {/* Category 2: Thai SET Capital Gains */}
            <div className="p-6 rounded-2xl bg-[#12151C] border border-white/[0.08] space-y-4 flex flex-col justify-between min-h-[160px] shadow-xl shadow-black/30">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-emerald-400 flex items-center gap-1.5">
                  <Building2 className="w-4 h-4" /> กำไรหุ้นไทยในตลาด (SET)
                </span>
                <span className="text-[10px] px-2 py-0.5 rounded-md bg-emerald-500/15 font-mono text-emerald-300 border border-emerald-500/30">
                  ยกเว้นภาษี (Exempt)
                </span>
              </div>
              <div>
                <span className="text-xs text-slate-400">กำไรส่วนต่างราคาขายสุทธิ (Capital Gains)</span>
                <div className="text-3xl font-bold text-white tabular-nums tracking-tight font-mono mt-0.5">
                  ฿{Number(report.thaiSetCapitalGains.totalRealizedGain).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                </div>
              </div>
              <div className="text-xs text-slate-400 pt-3 border-t border-white/[0.06] flex justify-between font-mono">
                <span>มูลค่าซื้อขายรวมทั้งสิ้น:</span>
                <span className="font-bold text-white">
                  ฿{Number(report.thaiSetCapitalGains.totalVolume).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                </span>
              </div>
            </div>

            {/* Category 3: Foreign & Crypto Gains */}
            {(() => {
              const hasForeignGain = report.foreignAndCryptoGains.trades.length > 0
              return (
                <div className="p-6 rounded-2xl bg-[#12151C] border border-white/[0.08] space-y-4 flex flex-col justify-between min-h-[160px] shadow-xl shadow-black/30">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-blue-400 flex items-center gap-1.5">
                      <Receipt className="w-4 h-4" /> กำไรหุ้นต่างประเทศและคริปโต
                    </span>
                    {hasForeignGain ? (
                      <span className={`text-[10px] px-2 py-0.5 rounded-md font-mono border font-semibold ${
                        taxAssessment.status === 'review_required'
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                          : 'bg-slate-800 text-slate-300 border-white/10'
                      }`}>
                        {taxAssessment.label}
                      </span>
                    ) : (
                      <span className="text-[10px] px-2 py-0.5 rounded-md bg-slate-800 font-mono text-slate-400">
                        {report.foreignAndCryptoGains.trades.length} รายการขาย
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="text-xs text-slate-400">กำไรรับรู้จริงสะสม (FIFO Realized) — บันทึกเพื่อวางแผนภาษี</span>
                    <div className="text-3xl font-bold text-white tabular-nums tracking-tight font-mono mt-0.5">
                      {showTHB
                        ? `฿${Number(report.foreignAndCryptoGains.totalRealizedGainTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                        : `$${Number(report.foreignAndCryptoGains.totalRealizedGainUSD).toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                    </div>
                    {!showTHB && (
                      <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                        ≈ ฿{Number(report.foreignAndCryptoGains.totalRealizedGainTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })} THB
                      </p>
                    )}
                    {/* Tax note */}
                    {hasForeignGain && <p className="mt-2 text-xs leading-relaxed text-slate-300">{taxAssessment.detail}</p>}
                  </div>
                  <div className="text-xs text-slate-400 space-y-1.5 pt-3 border-t border-white/[0.06] font-mono">
                    <div className="flex justify-between">
                      <span>ยอดขายรวม:</span>
                      <span className="font-bold text-white">
                        {showTHB
                          ? `฿${Number(report.foreignAndCryptoGains.totalProceedsTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                          : `$${Number(report.foreignAndCryptoGains.totalProceedsUSD).toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span>ต้นทุน FIFO:</span>
                      <span className="font-bold text-slate-300">
                        {showTHB
                          ? `฿${Number(report.foreignAndCryptoGains.totalCostTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })}`
                          : `$${Number(report.foreignAndCryptoGains.totalCostUSD).toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                      </span>
                    </div>
                  </div>
                </div>
              )
            })()}
          </div>
        ) : null}

        {/* AI Tax Advisor Card */}
        <div className="p-6 rounded-3xl glass-panel border border-indigo-500/20 space-y-5 shadow-xl relative overflow-hidden">
          <div className="absolute top-0 right-0 w-72 h-72 bg-indigo-600/10 rounded-full blur-3xl pointer-events-none" />
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 relative z-10">
            <div>
              <h3 className="text-base font-bold text-white tracking-tight flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-indigo-400" />
                <span>คำแนะนำเชิงภาษีจาก AI Tax Advisor</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                รับการวิเคราะห์ภาพรวมภาษีและการเตรียมเอกสาร ภ.ง.ด. สำหรับปีภาษี {selectedYear}
              </p>
            </div>

            <div className="flex items-center gap-3 self-start sm:self-auto">
              {currentUpdatedAt && (
                <span className="text-xs text-slate-400 flex items-center gap-1.5 bg-white/[0.03] px-3 py-1.5 rounded-xl border border-white/[0.06]">
                  <Clock className="w-3.5 h-3.5 text-slate-500" />
                  วิเคราะห์ล่าสุด: {new Date(currentUpdatedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น.
                </span>
              )}
              <button
                type="button"
                onClick={handleExplainAI}
                disabled={aiLoading || !report}
                className="bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50 text-xs font-semibold px-4 py-2.5 rounded-xl flex items-center gap-2 transition-all shadow-lg shadow-indigo-600/25 active:scale-[0.98] cursor-pointer"
              >
                {aiLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>AI กำลังวิเคราะห์ข้อมูลภาษี...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>{currentExplanation ? 'วิเคราะห์ภาษีใหม่ด้วย AI' : 'วิเคราะห์ภาษีด้วย AI'}</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {aiErrorKey === explanationKey && (
            <p role="alert" className="text-sm text-rose-300">วิเคราะห์ภาษีไม่สำเร็จ กรุณาลองใหม่อีกครั้ง</p>
          )}
          {currentExplanation && (
            <article className="overflow-hidden rounded-2xl border border-indigo-500/25 bg-[#0d1018]/90 animate-fade-in relative z-10 shadow-inner shadow-black/30">
              <div className="flex flex-col gap-2 border-b border-white/[0.07] bg-indigo-500/[0.06] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <span className="text-sm font-semibold text-indigo-100 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-indigo-400" /> ผลการวิเคราะห์ล่าสุด · ปีภาษี {selectedYear}
                </span>
                <Link
                  href={buildCopilotDeepLink(
                    `อิงสรุปภาษีปี ${selectedYear} (ปันผลสุทธิ ฿${Number(report?.dividends?.totalDividendNetTHB ?? 0).toFixed(0)} | กำไรต่างประเทศ/คริปโต $${Number(report?.foreignAndCryptoGains?.totalRealizedGainUSD ?? 0).toFixed(2)}) และพอร์ตปัจจุบัน ผมควรวางแผนขายปรับสมดุลหรือเตรียมเงินภาษีอย่างไรให้คุ้มที่สุด?`
                  )}
                  className="inline-flex items-center gap-1.5 self-start sm:self-auto px-3 py-1 rounded-lg bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-500/30 text-xs font-semibold text-indigo-200 hover:text-white transition-colors"
                >
                  <span>วางแผนปรับพอร์ตต่อใน Copilot</span>
                  <ExternalLink className="w-3 h-3" />
                </Link>
                {currentModel && (
                  <span className="self-start rounded-lg border border-white/[0.08] bg-black/20 px-2 py-1 font-mono text-[11px] text-slate-400 sm:self-auto">
                    {currentModel}
                  </span>
                )}
              </div>
              <div className="p-4 sm:p-6">
                <TaxAdvisorReport content={currentExplanation} />
              </div>
            </article>
          )}
        </div>

        {/* Detailed Breakdown Tables */}
        {report && (
          <div className="space-y-6">
            {/* Table 1: Dividends */}
            <div className="rounded-2xl bg-[#12151C] border border-white/[0.08] overflow-hidden shadow-xl shadow-black/30">
              <div className="px-6 py-4 border-b border-white/[0.06] bg-[#181C25]">
                <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                  รายละเอียดเงินปันผลรับสะสม (Dividends Detail)
                </h3>
              </div>
              {report.dividends.items.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 font-mono">
                  ไม่พบรายการเงินปันผลในปีภาษี {selectedYear}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="custom-table text-left">
                    <thead>
                      <tr>
                        <th>วันที่รับเงิน</th>
                        <th>สัญลักษณ์ (Ticker)</th>
                        <th className="text-center">สกุลเงิน</th>
                        <th className="text-right">ยอดก่อนหักภาษี (Gross)</th>
                        <th className="text-right">ภาษีหัก ณ ที่จ่าย</th>
                        <th className="text-right">ค่าธรรมเนียม</th>
                        <th className="text-right">ยอดสุทธิ (Net)</th>
                        {!showTHB && <th className="text-right text-amber-400/70">ยอดสุทธิเทียบเท่า (฿ THB)</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {report.dividends.items.map((item: any, idx: number) => {
                        const isUSD = item.currency === 'USD'
                        const sym = showTHB ? '฿' : (isUSD ? '$' : '฿')
                        const gross = showTHB ? (item.amountTHB ?? item.amount) : item.amount
                        const tax = showTHB ? (item.taxWithheldTHB ?? item.taxWithheld) : item.taxWithheld
                        const fee = showTHB ? item.feeTHB : item.fee
                        const net = showTHB ? item.netAmountTHB : item.netAmount

                        return (
                          <tr key={idx} className="transition-colors">
                            <td className="font-mono text-xs text-slate-400">
                              {new Date(item.date).toLocaleDateString('th-TH', { year: '2-digit', month: 'short', day: '2-digit' })}
                            </td>
                            <td className="font-bold text-white font-mono">{item.ticker}</td>
                            <td className="text-center">
                              <span className={`text-[10px] font-mono font-bold px-1.5 py-0.5 rounded ${isUSD ? 'text-blue-400 bg-blue-500/10' : 'text-emerald-400 bg-emerald-500/10'}`}>
                                {item.currency || 'USD'}
                              </span>
                            </td>
                            <td className="text-right text-white tabular-nums font-mono">
                              {item.netOnly ? '—' : `${sym}${Number(gross).toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                            </td>
                            <td className="text-right text-rose-400 tabular-nums font-mono">
                              {item.netOnly ? '—' : `${sym}${Number(tax).toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                            </td>
                            <td className="text-right text-slate-300 tabular-nums font-mono">
                              {item.netOnly ? '—' : `${sym}${Number(fee).toLocaleString('en-US', { minimumFractionDigits: 2 })}`}
                            </td>
                            <td className="text-right font-bold text-emerald-400 tabular-nums font-mono">
                              {sym}{Number(net).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </td>
                            {!showTHB && (
                              <td className="text-right tabular-nums font-mono text-slate-500 text-[11px]">
                                ≈ ฿{Number(item.netAmountTHB).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                              </td>
                            )}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Table 2: Foreign & Crypto Trades */}
            <div className="rounded-2xl bg-[#12151C] border border-white/[0.08] overflow-hidden shadow-xl shadow-black/30">
              <div className="px-6 py-4 border-b border-white/[0.06] bg-[#181C25]">
                <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                  รายการขายสินทรัพย์ต่างประเทศและคริปโต (FIFO Lots)
                </h3>
              </div>
              {report.foreignAndCryptoGains.trades.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 font-mono">
                  ไม่พบรายการขายสินทรัพย์ต่างประเทศหรือคริปโตในปีภาษี {selectedYear}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="custom-table text-left">
                    <thead>
                      <tr>
                        <th>วันที่ขาย</th>
                        <th>สินทรัพย์</th>
                        <th className="text-right">จำนวน</th>
                        <th className="text-right">ราคาขาย/หน่วย</th>
                        <th className="text-right">ยอดขายรวม</th>
                        <th className="text-right">ต้นทุน FIFO</th>
                        <th className="text-right">กำไร/ขาดทุนรับรู้</th>
                        {!showTHB && <th className="text-right text-amber-400/70">กำไร (฿ THB)</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {report.foreignAndCryptoGains.trades.map((t: any, idx: number) => {
                        const isUSD = t.currency === 'USD'
                        const sym = showTHB ? '฿' : (isUSD ? '$' : '฿')
                        const proceeds = showTHB ? (t.sellProceedsTHB ?? t.sellProceeds) : t.sellProceeds
                        const cost = showTHB ? (t.costBasisTHB ?? t.costBasis) : t.costBasis
                        const gain = showTHB ? (t.realizedGainTHB ?? t.realizedGain) : t.realizedGain
                        const price = showTHB
                          ? (t.sellProceedsTHB ?? t.sellProceeds) / t.quantity
                          : t.sellPrice
                        const isGain = gain >= 0

                        return (
                          <tr key={idx} className="transition-colors">
                            <td className="font-mono text-xs text-slate-400">
                              {new Date(t.sellDate).toLocaleDateString('th-TH', { year: '2-digit', month: 'short', day: '2-digit' })}
                            </td>
                            <td className="font-bold text-white font-mono">
                              {t.ticker}
                              <span className="text-[10px] text-slate-500 ml-1 font-normal uppercase">({t.market})</span>
                              {isUSD && (
                                <span className="text-[10px] text-blue-400/80 ml-1 font-mono">USD</span>
                              )}
                            </td>
                            <td className="text-right text-white tabular-nums font-mono">
                              {Number(t.quantity).toLocaleString('en-US', { maximumFractionDigits: 6 })}
                            </td>
                            <td className="text-right text-slate-300 tabular-nums font-mono">
                              {sym}{Number(price).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </td>
                            <td className="text-right text-white tabular-nums font-mono">
                              {sym}{Number(proceeds).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </td>
                            <td className="text-right text-slate-400 tabular-nums font-mono">
                              {sym}{Number(cost).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </td>
                            <td
                              className={`text-right font-bold tabular-nums font-mono ${
                                isGain ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {isGain ? '+' : ''}
                              {sym}{Number(Math.abs(gain)).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                            </td>
                            {!showTHB && (
                              <td className="text-right tabular-nums font-mono text-slate-500 text-[11px]">
                                {(t.realizedGainTHB ?? 0) >= 0 ? '+' : ''}฿{Number(Math.abs(t.realizedGainTHB ?? t.realizedGain)).toLocaleString('en-US', { minimumFractionDigits: 2 })}
                              </td>
                            )}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
        {/* Export Configuration Modal */}
        {exportModalOpen && report && (
          <TaxExportModal
            isOpen={exportModalOpen}
            onClose={() => setExportModalOpen(false)}
            report={report}
            selectedYear={selectedYear}
            usdThbRate={usdThbRate}
            repatriated={repatriated}
            aiExplanation={currentExplanation}
          />
        )}
      </div>
    </AppShell>
  )
}
