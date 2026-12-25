# Step 7 tenancy decision record

Stockroom serves many small distributors on one plan and one large retailer that insists on its own database and its own sign-in. This record compares the three isolation models and says what this server does.

## The three models

|                       | Shared tables + row-level security (pool)                                                                                                                   | Schema per company (bridge)                                                                               | Database per company (silo)                                    |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Isolation**         | Good: a Postgres policy checks `org_id` on every row, even if a query forgets its `WHERE`. One bug in the policy or a missing `set_config` affects everyone | Better: separate namespaces, but one shared role and connection, so a wrong `search_path` can still cross | Strongest: a separate database, credentials and backups        |
| **Cost**              | Lowest: one database for any number of companies                                                                                                            | Medium: one catalog that grows with every company                                                         | Highest: a database (and a Hyperdrive config) for each company |
| **Migrations**        | Once                                                                                                                                                        | Once per schema (800 companies = 800 runs, and the catalog keeps growing)                                 | Once per database; a database can fall behind                  |
| **Noisy neighbour**   | Possible: one heavy company slows the rest, so limits are needed                                                                                            | Same as pool                                                                                              | None: own compute                                              |
| **Backups / restore** | Whole database only; restoring one company means extracting rows                                                                                            | Per schema with effort                                                                                    | Per company, directly                                          |
| **Compliance**        | Weakest story for "our data must be separate"                                                                                                               | Medium                                                                                                    | Best: data residency and per-company encryption keys           |

## Decision

- **Most companies: shared tables with row-level security.** This is step 6's design: every business row has `org_id`, every table has `ENABLE` and `FORCE ROW LEVEL SECURITY`, and `forTenant()` sets `app.tenant_id` for one transaction only.
- **Enterprise tier: a dedicated Neon database.** A row in the `tenants` table (D1) marks a company `enterprise` and names the Hyperdrive binding of its database (for example `HYPERDRIVE_ENTERPRISE`). The same numbered migrations run on it (`npm run migrate:all`), and it keeps row-level security too, so there is one set of rules, not two.
- **Not chosen: schema per company.** It has the migration cost of a database per company without its isolation.
- **Not chosen: a Worker per company.** Every update would ship many times.

## One tenant context per request

`src/index.ts` verifies the token, then `resolveTenantContext()` reads `{ orgId, userId, role, tier, dbBinding }` from D1 on **every** request. The company comes only from the token's `org_id` claim, chosen when the user connected. Membership and role are re-read each call, so a removed member or demoted admin loses access on the next call even though their token is still valid.

No tool takes a company or user ID. People are named by email (`invite_member`, `remove_member`). There is no switch-company tool: `list_my_companies` tells the user to reconnect and pick the other company.

## The tenant router

`connectionStringFor(tenant)` in `src/db.ts` is the only place that picks a database. Shared companies get `HYPERDRIVE`. An enterprise company gets the binding named in its `tenants` row, and the name must look like `HYPERDRIVE_*`. If that binding is missing the call **fails**; it never falls back to the shared database. Tools call `forTenant(tenant, ...)` and never see the tier.

## Where company data is touched

| Place                                                                                                                       | How it carries the company                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tools: `describe_schema`, `answer_business_question`, `list_orders`, `get_sales_summary`, `create_order`, `compare_designs` | `forTenant(tenant, ...)`, `org_id = $1` in every query, row-level security as a second guard                                                                                                                   |
| Company tools (`src/company-tools.ts`)                                                                                      | Neon through `forTenant`; D1 member and invitation tables always filtered by `tenant.orgId`                                                                                                                    |
| Paging cursors                                                                                                              | Signed and bound to the company (step 6); another company's cursor is refused                                                                                                                                  |
| Company settings in KV                                                                                                      | Key `org:<orgId>:settings` from `tenantKey()`; cleared on update; optional, reads fall through to Neon                                                                                                         |
| Logs                                                                                                                        | No rows, SQL values or connection strings (checked by `npm run check:queries`)                                                                                                                                 |
| Later steps                                                                                                                 | `tenantObjectName()` for Durable Objects and `TenantEnvelope` for queue messages, Workflow runs, tasks and events; the handler re-checks the envelope with `parseEnvelope()` and the user's current membership |
| Resources and prompts                                                                                                       | None yet; when added they receive the same tenant context                                                                                                                                                      |

## Invitations: a stated limit

The server sends no email. `invite_member` returns a link and the admin passes it on. The invitee must be signed in, and the invitation is accepted only if the signed-in account's email equals the invited email (case-insensitive). Every other case gets the same "not found" reply.

**Limit:** the server does not verify that the person owns that email address (there is no mailer to send a verification link). Someone who registers an account with an invited email before the real person does could accept the invitation. Use this only with a short expiry (7 days here) and check the invited address, or add email verification before relying on it. The invitation is also only a link: treat the link like a password.

## Cross-tenant tests

`test/tenancy/` has two companies: **A** (shared tier, tools run on `HYPERDRIVE`) and **B** (enterprise, tools run on `HYPERDRIVE_ENTERPRISE`). Run with `npm test`.

It tries: guessed customer and product IDs, a stolen paging cursor, a bare KV key, a query with its `WHERE` removed (as the connector role, row-level security must still return only the caller's rows and reject a write for another company), a token naming another company, a member calling admin tools, a demoted admin, a removed member's next call, removing yourself or someone from another company, an invitation for a different email, a guessed invitation ID, an expired invitation, and an enterprise company whose database is missing. Every attempt fails. The suite also fails if a tool input ever names a company or user.

Set `TEST_ENTERPRISE_DATABASE_URL` to a second throwaway database to make B's database physically separate; without it B's binding points at the same test database.

Planted bugs the suite catches (checked by hand): `requireAdmin` turned into a no-op, the router falling back to the shared database, and the membership check ignoring the user.
