-- AlterTable
ALTER TABLE "User" ADD COLUMN "isServiceAccount" BOOLEAN;
ALTER TABLE "User" ADD COLUMN "serviceAccountServiceId" TEXT;

-- AlterTable
ALTER TABLE "AuthSession" ADD COLUMN "serviceAccountKeyId" TEXT;
