-- Unlock the tables so that their schemas can be changed.
ALTER TABLE "User" SET (schema_locked = false);
ALTER TABLE "AuthSession" SET (schema_locked = false);

-- AlterTable
ALTER TABLE "User" ADD COLUMN "isServiceAccount" BOOL;
ALTER TABLE "User" ADD COLUMN "serviceAccountServiceId" STRING;

-- AlterTable
ALTER TABLE "AuthSession" ADD COLUMN "serviceAccountKeyId" STRING;

-- Lock the tables again now that the schema change is complete.
ALTER TABLE "User" SET (schema_locked = true);
ALTER TABLE "AuthSession" SET (schema_locked = true);
