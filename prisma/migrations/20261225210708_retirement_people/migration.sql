-- CreateEnum
CREATE TYPE "RetirementAccountKind" AS ENUM ('K401', 'K403B', 'K457B', 'TSP', 'K401A', 'SEP_IRA', 'SIMPLE_IRA', 'TRADITIONAL_IRA', 'ROTH_IRA', 'HSA', 'BROKERAGE', 'CASH', 'OTHER');

-- AlterTable
ALTER TABLE "RetirementPlan" ADD COLUMN     "annualSpending" DECIMAL(14,2),
ADD COLUMN     "convertedAt" TIMESTAMP(3),
ADD COLUMN     "healthcareGrowth" DECIMAL(6,3) NOT NULL DEFAULT 1.5,
ADD COLUMN     "partnerCoverage" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "planToAge" INTEGER NOT NULL DEFAULT 95,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "ssCutPercent" DECIMAL(6,3) NOT NULL DEFAULT 0,
ADD COLUMN     "ssCutStartYear" INTEGER NOT NULL DEFAULT 2033,
ADD COLUMN     "taxAllowancePercent" DECIMAL(6,3) NOT NULL DEFAULT 10,
ADD COLUMN     "volatility" DECIMAL(6,3) NOT NULL DEFAULT 12,
ALTER COLUMN "birthYear" DROP NOT NULL;

-- CreateTable
CREATE TABLE "RetirementPerson" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "userId" TEXT,
    "name" TEXT NOT NULL,
    "birthYear" INTEGER NOT NULL,
    "retireAge" INTEGER NOT NULL DEFAULT 65,
    "salary" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "salaryGrowthRate" DECIMAL(6,3) NOT NULL DEFAULT 0,
    "ssMonthlyAtFra" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "ssStopWorkAge" INTEGER,
    "ssStopWorkMonthly" DECIMAL(14,2),
    "claimAge" INTEGER NOT NULL DEFAULT 67,
    "healthcarePre65" DECIMAL(14,2) NOT NULL DEFAULT 18000,
    "healthcareFrom65" DECIMAL(14,2) NOT NULL DEFAULT 7500,
    "hsaFamily" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetirementPerson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetirementAccountSettings" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "financialAccountId" TEXT NOT NULL,
    "personId" TEXT,
    "included" BOOLEAN NOT NULL,
    "kind" "RetirementAccountKind" NOT NULL,
    "isRoth" BOOLEAN NOT NULL DEFAULT false,
    "governmental" BOOLEAN NOT NULL DEFAULT true,
    "rothContributions" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetirementAccountSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetirementItem" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "personId" TEXT,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "annualAmount" DECIMAL(14,2) NOT NULL,
    "start" JSONB NOT NULL,
    "end" JSONB NOT NULL,
    "inflationLinked" BOOLEAN NOT NULL DEFAULT true,
    "affectsSavings" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetirementItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RetirementScenario" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "overrides" JSONB NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RetirementScenario_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RetirementPerson_userId_key" ON "RetirementPerson"("userId");

-- CreateIndex
CREATE INDEX "RetirementPerson_householdId_idx" ON "RetirementPerson"("householdId");

-- CreateIndex
CREATE UNIQUE INDEX "RetirementAccountSettings_financialAccountId_key" ON "RetirementAccountSettings"("financialAccountId");

-- CreateIndex
CREATE INDEX "RetirementAccountSettings_householdId_idx" ON "RetirementAccountSettings"("householdId");

-- CreateIndex
CREATE INDEX "RetirementAccountSettings_personId_idx" ON "RetirementAccountSettings"("personId");

-- CreateIndex
CREATE INDEX "RetirementItem_householdId_idx" ON "RetirementItem"("householdId");

-- CreateIndex
CREATE INDEX "RetirementItem_personId_idx" ON "RetirementItem"("personId");

-- CreateIndex
CREATE UNIQUE INDEX "RetirementScenario_householdId_name_key" ON "RetirementScenario"("householdId", "name");

-- AddForeignKey
ALTER TABLE "RetirementPerson" ADD CONSTRAINT "RetirementPerson_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetirementPerson" ADD CONSTRAINT "RetirementPerson_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetirementAccountSettings" ADD CONSTRAINT "RetirementAccountSettings_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetirementAccountSettings" ADD CONSTRAINT "RetirementAccountSettings_financialAccountId_fkey" FOREIGN KEY ("financialAccountId") REFERENCES "FinancialAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetirementAccountSettings" ADD CONSTRAINT "RetirementAccountSettings_personId_fkey" FOREIGN KEY ("personId") REFERENCES "RetirementPerson"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetirementItem" ADD CONSTRAINT "RetirementItem_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetirementItem" ADD CONSTRAINT "RetirementItem_personId_fkey" FOREIGN KEY ("personId") REFERENCES "RetirementPerson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetirementScenario" ADD CONSTRAINT "RetirementScenario_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RetirementScenario" ADD CONSTRAINT "RetirementScenario_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
