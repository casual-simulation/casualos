-- Unlock the table so that its schema can be changed.
ALTER TABLE "public"."OpenIDLoginRequest" SET (schema_locked = false);

-- AlterTable
ALTER TABLE "public"."OpenIDLoginRequest" ADD COLUMN "nonce" STRING;

-- Lock the table again now that the schema change is complete.
ALTER TABLE "public"."OpenIDLoginRequest" SET (schema_locked = true);
