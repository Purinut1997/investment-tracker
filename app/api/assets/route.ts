/**
 * GET /api/assets/search
 * Search or list assets. Used in transaction form ticker search.
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import {
  normalizeYahooQuoteToOption,
  type AssetPickerOption,
} from '@/lib/assets/asset-picker-helpers'

const CreateAssetSchema = z.object({
  ticker: z.string().trim().min(1).max(30),
  assetName: z.string().trim().min(1).max(120),
  assetType: z.enum(['stock', 'fund', 'crypto', 'bond', 'gold']),
  market: z.enum(['US', 'TH', 'CRYPTO']),
  exchange: z.string().trim().max(50).optional().nullable(),
  currency: z.string().trim().max(10).optional(),
})

export async function GET(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const q = req.nextUrl.searchParams.get('q')?.trim() ?? ''
  const marketParam = req.nextUrl.searchParams.get('market')?.toUpperCase() || ''
  const validMarket =
    marketParam === 'US' || marketParam === 'TH' || marketParam === 'CRYPTO'
      ? marketParam
      : null
  const format = req.nextUrl.searchParams.get('format')
  const live = req.nextUrl.searchParams.get('live') === '1'
  const hasLimit = req.nextUrl.searchParams.has('limit')
  const limitParam = parseInt(req.nextUrl.searchParams.get('limit') ?? '', 10)
  const limit = Number.isFinite(limitParam)
    ? Math.min(200, Math.max(1, limitParam))
    : q
    ? 20
    : 60

  if (format !== 'grouped' && q.length < 1 && !hasLimit) {
    return NextResponse.json([])
  }

  const assets = await prisma.asset.findMany({
    where: {
      ...(q
        ? {
            OR: [
              { ticker: { contains: q.toUpperCase(), mode: 'insensitive' } },
              { assetName: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(validMarket ? { market: validMarket } : {}),
    },
    take: limit,
    orderBy: { ticker: 'asc' },
  })

  if (format === 'grouped') {
    let liveSuggestions: AssetPickerOption[] = []
    if (live && q.length >= 2) {
      try {
        const res = await fetch(
          `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`,
          {
            headers: { 'User-Agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(3500),
          }
        )
        if (res.ok) {
          const json = await res.json()
          const quotes = Array.isArray(json?.quotes) ? json.quotes : []
          liveSuggestions = quotes
            .map((quote: unknown) => normalizeYahooQuoteToOption(quote))
            .filter((opt: AssetPickerOption | null): opt is AssetPickerOption => opt !== null)
        }
      } catch {
        liveSuggestions = []
      }
    }

    return NextResponse.json({ assets, liveSuggestions })
  }

  return NextResponse.json(assets)
}

/**
 * POST /api/assets
 * Create a new asset (admin or system use).
 */
export async function POST(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = await req.json()
    const parsed = CreateAssetSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Invalid asset payload' },
        { status: 400 }
      )
    }

    const { ticker, assetName, assetType, market, exchange, currency } = parsed.data
    const normalizedTicker = ticker.toUpperCase()
    const defaultCurrency =
      currency || (market === 'US' || market === 'CRYPTO' ? 'USD' : 'THB')
    const role = (session.user as { role?: string }).role
    const isAdmin = role === 'admin' || role === 'superadmin'

    const asset = await prisma.asset.upsert({
      where: { ticker_market: { ticker: normalizedTicker, market } },
      update: isAdmin
        ? {
            assetName,
            ...(exchange !== undefined ? { exchange } : {}),
            ...(currency ? { currency } : {}),
          }
        : {},
      create: {
        ticker: normalizedTicker,
        assetName,
        assetType,
        market,
        exchange: exchange ?? null,
        currency: defaultCurrency,
      },
    })

    return NextResponse.json(asset, { status: 201 })
  } catch (error) {
    console.error('[assets POST]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
