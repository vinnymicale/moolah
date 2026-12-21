-- AlterTable
ALTER TABLE "User" ADD COLUMN     "sessionVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "editedFields" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "PlaidItem" ADD COLUMN     "lastAttemptAt" TIMESTAMP(3),
ADD COLUMN     "errorCode" TEXT;

-- Keep the retry schedule where it was.
UPDATE "PlaidItem" SET "lastAttemptAt" = "lastSyncedAt";

-- AlterTable
ALTER TABLE "RuleRunChange" ADD COLUMN     "newDescription" TEXT,
ADD COLUMN     "newCategoryId" TEXT,
ADD COLUMN     "createdSplitIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
