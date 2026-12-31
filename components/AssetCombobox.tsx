'use client'

import React, { useState, useEffect, useRef, useMemo } from 'react'
import useSWR from 'swr'
import { ChevronDown, Loader2, Search, X } from 'lucide-react'
import {
  buildAssetPickerGroups,
  type AssetPickerOption,
  type PickerMarket,
  type SystemAssetRow,
} from '@/lib/assets/asset-picker-helpers'

interface AssetComboboxProps {
  value: string
  market: PickerMarket
  onChangeText: (value: string) => void
  onSelectAsset: (option: AssetPickerOption) => void
  portfolioItems: AssetPickerOption[]
  dividendOnly?: boolean
  placeholder?: string
  required?: boolean
  showQuickChips?: boolean
  inputClassName?: string
}

function marketFlag(market: PickerMarket): string {
  if (market === 'TH') return '🇹🇭'
  if (market === 'CRYPTO') return '₿'
  return '🇺🇸'
}

function marketLabel(market: PickerMarket): string {
  if (market === 'TH') return 'หุ้นไทย'
  if (market === 'CRYPTO') return 'คริปโต'
  return 'หุ้นสหรัฐ'
}

export function AssetCombobox({
  value,
  market,
  onChangeText,
  onSelectAsset,
  portfolioItems,
  dividendOnly = false,
  placeholder = 'พิมพ์ชื่อย่อหรือชื่อบริษัท เช่น AAPL, SCB, NVDA...',
  required = false,
  showQuickChips = false,
  inputClassName,
}: AssetComboboxProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const [open, setOpen] = useState(false)
  const [browseMode, setBrowseMode] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [liveSuggestions, setLiveSuggestions] = useState<AssetPickerOption[]>([])
  const [remoteSystemAssets, setRemoteSystemAssets] = useState<SystemAssetRow[]>([])
  const [searchingLive, setSearchingLive] = useState(false)

  const { data: systemPayload } = useSWR<{ assets?: SystemAssetRow[] }>(
    '/api/assets?limit=150&format=grouped',
    {
      revalidateOnFocus: false,
      dedupingInterval: 120000,
    }
  )

  const combinedSystemAssets = useMemo(() => {
    const base = Array.isArray(systemPayload?.assets) ? systemPayload!.assets! : []
    if (remoteSystemAssets.length === 0) return base
    const seen = new Set(base.map((a) => `${a.ticker.toUpperCase()}_${a.market}`))
    const merged = [...base]
    for (const row of remoteSystemAssets) {
      const k = `${row.ticker.toUpperCase()}_${row.market}`
      if (!seen.has(k)) {
        seen.add(k)
        merged.push(row)
      }
    }
    return merged
  }, [systemPayload?.assets, remoteSystemAssets])

  const effectiveQuery = browseMode ? '' : value

  // Close on click outside
  useEffect(() => {
    if (!open) return
    function handleOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
        setBrowseMode(false)
      }
    }
    document.addEventListener('mousedown', handleOutside)
    return () => document.removeEventListener('mousedown', handleOutside)
  }, [open])

  // Debounced live market + system search
  useEffect(() => {
    const trimmed = effectiveQuery.trim()
    if (!open || trimmed.length < 2) {
      setLiveSuggestions([])
      setRemoteSystemAssets([])
      setSearchingLive(false)
      return
    }

    const controller = new AbortController()
    setSearchingLive(true)

    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/assets?q=${encodeURIComponent(trimmed)}&live=1&format=grouped`,
          { signal: controller.signal }
        )
        if (!res.ok) return
        const json = await res.json()
        setRemoteSystemAssets(Array.isArray(json?.assets) ? json.assets : [])
        setLiveSuggestions(Array.isArray(json?.liveSuggestions) ? json.liveSuggestions : [])
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          setLiveSuggestions([])
        }
      } finally {
        if (!controller.signal.aborted) {
          setSearchingLive(false)
        }
      }
    }, 280)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [open, effectiveQuery])

  const groups = useMemo(
    () =>
      buildAssetPickerGroups({
        query: effectiveQuery,
        preferredMarket: market,
        dividendOnly,
        portfolioItems,
        systemAssets: combinedSystemAssets,
        liveSuggestions,
      }),
    [effectiveQuery, market, dividendOnly, portfolioItems, combinedSystemAssets, liveSuggestions]
  )

  useEffect(() => {
    setActiveIndex(groups.flatList.length > 0 ? 0 : -1)
  }, [effectiveQuery, groups.flatList.length])

  function handleSelect(option: AssetPickerOption) {
    onSelectAsset(option)
    setOpen(false)
    setBrowseMode(false)
    setActiveIndex(-1)
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        return
      }
      if (groups.flatList.length === 0) return
      setActiveIndex((prev) => (prev + 1) % groups.flatList.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open || groups.flatList.length === 0) return
      setActiveIndex((prev) => (prev - 1 + groups.flatList.length) % groups.flatList.length)
    } else if (e.key === 'Enter') {
      if (open && activeIndex >= 0 && groups.flatList[activeIndex]) {
        e.preventDefault()
        handleSelect(groups.flatList[activeIndex])
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        setBrowseMode(false)
      }
    }
  }

  const activePortfolioChips = useMemo(() => {
    if (!showQuickChips) return []
    return portfolioItems.filter(
      (item) => item.source === 'portfolio' && (item.quantity ?? 0) > 0
    )
  }, [showQuickChips, portfolioItems])

  let flatCursor = 0
  const renderOptionRow = (option: AssetPickerOption, showSourceBadge: 'portfolio' | 'system' | 'market') => {
    const rowIdx = flatCursor++
    const isHighlighted = rowIdx === activeIndex
    const isCurrent =
      option.ticker.toUpperCase() === value.trim().toUpperCase() &&
      option.market === market

    return (
      <button
        key={`${showSourceBadge}_${option.ticker}_${option.market}`}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setActiveIndex(rowIdx)}
        onClick={() => handleSelect(option)}
        className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
          isHighlighted
            ? 'bg-indigo-600/20 text-white'
            : isCurrent
            ? 'bg-white/[0.04] text-white'
            : 'text-zinc-200 hover:bg-white/[0.05]'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="text-sm shrink-0">{marketFlag(option.market)}</span>
          <span className="font-mono font-bold text-xs text-white shrink-0">
            {option.ticker}
          </span>
          <span className="text-[11px] text-zinc-400 truncate">
            {option.assetName}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {showSourceBadge === 'portfolio' && (
            <span className="text-[10px] font-mono tabular-nums px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
              {option.source === 'past'
                ? 'เคยถือ'
                : `${(option.quantity ?? 0).toLocaleString('en-US', {
                    maximumFractionDigits: 4,
                  })} หุ้น`}
            </span>
          )}
          {showSourceBadge === 'system' && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.05] text-zinc-400 border border-white/[0.08]">
              {option.market} · {option.currency}
            </span>
          )}
          {showSourceBadge === 'market' && (
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300 border border-indigo-500/25">
              {option.exchange || option.market}
            </span>
          )}
        </div>
      </button>
    )
  }

  const baseInput =
    inputClassName ??
    'w-full bg-[#181C25] border border-white/10 rounded-xl pl-9 pr-16 py-2.5 text-sm text-white font-mono uppercase font-semibold placeholder:normal-case placeholder:font-sans placeholder:font-normal placeholder:text-zinc-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition-colors'

  return (
    <div ref={containerRef} className="space-y-2">
      <div className="relative">
        <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          ref={inputRef}
          type="text"
          value={value}
          required={required}
          placeholder={placeholder}
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onKeyDown={handleKeyDown}
          onChange={(e) => {
            setBrowseMode(false)
            setOpen(true)
            onChangeText(e.target.value.toUpperCase())
          }}
          className={baseInput}
        />

        <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
          {searchingLive && (
            <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin mr-1" />
          )}
          {value && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChangeText('')
                setBrowseMode(true)
                setOpen(true)
                inputRef.current?.focus()
              }}
              className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
              title="ล้างค่า"
              aria-label="ล้างชื่อหุ้น"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (open) {
                setOpen(false)
                setBrowseMode(false)
              } else {
                setBrowseMode(true)
                setOpen(true)
                inputRef.current?.focus()
              }
            }}
            className="p-1 rounded-md text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
            title="ดูรายชื่อหุ้นทั้งหมดในระบบ"
            aria-label="เปิดรายชื่อหุ้นทั้งหมด"
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`}
            />
          </button>
        </div>

        {/* Dropdown Menu */}
        {open && (
          <div className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl bg-[#12151C] border border-white/10 shadow-2xl shadow-black/70 overflow-hidden">
            <div className="max-h-64 overflow-y-auto divide-y divide-white/[0.05]">
              {/* Group 1: Portfolio */}
              {groups.portfolio.length > 0 && (
                <div>
                  <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 bg-[#181C25]/80 sticky top-0">
                    ในพอร์ตของคุณ ({groups.portfolio.length})
                  </div>
                  <div className="py-1">
                    {groups.portfolio.map((opt) => renderOptionRow(opt, 'portfolio'))}
                  </div>
                </div>
              )}

              {/* Group 2: System Assets */}
              {groups.system.length > 0 && (
                <div>
                  <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 bg-[#181C25]/80 sticky top-0">
                    หุ้นที่มีในระบบ ({groups.system.length})
                  </div>
                  <div className="py-1">
                    {groups.system.map((opt) => renderOptionRow(opt, 'system'))}
                  </div>
                </div>
              )}

              {/* Group 3: Live Market Suggestions */}
              {(groups.market.length > 0 || searchingLive) && (
                <div>
                  <div className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400 bg-[#181C25]/80 sticky top-0 flex items-center justify-between">
                    <span>ค้นหาจากตลาด</span>
                    {searchingLive && (
                      <span className="inline-flex items-center gap-1 text-indigo-300 normal-case font-normal">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        กำลังค้นหา...
                      </span>
                    )}
                  </div>
                  {groups.market.length > 0 && (
                    <div className="py-1">
                      {groups.market.map((opt) => renderOptionRow(opt, 'market'))}
                    </div>
                  )}
                </div>
              )}

              {/* Empty state */}
              {groups.flatList.length === 0 && !searchingLive && (
                <div className="px-3 py-4 text-center text-xs text-zinc-400">
                  {effectiveQuery.trim()
                    ? `ไม่พบหุ้นที่ตรงกับ "${effectiveQuery.trim()}"`
                    : 'ยังไม่มีรายชื่อหุ้นในระบบ'}
                </div>
              )}

              {/* Custom Fallback Row */}
              {effectiveQuery.trim().length >= 1 && !groups.hasExactMatch && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const clean = effectiveQuery.trim().toUpperCase()
                    handleSelect({
                      ticker: clean,
                      assetName: clean,
                      market,
                      assetType: market === 'CRYPTO' ? 'crypto' : 'stock',
                      currency: market === 'TH' ? 'THB' : 'USD',
                      source: 'market',
                    })
                  }}
                  className="w-full px-3 py-2.5 text-left text-xs text-indigo-300 hover:bg-indigo-600/15 transition-colors cursor-pointer flex items-center justify-between"
                >
                  <span>
                    ใช้ชื่อย่อ{' '}
                    <strong className="font-mono text-white">
                      &ldquo;{effectiveQuery.trim().toUpperCase()}&rdquo;
                    </strong>{' '}
                    ({marketLabel(market)})
                  </span>
                  <span className="text-[10px] text-zinc-400">กดเพื่อใช้</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Optional Quick Chips for Portfolio Stocks */}
      {showQuickChips && activePortfolioChips.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 scrollbar-none">
          <span className="text-[10px] text-zinc-500 shrink-0 mr-0.5">ในพอร์ต:</span>
          {activePortfolioChips.map((stock) => {
            const isSelected =
              value.trim().toUpperCase() === stock.ticker.toUpperCase() &&
              market === stock.market
            return (
              <button
                key={`${stock.ticker}_${stock.market}`}
                type="button"
                onClick={() => handleSelect(stock)}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono shrink-0 transition-colors cursor-pointer flex items-center gap-1 ${
                  isSelected
                    ? 'bg-indigo-600/20 border-indigo-400/60 text-white font-semibold'
                    : 'bg-[#12151C] border-white/[0.08] text-zinc-300 hover:border-white/20 hover:text-white'
                }`}
              >
                <span>{marketFlag(stock.market)}</span>
                <span>{stock.ticker}</span>
                {stock.quantity !== undefined && stock.quantity > 0 && (
                  <span className="text-[10px] text-zinc-400 tabular-nums">
                    {stock.quantity.toLocaleString('en-US', {
                      maximumFractionDigits: 2,
                    })}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
