import { prisma } from '../prisma'
import { advisorFlags } from './advisor-rollout'

export async function dailyBriefPortfolioKey(userId: string) {
  const [accounts, transactions, edits, settings, policy, splits, preset] = await Promise.all([
    prisma.investmentAccount.findMany({
      where: { userId }, orderBy: { id: 'asc' }, select: { id: true, currency: true, cashBalance: true },
    }),
    prisma.transaction.aggregate({
      where: { userId }, _count: true, _max: { createdAt: true, id: true }, _sum: { quantity: true, totalAmount: true },
    }),
    prisma.transactionEditHistory.aggregate({
      where: { transaction: { userId } }, _count: true, _max: { editedAt: true, id: true },
    }),
    prisma.userSettings.findUnique({ where: { userId }, select: { baseCurrency: true, defaultRiskProfile: true } }),
    advisorFlags(userId).planning ? prisma.advisorPolicy.findFirst({
      where: { userId }, orderBy: { version: 'desc' }, select: { version: true },
    }) : null,
    prisma.assetSplit.findMany({
      where: { OR: [{ userId }, { userId: null, asset: { transactions: { some: { userId } } } }] },
      orderBy: { id: 'asc' }, select: { id: true, splitDate: true, numerator: true, denominator: true },
    }),
    prisma.investmentPreset.findFirst({
      where: { userId }, orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, riskProfile: true, targetAllocation: true, monthlyContribution: true, targetAmount: true },
    }),
  ])
  // Track portfolio changes without invalidating a morning brief on every market price tick.
  const input = new TextEncoder().encode(JSON.stringify([accounts, transactions, edits, settings, policy, splits, preset]))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

export function dailyBriefTag(key: string) {
  return `[daily-portfolio:${key}]`
}

export function dailyBriefSnapshotKey(snapshot: unknown) {
  if (snapshot && typeof snapshot === 'object' && 'portfolioKey' in snapshot && typeof snapshot.portfolioKey === 'string') {
    return snapshot.portfolioKey
  }
  return null
}

export type DailyBriefFreshness = 'current' | 'stale' | 'unverified' | 'historical'

export function dailyBriefFreshness(key: string | null, currentKey: string | null): DailyBriefFreshness {
  if (!currentKey) return 'historical'
  if (!key) return 'unverified'
  return key === currentKey ? 'current' : 'stale'
}

export function legacyDailyBriefKey(prompt: string) {
  return prompt.match(/^\s*\[daily-portfolio:([0-9a-f]{64})\]\s*$/m)?.[1] ?? null
}
