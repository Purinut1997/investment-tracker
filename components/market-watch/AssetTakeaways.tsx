'use client'

import { useId, useState } from 'react'
import useSWR from 'swr'
import { ArrowUpRight, Loader2 } from 'lucide-react'
import type { AssetTakeawayReport, TakeawaySource } from '@/lib/ai/asset-takeaways'
import type { AssetCashSnapshot } from '@/lib/analytics/asset-cash-snapshot'
import type { DividendIntelligence } from '@/lib/market-data/historical-stats'

const shortDate = new Intl.DateTimeFormat('th-TH', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Bangkok',
})
const price = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const perUnit = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
const percent = new Intl.NumberFormat('th-TH', {
  style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero',
})

async function readReport(response: Response): Promise<AssetTakeawayReport> {
  const body = await response.json().catch(() => null)
  if (!response.ok || !body) throw new Error(body?.error || 'โหลดข้อมูลเหตุการณ์ไม่ได้')
  return body
}

function NewsSourceLink({ source }: { source: TakeawaySource }) {
  return (
    <span className="text-xs leading-relaxed">
      <a
        href={source.sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="break-words text-indigo-300 underline decoration-indigo-300/40 underline-offset-4 hover:text-indigo-200"
      >
        {source.sourceName} · {source.headline}
      </a>
      <span className="text-slate-400"> · {shortDate.format(new Date(source.publishedAt))}</span>
    </span>
  )
}

export function AssetTakeaways({
  symbol, market, currency, hasPosition, cash, dividends, onOpenStats,
}: {
  symbol: string
  market: string
  currency: string
  hasPosition: boolean
  cash?: AssetCashSnapshot
  dividends?: DividendIntelligence
  onOpenStats: () => void
}) {
  const headingId = useId()
  const [isAnalyzing, setIsAnalyzing] = useState(false)
  const [analysisError, setAnalysisError] = useState<string>()
  const endpoint = '/api/market-watch/asset-takeaways'
  const key = `${endpoint}?${new URLSearchParams({ symbol, market })}`
  const { data: report, error: loadError, mutate } = useSWR(
    key,
    async (url) => readReport(await fetch(url)),
    { shouldRetryOnError: false },
  )

  const analyze = async () => {
    setAnalysisError(undefined)
    setIsAnalyzing(true)
    try {
      await mutate(fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, market }),
      }).then(readReport), { revalidate: false })
    } catch (error) {
      setAnalysisError(error instanceof Error ? error.message : 'วิเคราะห์เหตุการณ์ไม่ได้')
    } finally {
      setIsAnalyzing(false)
    }
  }

  const latestPayout = dividends?.latestPayout
  const previousPayout = dividends?.previousPayout
  const payoutChange = latestPayout && previousPayout && previousPayout.amount > 0
    ? percent.format((latestPayout.amount - previousPayout.amount) / previousPayout.amount)
    : null
  const finding = report?.status === 'reviewed' ? report.finding : null

  return (
    <section aria-labelledby={headingId} className="space-y-4 rounded-2xl border border-white/10 bg-[#141822] p-4 sm:p-5">
      <h4 id={headingId} className="text-base font-semibold text-slate-100">สรุปสิ่งที่ต้องรู้</h4>

      {(hasPosition || cash?.receiptCount || latestPayout) ? (
        <div className="space-y-3 border-b border-white/10 pb-4">
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {(hasPosition || cash?.receiptCount) ? (
              <div className="space-y-1">
                <dt className="text-xs text-slate-400">เงินจ่ายสุทธิสะสมในบัญชี</dt>
                <dd className="text-sm font-semibold tabular-nums text-slate-100">
                  {cash?.totalReceived != null ? `${price.format(cash.totalReceived)} ${currency}` :
                    cash === null ? 'ข้อมูลสกุลเงินหรือตลาดไม่ตรงกัน' : 'ยังไม่มีรายการรับเงิน'}
                </dd>
                {cash?.cashPlusPricePnL != null && (
                  <dd className="text-xs leading-relaxed text-slate-300">
                    รวมเฉพาะส่วนต่างราคาและเงินรับ{' '}
                    <span className="font-semibold tabular-nums text-slate-100">
                      {cash.cashPlusPricePnL > 0 ? '+' : ''}{price.format(cash.cashPlusPricePnL)} {currency}
                    </span>
                  </dd>
                )}
              </div>
            ) : null}
            {latestPayout && (
              <div className="space-y-1">
                <dt className="text-xs text-slate-400">เงินจ่ายล่าสุดต่อหน่วย</dt>
                <dd className="text-sm font-semibold tabular-nums text-slate-100">
                  {perUnit.format(latestPayout.amount)} {currency}
                  {payoutChange && (
                    <span className="ml-2 text-xs font-normal text-slate-300">{payoutChange} เทียบรอบก่อน</span>
                  )}
                </dd>
                <dd className="text-xs tabular-nums text-slate-400">วัน XD {shortDate.format(new Date(latestPayout.date))} · Yahoo Finance</dd>
              </div>
            )}
          </dl>

          <button
            type="button"
            onClick={onOpenStats}
            className="inline-flex min-h-10 items-center gap-1 rounded-md text-xs font-medium text-indigo-300 hover:text-indigo-200 focus-visible:outline-2 focus-visible:outline-indigo-300"
          >
            ดูประวัติเงินจ่าย
            <ArrowUpRight className="size-4" aria-hidden />
          </button>
        </div>
      ) : null}

      <div className="space-y-3" aria-busy={isAnalyzing}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h5 className="text-sm font-semibold text-slate-100">เหตุการณ์ที่อาจกระทบ {symbol}</h5>
          {(report?.status === 'available' || isAnalyzing) && (
            <button
              type="button"
              onClick={analyze}
              disabled={isAnalyzing}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-indigo-500/15 px-3 text-xs font-semibold text-indigo-200 transition-colors hover:bg-indigo-500/25 focus-visible:outline-2 focus-visible:outline-indigo-300 disabled:opacity-70"
            >
              {isAnalyzing && <Loader2 className="size-4 animate-spin" aria-hidden />}
              {isAnalyzing ? 'กำลังวิเคราะห์ข่าว' : 'วิเคราะห์ผลกระทบด้วย AI'}
            </button>
          )}
        </div>

        <div aria-live="polite">
          {analysisError && <p className="text-sm text-rose-300">{analysisError}</p>}
          {!analysisError && report?.status === 'available' && (
            <div className="space-y-1">
              <p className="text-xs font-medium text-slate-400">ข่าวล่าสุดในชุดที่จะวิเคราะห์</p>
              <NewsSourceLink source={report.preview} />
            </div>
          )}
          {!analysisError && !finding && report?.status !== 'available' && (
            <p className="text-sm leading-relaxed text-slate-400">
              {report?.status === 'reviewed' ? 'ข่าวที่มีอยู่ยังไม่พอให้สรุปผลกระทบต่อสินทรัพย์นี้' :
                report?.status === 'no_sources' ? 'ระบบยังไม่มีข่าวที่ใช้วิเคราะห์สินทรัพย์นี้ได้ใน 7 วันล่าสุด' :
                loadError ? 'ตรวจข่าวล่าสุดไม่ได้ในขณะนี้' : 'กำลังตรวจข่าวล่าสุด'}
            </p>
          )}
          {loadError && !report && (
            <button
              type="button"
              onClick={() => void mutate()}
              className="mt-1 min-h-10 rounded-md text-xs font-medium text-indigo-300 hover:text-indigo-200 focus-visible:outline-2 focus-visible:outline-indigo-300"
            >
              ตรวจข่าวอีกครั้ง
            </button>
          )}
          {finding && (
            <div className="space-y-3">
              <dl className="space-y-3 rounded-xl bg-[#10141D] p-4 text-sm leading-relaxed">
                {[
                  ['เกิดอะไรขึ้น', finding.change],
                  ['ผลกระทบที่เป็นไปได้', finding.impact],
                  ['สิ่งที่ใช้ยืนยันต่อ', finding.watch],
                ].map(([label, value]) => (
                  <div key={label} className="grid gap-1 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-3">
                    <dt className="font-medium text-slate-100">{label}</dt>
                    <dd className="break-words text-slate-300">{value}</dd>
                  </div>
                ))}
              </dl>
              <ul className="space-y-2">
                {finding.sources.map((source) => (
                  <li key={source.sourceUrl}><NewsSourceLink source={source} /></li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
