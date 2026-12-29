# Step 13 Notes

Live URL: https://learn-mcp-step-13.sajidahaider889.workers.dev/mcp

## What is in place

- **`SalesReportWorkflow` ([src/reports.ts](src/reports.ts), [cloudflare.config.ts](cloudflare.config.ts), [src/index.ts](src/index.ts))**:
  - Declared via `exports.workflow({ name: "learn-mcp-step-13-sales-report" })` and bound as `env.SALES_REPORT_WORKFLOW`.
  - Runs as durable steps:
    1. `compute-sales-summary`: reads a year of orders from Neon in 200-row pages through `forTenant(..., { readOnly: true })` and computes monthly, top-product, and top-customer totals.
    2. `save-draft-report`: upserts the computed summary into `public.reports` (`status = 'awaiting_approval'`) keyed by `(org_id, run_id)` so retries are idempotent and never overwrite an already `published` or `refused` outcome.
    3. `wait-for-approval`: pauses with `step.waitForEvent("wait-for-approval", { type: "report-approval", timeout: "7 days" })` using zero CPU while waiting.
    4. `publish-report`: re-checks in D1 (`resolveTenantContext`) that both the approver is still a company admin and the run's starter is still an active member right before publishing; marks the report `refused` if either lost authority, otherwise `published`.
- **Neon Migration ([db/migrations/010_reports.sql](db/migrations/010_reports.sql))**:
  - Created `public.reports` with `ENABLE` + `FORCE ROW LEVEL SECURITY` and `tenant_isolation` policy; applied to `PROD_DATABASE_URL` via `npm run migrate:all`.
- **MCP Tools ([src/server.ts](src/server.ts))**:
  - `start_sales_report` (write, rate-limited): creates the `public.reports` row, launches `SALES_REPORT_WORKFLOW.create({ id: runId, params: { envelope, year } })`, and returns `runId` immediately.
  - `get_report_status` (read-only): returns `status`, `currentStep`, `approvedBy`, `refusalReason`, `error`, and `summary` for the caller's company only.
  - `approve_report` (write, admin-only, rate-limited): verifies company ownership and admin role, then sends the `report-approval` event to the waiting Workflow instance.
- **Tests & Validation ([test/tenancy/tenancy.test.ts](test/tenancy/tenancy.test.ts))**:
  - `npx vp check --fix`, `npm run typecheck`, `npm run check:queries`, `npm run migrate:all`, `npx vp test test/tenancy` (**42/42 passed**: 30 tenancy tests + 12 unit tests, including cross-tenant report isolation, non-admin approval refusal, and demoted-approver publish refusal), and `npm run build` all passed.
- **Deployment**: Deployed `learn-mcp-step-13` to `https://learn-mcp-step-13.sajidahaider889.workers.dev` (Version ID `d846d25e-7376-452f-8b30-fd9c9577c81e`) with `workflow: learn-mcp-step-13-sales-report`.

## Client Verification

- **Claude (`claude.png`)**: Connected to `SajidaHaider889step-13 MCP` (`https://learn-mcp-step-13.sajidahaider889.workers.dev/mcp`) as **Sajida Alpha** and verified the full Workflow lifecycle (`rep_ed6363247342412b`):
  - `start_sales_report` + `get_report_status` reached `awaiting_approval` with `287` order lines and `1,960,830` total revenue (12 months, top 10 products led by `Cooking Oil 5L` at `594,130`, top 10 customers led by `Sialkot Supplies` at `282,650`).
  - `approve_report` + `get_report_status` confirmed final status `published`.
- **ChatGPT (`chatgpt.png`)**: Connected to `https://learn-mcp-step-13.sajidahaider889.workers.dev/mcp` as **Sajida Alpha** and verified the full Workflow lifecycle (`rep_1cb897d96a2447a3`):
  - `start_sales_report` + `get_report_status` reached `awaiting_approval` (`287` order lines, `PKR 1,960,830` total revenue).
  - `approve_report` returned `approval_sent` and `get_report_status` confirmed final status `published`.

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** I learned how Cloudflare Workflows (`WorkflowEntrypoint`, `step.do`, `step.waitForEvent`) run multi-stage jobs durably inside the same Worker, how idempotent upserts keyed by `(org_id, run_id)` keep retries safe, and why authority must be re-checked in D1 right before the final publish step.
- **What was hard and how I got past it:** Avoiding a race where `save-draft-report` could overwrite a `refused` status if finalized concurrently required guarding the `ON CONFLICT DO UPDATE` clause in `public.reports` and polling `awaiting_approval` in the test before simulating an approver demotion.
- **What I will learn next on my own:** Before Step 14, I will test `start_sales_report`, `get_report_status`, and `approve_report` in Claude and ChatGPT and explore the standard MCP Tasks extension (`step-14-tasks`).
