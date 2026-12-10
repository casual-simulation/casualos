-- Unlock the table so that its schema can be changed.
ALTER TABLE "User" SET (schema_locked = false);

ALTER TABLE "User" ADD COLUMN "privo2ServiceId" STRING;
ALTER TABLE "User" ADD COLUMN "privo2GranterServiceId" STRING;
ALTER TABLE "User" ADD COLUMN "privo2ConsentId" STRING;
CREATE UNIQUE INDEX "User_privo2ServiceId_key" ON "User"("privo2ServiceId");

-- Lock the table again now that the schema change is complete.
ALTER TABLE "User" SET (schema_locked = true);
