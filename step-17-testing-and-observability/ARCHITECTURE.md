# Architecture Boundaries (`learn-mcp-step-17`)

Because coding agents write most changes, these boundaries are enforced automatically by `scripts/check-architecture.sh` in CI. Never change a rule in this file and the code it governs in the same commit.

## Enforced Rules

1. **Single Database Transaction & Tenant Boundary (`src/db.ts`)**
   - Only `src/db.ts` may import `pg` (`Client`) or execute `set_config('app.tenant_id', ...)` / `BEGIN` / `COMMIT`.
   - Tools, resources, workflows, tasks, events, and widgets (`src/server.ts`, `src/company-tools.ts`, `src/reports.ts`, `src/tasks.ts`, `src/events.ts`, `widgets/`) must never import `pg` directly.

2. **Tenant-Scoped KV Keys & Durable Object Names (`src/tenant.ts`, `src/user-state.ts`)**
   - KV keys and Durable Object names must be built only through `tenantKey` / `tenantObjectName` (`src/tenant.ts`) or `userStateObjectName` (`src/user-state.ts`).

3. **No Tenant or User IDs in Tool Input Schemas**
   - No tool `inputSchema` in `src/server.ts` or `src/company-tools.ts` may accept `orgId` or `userId` as an argument; identity always comes from the verified OAuth token + D1 lookup.

4. **Isolated Secret Access (`src/auth.ts`, `src/security.ts`, `src/db.ts`, `src/pagination.ts`)**
   - Only `src/auth.ts`, `src/security.ts`, `src/db.ts`, and `src/pagination.ts` may read `BETTER_AUTH_SECRET`, `DATABASE_URL`, `PROD_DATABASE_URL`, or `TEST_DATABASE_URL` from `env`.
