type AssetTransaction = {
  txnType: string
  txnDate: Date
  totalAmount: unknown
  asset: { currency: string; market: string }
}

export function buildAssetCashSnapshot(
  transactions: AssetTransaction[],
  market: string,
  currency: string,
  unrealizedPricePnL: number | null,
  now = new Date(),
) {
  // Stock detail P&L comes from the selected price. Avoid comparing cash to that
  // figure if the ticker's ledger includes another market or currency.
  if (transactions.some((tx) =>
    tx.asset.market !== market || tx.asset.currency.toUpperCase() !== currency.toUpperCase()
  )) return null

  const receipts = transactions.filter((tx) => tx.txnType === 'DIVIDEND' && tx.txnDate <= now)
  const totalReceived = receipts.length
    ? receipts.reduce((sum, tx) => sum + Number(tx.totalAmount), 0)
    : null

  const firstBuy = transactions.find((tx) => tx.txnType === 'BUY')?.txnDate
  const canCompareToOpenPosition = firstBuy && transactions.every((tx) =>
    tx.txnType !== 'SELL' && (tx.txnType !== 'BUY' || tx.txnDate <= now)
  ) && receipts.every((tx) => tx.txnDate >= firstBuy)

  const cashPlusPricePnL = totalReceived !== null && unrealizedPricePnL !== null && canCompareToOpenPosition
    ? unrealizedPricePnL + totalReceived
    : null
  return { totalReceived, receiptCount: receipts.length, cashPlusPricePnL }
}

export type AssetCashSnapshot = ReturnType<typeof buildAssetCashSnapshot>
