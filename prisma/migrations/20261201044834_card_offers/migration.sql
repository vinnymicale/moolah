-- CreateEnum
CREATE TYPE "OfferSource" AS ENUM ('CHASE', 'AMEX', 'BOA', 'MANUAL');

-- CreateTable
CREATE TABLE "CardOffer" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "financialAccountId" TEXT,
    "source" "OfferSource" NOT NULL DEFAULT 'CHASE',
    "merchant" TEXT NOT NULL,
    "merchantKey" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "valuePercent" DECIMAL(6,3),
    "valueAmount" DECIMAL(14,2),
    "minSpend" DECIMAL(14,2),
    "expiresOn" TIMESTAMP(3),
    "cardLabel" TEXT NOT NULL,
    "matchedTxnCount" INTEGER NOT NULL DEFAULT 0,
    "matchedTxnTotal" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "lastSeenAt" TIMESTAMP(3),
    "relevanceScore" INTEGER NOT NULL DEFAULT 0,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "usedAt" TIMESTAMP(3),
    "firstImportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CardOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CardOffer_householdId_expiresOn_idx" ON "CardOffer"("householdId", "expiresOn");

-- CreateIndex
CREATE INDEX "CardOffer_householdId_relevanceScore_idx" ON "CardOffer"("householdId", "relevanceScore");

-- CreateIndex
CREATE UNIQUE INDEX "CardOffer_householdId_cardLabel_merchantKey_value_key" ON "CardOffer"("householdId", "cardLabel", "merchantKey", "value");

-- AddForeignKey
ALTER TABLE "CardOffer" ADD CONSTRAINT "CardOffer_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CardOffer" ADD CONSTRAINT "CardOffer_financialAccountId_fkey" FOREIGN KEY ("financialAccountId") REFERENCES "FinancialAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
