-- Unlock the table so that its schema can be changed.
ALTER TABLE "public"."Studio" SET (schema_locked = false);

-- AlterTable
ALTER TABLE "public"."Studio" ADD COLUMN     "emailServerConfig" JSONB;

-- Lock the table again now that the schema change is complete.
ALTER TABLE "public"."Studio" SET (schema_locked = true);
