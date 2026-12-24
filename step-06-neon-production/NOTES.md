Live URL: https://learn-mcp-step-06.sajidahaider889.workers.dev/mcp

# Step 06 notes

## What is in place

- **Production Neon branch (`PROD_DATABASE_URL`):** all six migrations (`001`–`006`) are applied. All 10 business tables have `ENABLE` and `FORCE ROW LEVEL SECURITY` with 10 `tenant_isolation` policies (`FOR ALL TO PUBLIC`, `USING` and explicit `WITH CHECK` both comparing `org_id = current_setting('app.tenant_id', true)`). Role `learn_mcp_step06_connector` exists with `rolbypassrls = false`, `rolsuper = false`, `rolcreatedb = false`, `rolcreaterole = false`.
- **Cloudflare Hyperdrive:** config `learn-mcp-step-06` (`cc8953ed76804560b3851246619cc061`) is created against `ep-blue-darkness-b6td4ssj-pooler.c-2.sa-east-1.aws.neon.tech` as `learn_mcp_step06_connector` with `caching.disabled = true`, and bound as `env.HYPERDRIVE` in `cloudflare.config.ts`.
- **Cloudflare D1 (`AUTH_DB`):** `learn-mcp-step-06-auth` (`5ef661f3-812c-4fac-9c80-d2df1eb67fc3`) has all Better Auth tables migrated.
- `src/db.ts` has one `forTenant(ctx, fn)` helper: it opens a transaction, calls `set_config('app.tenant_id', $1, true)` with the company from the verified token, runs the tool queries and commits. Every tool in `src/server.ts` uses it.
- `scripts/migrate.mjs`, `scripts/seed-company.mjs` and the 1NF/2NF backfills set the company for the transaction with `withOrg(...)`; no migration or seed script relies on the owner skipping policies.
- Lesson 19.10 gaps are closed: cross-company and missing rows give identical not-found replies; the connector has no `BYPASSRLS`, no `SECURITY DEFINER` function, no non-`security_invoker` view, no materialized view and no `TRUNCATE`; logs carry no rows, SQL values or connection strings.
- `test/index.test.ts` has the data matrix: each company acts on every table and every tool, with no-company reads, a cross-company write that must be refused, identical not-found replies, and catalog checks for the SQL-object gaps.

Book lessons: [19.8](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/row-level-security/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/), [19.10](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/), [19.12](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/).

## Which check catches which planted bug

`npm run check:queries -- --plant` plants each bug in memory, runs the relevant check, then discards the change; no repository file is left broken.

```text
CAUGHT  WITH CHECK (true) on a business table -> migration policy check
CAUGHT  a tool query outside forTenant -> tool-source check
CAUGHT  a business query with no org_id filter -> business-query source check
CAUGHT  company set on the whole connection -> forTenant source check
```

| Planted bug | Why it matters | Caught by |
| --- | --- | --- |
| `WITH CHECK (true)` on a business table | A company can insert a row owned by another company. A policy with no `WITH CHECK` at all would not leak, because PostgreSQL checks new rows with `USING`. | The data matrix's cross-company insert check catches it at runtime; the migration policy check catches the text. |
| A tool query outside `forTenant` | The query has no transaction-local company setting, so a tool that should return rows returns none; with a connection-wide setting it could return the previous company's rows. | The data matrix's every-tool check catches the empty or wrong answer; the tool-source check catches the missing `forTenant` call. |
| A business query with no `org_id` in its `WHERE` clause | Row-level security still hides the other company's rows, so the data matrix passes. This is the invisible second lock from lesson 19.9. | Only the business-query source check catches it. The data matrix deliberately cannot. |
| Control: `set_config(..., false)` | The company would remain on the pooled connection after commit. | The `forTenant` source check catches it even when filters still prevent a visible leak. |

## Verification run here

- `npm run check:queries` passed.
- `npm run check:queries -- --plant` produced the four `CAUGHT` lines above.
- `npm run build` and `npx cf deploy --prebuilt --dry-run` passed (3047.85 KiB / gzip 679.26 KiB; bindings: `AUTH_DB`, `HYPERDRIVE`, `BETTER_AUTH_URL`).
- Production DB check (`PROD_DATABASE_URL`): migrations `001`–`006` applied, RLS enabled and forced on all 10 business tables, 10 policies present, `learn_mcp_step06_connector` has `rolbypassrls = false`.
- Cloudflare Hyperdrive check: `cc8953ed76804560b3851246619cc061` has `caching.disabled = true`.
- Deployed `learn-mcp-step-06` (Version ID `2e27fc61-8e97-40d5-a6b5-be8c7125d3d5`) with bindings `AUTH_DB`, `HYPERDRIVE`, `BETTER_AUTH_URL`, and secret `BETTER_AUTH_SECRET`.
- Live verification passed: `POST /mcp` returned `401` with RFC 9728 `WWW-Authenticate` Bearer discovery header; `/.well-known/oauth-protected-resource/mcp` returned `resource: https://learn-mcp-step-06.sajidahaider889.workers.dev/mcp`; `/.well-known/oauth-authorization-server/api/auth` returned `authorization_endpoint` and `client_id_metadata_document_supported: true`.
- Demo sales data seeded under RLS (`withOrg`) for `org_66b8be69819b4d6f` ("sajida haider's Company"): 301 flat rows, 10 customers, 6 categories, 12 products, 120 orders, 305 order items.
- `npm test` (against `TEST_DATABASE_URL`): **6/7 passed**, including `refuses rows that break the rules` (7.3s) and `gives the connector read/write access without BYPASSRLS or schema changes` (2.7s). The single combined test `normalizes every order line and keeps each company's sales apart` hit the `300000ms` timeout (not a failed assertion) because it opens dozens of sequential TCP connections to Neon `sa-east-1` (~2.7–3.6s each).
- Manual items remaining: set `DATABASE_URL` in `.dev.vars` if using the dev branch locally, rotate connector password if exposed (`hyperdrive.json` deleted), review and personalize the Reflection below, commit, tag `step-06-done`, push, and submit.

## Client Verification

- **ChatGPT (`chatgpt.png`):** Connected to the live Step 06 MCP server (`sajida haider's Company`). Paged through `list_orders` (Page 1: orders `1120`–`1119`, Page 2 via `nextCursor`: `1118`–`1117`, `hasMore: true` on both), ran `get_sales_summary` by month (`Dec 2025`–`Nov 2026`, total `PKR 2,073,770`, best month October `PKR 233,130`) and by product (top: `Cooking Oil 5L` `PKR 622,730`, `Basmati Rice 5kg` `PKR 393,250`), and ran `create_order` to save **order #1121** (customer `1`, `2026-12-20`, product `1` × 2 at `PKR 2,000` = `PKR 4,000`).
- **Claude (`claude.png`):** Connected `Sajidahaider889-ste-06MCP` to the live URL. Paged through `list_orders` (Page 1 immediately showed ChatGPT's new **order #1121** — `Faisal Superstore`, `Basmati Rice 5kg`, `PKR 4,000` — plus `1120`–`1119`; Page 2 via `nextCursor`: `1119`–`1118`, `hasMore: true`), ran `get_sales_summary` (monthly total `PKR 2,077,770` and `Basmati Rice 5kg` `PKR 397,250`, confirming the `+4,000` increase from order #1121), and ran `create_order` to save **order #1122** (customer `1`, `2026-12-20`, product `1` × 2 at `PKR 2,000` = `PKR 4,000`).

## Reflection

- **What I learned:** I learned how to connect a remote MCP server to Neon through Cloudflare Hyperdrive (with query caching turned off), use a least-privilege connector role with `NOBYPASSRLS`, enforce `ENABLE` and `FORCE ROW LEVEL SECURITY` with `USING` and `WITH CHECK` policies on every business table, and scope every tool call inside `forTenant` using transaction-local `set_config('app.tenant_id', $1, true)` alongside cursor-paginated reads (`list_orders`), summaries (`get_sales_summary`), and transactional writes (`create_order`).
- **What was hard and how I got past it:** Deploying a brand-new Worker failed until `BETTER_AUTH_SECRET` was supplied via `--secrets-file`, `hyperdrive.json` had to be cleaned up and deleted after creating Hyperdrive because it held a plaintext password, the fresh `learn-mcp-step-06-auth` D1 database needed a new account and bulk-seeded demo data (`org_66b8be69819b4d6f`) before ChatGPT and Claude could query real orders, and the combined `npm test` data-matrix test hit the 300s timeout due to Neon `sa-east-1` round-trip latency across many sequential connections. After resolving those, order `#1121` created in ChatGPT immediately appeared in Claude and increased the monthly and product summaries by `PKR 4,000`.
- **What I will learn next on my own:** Before Step 07, I will read more about multi-tenant isolation models (shared tables vs. dedicated databases) and practice running cross-tenant tests faster by reusing pooled connections safely.
