# CLAUDE.md

General repository guidance (build, test, layout) is in @.github/copilot-instructions.md.

## Database migrations

Any change to `src/aux-server/aux-backend/schemas/auth.prisma` or any migration under `src/aux-server/aux-backend/schemas/migrations/` **must** follow @.github/instructions/prisma-migrations.instructions.md.

In short: production runs CockroachDB, where tables can be `schema_locked`. New tables are locked by default. Every CockroachDB migration must run `ALTER TABLE ... SET (schema_locked = false);` before changing a table's schema (including tables created earlier in the same migration, and tables referenced by new foreign keys). It must then run `ALTER TABLE ... SET (schema_locked = true);` afterwards. Otherwise `prisma migrate deploy` fails with P3018 / error code 57000.
