# Step 07 notes

Live URL: https://learn-mcp-step-07.sajidahaider889.workers.dev/mcp

## What is in place

- `TENANCY.md`: the isolation-model comparison, the decision and the invitation limit.
- `src/tenant.ts`: `TenantContext` now has `tier` and `dbBinding`; helpers `tenantKey()`, `tenantObjectName()`, `createEnvelope()` and `parseEnvelope()` for every later step.
- `src/db.ts`: `connectionStringFor()` is the tenant router (shared Hyperdrive or the enterprise company's own); it never falls back to shared.
- `src/company.ts`, `src/company-tools.ts`: `list_my_companies`, `get_company_settings`, `update_company_settings` (admin only, KV cache), `invite_member`, `remove_member` (admin only). `/accept-invitation` page in `src/index.ts`.
- `migrations/0002_tenancy.sql` (D1 `tenants` table) and `db/migrations/007_company_settings.sql` (Neon, row-level security).
- `npm run migrate:all` migrates `PROD_DATABASE_URL` and every `ENTERPRISE_DATABASE_URL_*` with the same numbered migrations.
- `test/tenancy/`: the cross-tenant suite (25 tests with the unit tests).

## Changes to step 6 tests

Two catalog queries in `test/index.test.ts` errored on a fresh Postgres (`proowner = CURRENT_USER` compared an oid with a name, and the view check also listed `pg_catalog` views). Both are fixed in this step's copy.

## Deploy steps status

1. **Neon `step-07` branch (`PROD_DATABASE_URL`):** ✅ migrations `001`–`007` applied; all 11 tables (10 business + `company_settings`) have `ENABLE` + `FORCE ROW LEVEL SECURITY`; `learn_mcp_step06_connector` has `rolbypassrls = false` and `has_pw = true`; `demo` orders exist.
2. **D1 (`learn-mcp-step-07-auth`):** ✅ created (`30515a27-fed4-4a09-8cb8-875427bea29d`), wired in `cloudflare.config.ts`, migrations `0001_better_auth.sql` and `0002_tenancy.sql` applied.
3. **KV (`learn-mcp-step-07-settings`):** ✅ created (`6517a1b6825d4f38b6082417df564e28`), wired as `SETTINGS_KV_ID` in `cloudflare.config.ts`.
4. **Hyperdrive (`learn-mcp-step-07`):** ✅ created (`b864a09cb13c458284e6c0e97bdf65c7`) against `ep-snowy-hill-b6warnzf-pooler.c-2.sa-east-1.aws.neon.tech` as `learn_mcp_step06_connector` with `caching.disabled = true`, wired in `cloudflare.config.ts`, and `hyperdrive.json` deleted.
5. **Deploy:** ✅ deployed `learn-mcp-step-07` (Version ID `29df074c-a7ed-40fa-8b51-1df41add906a`) with bindings `AUTH_DB`, `SETTINGS_KV`, `HYPERDRIVE`, `BETTER_AUTH_URL`, and secret `BETTER_AUTH_SECRET`. Live check verified (`POST /mcp` → `401`, `/login` → `200`, RFC 9728 protected resource & OAuth authorization server metadata with CIMD enabled).
6. **Cross-tenant tests (`test/tenancy/`):** ✅ all **25/25 passed** against `TEST_DATABASE_URL` (`ep-gentle-darkness-b6rzpmd6-pooler...`): `unit.test.ts` **8/8 passed**, `tenancy.test.ts` **16/17 passed** initially, then `a query with its WHERE clause removed is still blocked by row-level security` passed after granting `learn_mcp_step06_connector` to `neondb_owner` with `SET TRUE` (Neon gave `admin_option: true, set_option: false`).

## Client Verification

Organization display names were updated in D1 for clarity (`org_9d8b3dc6856a4f6d` → `Sajida Alpha`, `org_ae7b42dedddc4411` → `Beta Mart Co`) after confirming both Gmail accounts already had separate org IDs and Neon RLS isolated all rows.

- **ChatGPT (`chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`):**
  - `chatgpt.png` (**Sajida Alpha**): `list_my_companies` (`Sajida Alpha`, `admin`), first 5 order lines (`#1120` Lahore Mart, `#1119` Karachi Foods), `update_company_settings` (`USD`, fiscal year start `1`, threshold `5000`), and cross-company `create_order(customerId: 777, productId: 10)` refused with `Customer not found.`.
  - `chatgpt-2.png` (**Beta Mart Co**, `raza. haider`): cross-company `create_order(customerId: 1, productId: 1)` refused with `Customer not found.`.
  - `chatgpt-3.png` (**Beta Mart Co**): `list_my_companies` (`Beta Mart Co`, `Admin`), `update_company_settings` reset to `PKR` / month `7` / threshold `0`, verified via `get_company_settings`, and `list_orders` showing only `Beta Mart` orders (`#5001`–`#5003`, total `PKR 14,000`).
- **Claude (`claude.png`, `claude-2.png`):**
  - `claude.png` (**Sajida Alpha**): `list_my_companies` (`Sajida Alpha`, `admin`), `get_company_settings` (`USD`, January, `5,000`), and `list_orders` showing only Company A orders (`#1120`–`#1105`, zero `Beta Mart` rows).
  - `claude-2.png` (**Beta Mart Co**, `raza`): `list_my_companies` (`Beta Mart Co`, `admin`), `update_company_settings` (`PKR`, July, `0`), verified via `get_company_settings`, and `list_orders` showing only the 3 `Beta Mart` orders (`#5001`–`#5003`, total `PKR 14,000`).

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** I learned how to design multi-tenant architecture with one tenant context (`{ orgId, userId, role, tier, dbBinding }`) resolved from D1 on every request, route shared-tier companies through Hyperdrive with forced RLS and enterprise companies through their own dedicated Hyperdrive binding without falling back, isolate cache keys and object names with `tenantKey()` / `tenantObjectName()` / `TenantEnvelope`, and protect company settings and membership tools (`list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member`) with admin checks and immediate revocation.
- **What was hard and how I got past it:** A full `C:` drive caused `cf`'s `default.json` config to truncate to `0 bytes`, Windows PowerShell 5.1 stripped JSON quotes when running `cf hyperdrive create --body`, the copied Step 06 test branch failed authentication, Neon's `neondb_owner` lacked `set_option` for `SET LOCAL ROLE learn_mcp_step06_connector` on the fresh test branch, and Hyperdrive returned `[2013]` until the connector role password was reset directly on the `step-07` branch. Clearing temp/cache space, invoking `cf` via Node's `spawnSync`, using a fresh throwaway test branch with `GRANT ... WITH SET TRUE`, and syncing the connector password directly against `PROD_DATABASE_URL` got all 25/25 tenancy tests passing and `learn-mcp-step-07` deployed live.
- **What I will learn next on my own:** Before Step 08, I will answer the 15 practice questions without AI, test two users in separate companies on Claude and ChatGPT, and explore Better Auth's per-company SSO plugin and pgvector retrieval with row-level security.
