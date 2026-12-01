BEGIN;
ALTER TABLE "Transaction"
  ADD COLUMN IF NOT EXISTS "dividendGrossAmount" DECIMAL(65,30),
  ADD COLUMN IF NOT EXISTS "dividendNetOnly" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS "brokerReference" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_accountId_assetId_brokerReference_key"
  ON "Transaction"("accountId", "assetId", "brokerReference");
COMMIT;
