---
applyTo: 'src/aux-server/aux-backend/schemas/**'
description: Rules for writing Prisma migrations that apply cleanly to CockroachDB (schema_locked tables).
---

# Prisma migrations (CockroachDB)

The main schema is `src/aux-server/aux-backend/schemas/auth.prisma` (provider `cockroachdb`) and its migrations live in `src/aux-server/aux-backend/schemas/migrations/`. There is a parallel SQLite schema (`schemas/sqlite/auth.sqlite.prisma`) with its own migrations in `schemas/sqlite/migrations/`.

## Rule: always unlock tables before changing their schema

CockroachDB can mark a table with `schema_locked = true`. Recent CockroachDB versions **create every new table locked by default**, and operators also lock tables on purpose because it speeds up changefeeds. Most schema changes on a locked table fail, and Prisma stops with:

```
Error: P3018 ... Database error code: 57000
ERROR: this schema change is disallowed because table "X" is locked and this operation cannot automatically unlock the table
```

Never assume a table is unlocked. In every CockroachDB migration (`schemas/migrations/**/migration.sql`):

1. **Before the first DDL statement that touches a table**, add:
    ```sql
    -- Unlock the table so that its schema can be changed.
    ALTER TABLE "public"."<Table>" SET (schema_locked = false);
    ```
2. **After the last DDL statement for that table**, add:
    ```sql
    -- Lock the table again now that the schema change is complete.
    ALTER TABLE "public"."<Table>" SET (schema_locked = true);
    ```
3. Do this for **every** table the migration changes, including:
    - `ALTER TABLE ... ADD / DROP / ALTER / RENAME COLUMN`
    - `ALTER TABLE ... ADD / DROP CONSTRAINT` (including foreign keys)
    - `ALTER TABLE ... ALTER PRIMARY KEY`, `ALTER TABLE ... RENAME TO`
    - `CREATE INDEX`, `CREATE UNIQUE INDEX`, `DROP INDEX`, `ALTER INDEX`
    - `DROP TABLE`
4. **Tables created in the same migration count too.** A new table starts locked, so Prisma's usual output (`CREATE TABLE`, then `CREATE INDEX`, then `ALTER TABLE ... ADD CONSTRAINT ... FOREIGN KEY`) fails right after the `CREATE TABLE`. Put the unlock statement directly after the `CREATE TABLE` statement and the lock statement after the table's last index or constraint.
5. **Foreign keys also change the referenced table.** When adding or dropping a foreign key, unlock and relock the referenced table (for example `"public"."User"` or `"public"."Record"`) as well as the table that owns the constraint. When dropping a table that other tables reference, unlock those tables too.
6. Plain DML (`INSERT`, `UPDATE`, `DELETE`) does not need an unlock, but it may sit between the unlock and lock statements (see the example).
7. Each table gets one unlock and one lock per migration. Group a table's DDL between them instead of unlocking and relocking it repeatedly.
8. Use the same quoted, schema-qualified name Prisma uses in the rest of the file (`"public"."SharedPermission"`, or `"User"` if the file uses unqualified names).

Do **not** add `schema_locked` statements to the SQLite migrations in `schemas/sqlite/migrations/`, because SQLite has no such setting.

### Example

The existing migration `schemas/migrations/20261013120000_shared_permission_sets/migration.sql` follows this pattern:

```sql
-- Unlock the table so that its schema can be changed.
ALTER TABLE "public"."SharedPermission" SET (schema_locked = false);

-- AlterTable
ALTER TABLE "public"."SharedPermission" ADD COLUMN "permissions" JSONB;

-- Migrate data
UPDATE "public"."SharedPermission" SET "permissions" = jsonb_build_array("permission");

-- AlterTable
ALTER TABLE "public"."SharedPermission" ALTER COLUMN "permissions" SET NOT NULL;
ALTER TABLE "public"."SharedPermission" DROP COLUMN "permission";

-- Lock the table again now that the schema change is complete.
ALTER TABLE "public"."SharedPermission" SET (schema_locked = true);
```

New table with foreign keys:

```sql
-- CreateTable
CREATE TABLE "public"."Widget" (
    "id" UUID NOT NULL,
    "userId" STRING NOT NULL,
    CONSTRAINT "Widget_pkey" PRIMARY KEY ("id")
);

-- New tables are created locked. Unlock this table and the referenced table.
ALTER TABLE "public"."Widget" SET (schema_locked = false);
ALTER TABLE "public"."User" SET (schema_locked = false);

-- CreateIndex
CREATE INDEX "Widget_userId_idx" ON "public"."Widget"("userId");

-- AddForeignKey
ALTER TABLE "public"."Widget" ADD CONSTRAINT "Widget_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Lock the tables again now that the schema change is complete.
ALTER TABLE "public"."Widget" SET (schema_locked = true);
ALTER TABLE "public"."User" SET (schema_locked = true);
```

## Other migration rules

-   Never edit a migration that has already been merged or deployed. Prisma records a checksum for each applied migration, so add a new migration instead.
-   After generating a migration with `prisma migrate dev` / `prisma migrate diff`, always open the generated `migration.sql` and add the unlock and lock statements by hand. Prisma does not add them.
-   Name migration folders `YYYYMMDDHHMMSS_snake_case_description`, using a timestamp later than every existing migration.
-   When you change `auth.prisma`, make the matching change in `sqlite/auth.sqlite.prisma` and add a SQLite migration with the same folder name.
-   Before finishing, review every DDL statement in the new CockroachDB migration and confirm that its table (and any referenced table) is unlocked before it and relocked after it.
