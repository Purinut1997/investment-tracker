import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

export const dateOnlyCashSlip = 'อัปเดตจากภาพถ่ายสลิปเงินสด'
export const timedCashSlip = 'อัปเดตจากภาพถ่ายสลิปเงินสด (มีเวลาในสลิป)'
export const cashAdjustment = 'ปรับยอดเงินสด (adjust)'

export async function latestConfirmedCash(tx: Prisma.TransactionClient, accountId: string) {
  return tx.cashBalance.findFirst({
    where: { accountId, OR: [
      { note: { in: [dateOnlyCashSlip, timedCashSlip] } },
      { note: cashAdjustment }, { note: { startsWith: cashAdjustment + ' · ' } },
    ] },
    orderBy: { balanceDate: 'desc' },
    select: { balanceDate: true, note: true },
  })
}

export function isCoveredByConfirmedCash(confirmed: Awaited<ReturnType<typeof latestConfirmedCash>>, txnDate: Date) {
  if (!confirmed) return false
  if (confirmed.note === dateOnlyCashSlip || (confirmed.note === cashAdjustment && +confirmed.balanceDate % 86_400_000 === 0)) {
    // The date-only key is stored at midnight UTC. Compare with the end of the Bangkok day.
    return +txnDate < +confirmed.balanceDate + 17 * 60 * 60 * 1000
  }
  return txnDate <= confirmed.balanceDate
}

export async function withLedgerTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 })
    } catch (error) {
      if (attempt < 2 && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') continue
      throw error
    }
  }
}

export async function applyLedgerCash(tx: Prisma.TransactionClient, accountId: string, delta: Prisma.Decimal | number) {
  if (!new Prisma.Decimal(delta).isZero()) {
    await tx.investmentAccount.update({ where: { id: accountId }, data: { cashBalance: { increment: delta } } })
  }
}

// A confirmed broker balance replaces the contribution of earlier transactions to that balance.
export async function reconcileLedgerCash(tx: Prisma.TransactionClient, accountId: string) {
  await tx.transaction.updateMany({
    where: { accountId, OR: [{ cashSyncEnabled: true }, { cashDeltaApplied: null }] },
    data: { cashDeltaApplied: 0, cashSyncEnabled: false },
  })
}
