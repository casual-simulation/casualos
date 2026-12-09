-- AlterTable
ALTER TABLE "User" ADD COLUMN "isServiceAccount" BOOL;
ALTER TABLE "User" ADD COLUMN "serviceAccountServiceId" STRING;

-- AlterTable
ALTER TABLE "AuthSession" ADD COLUMN "serviceAccountKeyId" STRING;
