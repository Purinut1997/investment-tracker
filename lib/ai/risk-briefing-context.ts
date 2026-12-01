import type { Prisma } from '@prisma/client'
import type { HoldingItem } from '../analytics/holdings'
import { getBangkokDateKey } from '../analytics/stock-daily-advisor'
import type { UserInvestmentMemory } from './outcome-evaluator'
import type { PositionLimit } from './portfolio-position-limit'

export const riskBriefingPresetFields = {
  id: true, presetName: true, riskProfile: true, targetAllocation: true,
  targetAmount: true, monthlyContribution: true, isDefault: true,
} satisfies Prisma.InvestmentPresetSelect

export async function riskBriefingContextTag({ baseCurrency, holdings, totalCash, valuationIssues, memory, limit, preset }: {
  baseCurrency: string
  holdings: HoldingItem[]
  totalCash: number
  valuationIssues: string[]
  memory: UserInvestmentMemory
  limit: PositionLimit
  preset: Prisma.InvestmentPresetGetPayload<{ select: typeof riskBriefingPresetFields }> | null
}) {
  const positions = holdings.map(holding => [holding.assetId, holding.quantity, holding.totalCost, holding.currentValueBase])
    .sort(([idA], [idB]) => String(idA).localeCompare(String(idB)))
  const snapshot = JSON.stringify({
    baseCurrency, positions, totalCash, memory, limit,
    preset: preset && [preset.id, preset.presetName, preset.riskProfile, preset.targetAmount, preset.monthlyContribution,
      preset.isDefault, Object.entries(preset.targetAllocation as Record<string, unknown> ?? {}).sort(([a], [b]) => a.localeCompare(b))],
    valuationIssues: [...valuationIssues].sort(),
  })
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot))
  const key = Array.from(new Uint8Array(digest, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('')
  return `[risk-sentinel:v1:${getBangkokDateKey()}:${key}]`
}

export function isRiskBriefingAlert(detail: Prisma.JsonValue) {
  return detail !== null && typeof detail === 'object' && !Array.isArray(detail) && 'overallRiskLevel' in detail
}

export function matchesRiskBriefingAlert(detail: Prisma.JsonValue, contextTag: string) {
  return detail !== null && typeof detail === 'object' && !Array.isArray(detail) && detail.contextTag === contextTag
}
