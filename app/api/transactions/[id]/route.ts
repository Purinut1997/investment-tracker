import { checkDividendDuplicate, dividendInput, dividendReceipt } from '@/lib/analytics/dividend-receipts'
import { LedgerRequestError } from '@/lib/analytics/ledger-request'
import { applyLedgerCash, isCoveredByConfirmedCash, latestConfirmedCash, withLedgerTransaction } from '@/lib/analytics/transaction-ledger'
/**
 * GET/PUT/DELETE /api/transactions/[id]
 * Get, update (with history snapshot), or delete a transaction.
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { invalidateUserHoldingsCache } from '@/lib/analytics/holdings'
import { getTransactionCashDelta, getTransactionNetAmount } from '@/lib/analytics/cash-ledger'

const UpdateSchema = z.object({
  txnDate: z.string().datetime({ offset: true }).optional(),
  txnType: z.enum(['BUY', 'SELL', 'DIVIDEND', 'DEPOSIT', 'WITHDRAW', 'FEE']).optional(),
  quantity: z.number().nonnegative().optional(),
  ...dividendInput,
  pricePerUnit: z.number().nonnegative().optional(),
  fee: z.number().nonnegative().optional(),
  taxWithheld: z.number().nonnegative().optional(),
  note: z.string().max(500).optional(),
})

async function getTransaction(id: string, userId: string) {
  return prisma.transaction.findFirst({
    where: { id, userId },
    include: {
      asset: { select: { ticker: true, assetName: true, assetType: true } },
      account: { select: { accountName: true, currency: true } },
    },
  })
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { id } = await params
  const txn = await getTransaction(id, session.user.id)
  if (!txn) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  return NextResponse.json(txn)
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = await req.json().catch(() => null)
    const parsed = UpdateSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }

    const { id } = await params
    const userId = session.user.id
    const updates = parsed.data
    const updated = await withLedgerTransaction(async tx => {
      const existing = await tx.transaction.findFirst({ where: { id, userId } })
      if (!existing) return null
      const type = updates.txnType ?? existing.txnType
      const quantity = updates.quantity ?? Number(existing.quantity)
      const pricePerUnit = updates.pricePerUnit ?? Number(existing.pricePerUnit)
      const fee = updates.fee ?? Number(existing.fee)
      const taxWithheld = updates.taxWithheld ?? Number(existing.taxWithheld)
      const amountChanged = type !== existing.txnType || quantity !== Number(existing.quantity) ||
        pricePerUnit !== Number(existing.pricePerUnit) || fee !== Number(existing.fee) ||
        taxWithheld !== Number(existing.taxWithheld) ||
        updates.dividendGrossAmount !== undefined || updates.dividendNetAmount !== undefined
      if (type !== 'DIVIDEND' && quantity <= 0) {
        throw new LedgerRequestError('กรุณาระบุจำนวนมากกว่า 0', 400)
      }
      const dividend = type === 'DIVIDEND' && (amountChanged || updates.brokerReference !== undefined || updates.txnDate)
        ? dividendReceipt({
          quantity, pricePerUnit, fee, taxWithheld,
          dividendGrossAmount: updates.dividendGrossAmount ??
            (updates.dividendNetAmount === undefined && existing.dividendGrossAmount !== null ? Number(existing.dividendGrossAmount) : undefined),
          dividendNetAmount: updates.dividendNetAmount ??
            (existing.dividendNetOnly && updates.dividendGrossAmount === undefined && !(quantity > 0 && pricePerUnit > 0)
              ? Number(existing.totalAmount) : undefined),
          brokerReference: updates.brokerReference ?? existing.brokerReference ?? undefined,
        }) : null
      const newTotal = amountChanged ? dividend?.totalAmount ?? getTransactionNetAmount(type, quantity, pricePerUnit, fee, taxWithheld)
        : Number(existing.totalAmount)
      const oldDelta = existing.cashDeltaApplied
      const newDate = updates.txnDate ? new Date(updates.txnDate) : existing.txnDate
      if (dividend && (+newDate !== +existing.txnDate || newTotal !== Number(existing.totalAmount) ||
          dividend.brokerReference !== existing.brokerReference || type !== existing.txnType)) {
        const asset = await tx.asset.findUniqueOrThrow({ where: { id: existing.assetId } })
        await checkDividendDuplicate(tx, {
          asset, accountId: existing.accountId, txnDate: newDate,
          receipt: dividend, excludeId: existing.id, allowPotentialDuplicate: updates.allowPotentialDuplicate,
        })
      }
      const coveredByCashSnapshot = +newDate !== +existing.txnDate && existing.cashSyncEnabled &&
        isCoveredByConfirmedCash(await latestConfirmedCash(tx, existing.accountId), newDate)
      const nextDelta = coveredByCashSnapshot ? 0 : !amountChanged || oldDelta === null ? oldDelta
        : existing.cashSyncEnabled ? getTransactionCashDelta(type, newTotal) : 0
      if (oldDelta !== null && nextDelta !== null) await applyLedgerCash(tx, existing.accountId, oldDelta.negated().plus(nextDelta))
      // Snapshot before edit
      await tx.transactionEditHistory.create({
        data: {
          transactionId: existing.id,
          editedByUserId: session.user.id,
          previousValues: {
            txnDate: existing.txnDate,
            txnType: existing.txnType,
            quantity: existing.quantity.toString(),
            pricePerUnit: existing.pricePerUnit.toString(),
            fee: existing.fee.toString(),
            taxWithheld: existing.taxWithheld.toString(),
            totalAmount: existing.totalAmount.toString(),
            note: existing.note,
            dividendGrossAmount: existing.dividendGrossAmount?.toString() ?? null,
            dividendNetOnly: existing.dividendNetOnly,
            brokerReference: existing.brokerReference,
          },
        },
      })

      const row = await tx.transaction.update({
        where: { id },
        data: {
          ...(updates.txnDate && { txnDate: new Date(updates.txnDate) }),
          ...(updates.txnType && { txnType: updates.txnType }),
          ...(updates.quantity !== undefined && { quantity: updates.quantity }),
          ...(updates.pricePerUnit !== undefined && { pricePerUnit: updates.pricePerUnit }),
          ...(updates.fee !== undefined && { fee: updates.fee }),
          ...(updates.taxWithheld !== undefined && { taxWithheld: updates.taxWithheld }),
          ...(updates.note !== undefined && { note: updates.note }),
          ...(dividend ?? {}),
          ...(type !== 'DIVIDEND' && { dividendGrossAmount: null, dividendNetOnly: false, brokerReference: null }),
          totalAmount: newTotal,
          cashDeltaApplied: nextDelta,
          ...(coveredByCashSnapshot && { cashSyncEnabled: false }),
        },
      })

      return { ...row, unverifiedCashCount: amountChanged && oldDelta === null ? 1 : 0 }
    })
    if (!updated) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    invalidateUserHoldingsCache(session.user.id)

    return NextResponse.json(updated)
  } catch (error) {
    if (error instanceof LedgerRequestError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status })
    console.error('[transactions PUT]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth()
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { id } = await params
  const userId = session.user.id
  try {
    const deleted = await withLedgerTransaction(async tx => {
      const existing = await tx.transaction.findFirst({ where: { id, userId } })
      if (!existing) return null
      await tx.transaction.delete({ where: { id } })
      if (existing.cashDeltaApplied) await applyLedgerCash(tx, existing.accountId, existing.cashDeltaApplied.negated())
      return { success: true, unverifiedCashCount: existing.cashDeltaApplied === null ? 1 : 0 }
    })
    if (!deleted) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    invalidateUserHoldingsCache(userId)
    return NextResponse.json(deleted)
  } catch (error) {
    console.error('[transactions DELETE]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
