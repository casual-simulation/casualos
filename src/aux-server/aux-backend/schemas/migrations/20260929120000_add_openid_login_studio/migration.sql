-- Unlock the tables so that their schemas can be changed.
ALTER TABLE "public"."OpenIDLoginRequest" SET (schema_locked = false);
ALTER TABLE "public"."OpenIdIdentity" SET (schema_locked = false);

-- AlterTable
ALTER TABLE "public"."OpenIDLoginRequest" ADD COLUMN     "loginStudioId" STRING;

-- AlterTable
ALTER TABLE "public"."OpenIdIdentity" ADD COLUMN     "id" UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE "public"."OpenIdIdentity" ADD COLUMN     "loginStudioId" STRING;

-- AlterPrimaryKey
ALTER TABLE "public"."OpenIdIdentity" ALTER PRIMARY KEY USING COLUMNS ("id");

-- CreateIndex
CREATE UNIQUE INDEX "OpenIdIdentity_provider_subject_loginStudioId_key" ON "public"."OpenIdIdentity"("provider", "subject", "loginStudioId");

-- Lock the tables again now that the schema change is complete.
ALTER TABLE "public"."OpenIDLoginRequest" SET (schema_locked = true);
ALTER TABLE "public"."OpenIdIdentity" SET (schema_locked = true);
