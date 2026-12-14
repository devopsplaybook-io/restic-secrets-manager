-- Login-code rotation-grace lookup (common-utils 2.17 LOGIN_CODES_DDL_*):
-- covers the `previousCodeHash` branch of the by-code-hash lookup and the
-- approve statement, which otherwise fall back to a table scan. Additive and
-- partial, so it is safe to re-run and needs no data backfill. Textually
-- identical to the SQLite migration.
CREATE INDEX IF NOT EXISTS "users_login_codes_previous_code_hash" ON "users_login_codes" ("previousCodeHash") WHERE "previousCodeHash" IS NOT NULL;
