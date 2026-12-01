import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/auth'
import { GRAMS_PER_TROY_OZ } from '@/lib/market-data/gold'
import { fetchGoldMarketData } from '@/lib/market-data/gold-quote'

export async function GET(req: NextRequest) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const forceRefresh = req.nextUrl.searchParams.get('refresh') === 'true'

  try {
    const { xau, xauUsdPerOz, goldObservedAt, usdThbRate, thai965ThbPerBaht } = await fetchGoldMarketData(forceRefresh)

    return NextResponse.json({
      xauUsdPerOz,
      changePercent: xau?.changePercent ?? 0,
      usdThbRate,
      thai965ThbPerBaht,
      gramsPerOz: GRAMS_PER_TROY_OZ,
      provider: xauUsdPerOz === null ? null : xau?.provider,
      updatedAt: goldObservedAt,
    })
  } catch (error: any) {
    console.error('[GET /api/market-data/gold error]', error)
    return NextResponse.json(
      { error: error.message || 'Failed to load live gold price' },
      { status: 500 }
    )
  }
}
