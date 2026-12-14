-- Unlock the table so that its schema can be changed.
ALTER TABLE "public"."CustomDomain" SET (schema_locked = false);

-- AlterTable
ALTER TABLE "public"."CustomDomain" ADD COLUMN     "consecutiveFailedChecks" INT4 NOT NULL DEFAULT 0;
ALTER TABLE "public"."CustomDomain" ADD COLUMN     "lastCheckedAt" TIMESTAMP(3);

-- Lock the table again now that the schema change is complete.
ALTER TABLE "public"."CustomDomain" SET (schema_locked = true);
