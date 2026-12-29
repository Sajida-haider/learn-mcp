# Step 14 Notes

Live URL: https://learn-mcp-step-14.sajidahaider889.workers.dev/mcp

## What is in place

- **MCP Tasks Protocol Handlers ([src/tasks.ts](src/tasks.ts), [src/server.ts](src/server.ts))**:
  - `generate_sales_report` (with `months` 1–36, default 12) starts a `SalesReportWorkflow` instance and returns a task handle (`taskId` = `runId`) immediately alongside the `TaskStatus` widget.
  - `tasks/get`, `tasks/list`, `tasks/cancel`, `tasks/update`, and `tasks/result` handlers verify company ownership (`org_id = $1`) so any task ID from another company returns `"Task not found."`.
  - `tasks/cancel` enforces task-owner or company-admin authorization, terminates the underlying Cloudflare Workflow instance, and marks the task `cancelled`.
  - `tasks/update` handles `input_required` confirmation for large reports (`months > 12`), re-checking active D1 company membership right when the answer arrives; if the user was removed while the task waited, the Workflow is terminated and the task is cancelled with a clear reason.
- **Workflow Progress & `input_required` ([src/reports.ts](src/reports.ts), [db/migrations/011_tasks.sql](db/migrations/011_tasks.sql))**:
  - `public.reports` tracks `months_requested`, `progress_pct`, `task_status`, and `cancelled_at`.
  - `SalesReportWorkflow` reports step-by-step progress (`10%` awaiting confirmation -> `25%` confirmed -> `50%` computing -> `85%` awaiting approval -> `100%` published) and uses `step.waitForEvent("wait-for-large-report-confirm", { type: "large-report-confirm", timeout: "7 days" })` when `months > 12`.
  - Step 13's `start_sales_report`, `get_report_status`, and `approve_report` remain working as fallbacks for clients without Tasks support.
- **TaskStatus Widget ([widgets/src/task-status.tsx](widgets/src/task-status.tsx), [widgets/task-status.html](widgets/task-status.html))**:
  - Displays task status badge, progress bar (`progressPct`), current step, top-products summary table once ready, error/refusal messages, and a **Refresh Status** button calling `get_report_status`.
- **Tests & Validation ([test/tenancy/tenancy.test.ts](test/tenancy/tenancy.test.ts))**:
  - `npm run typecheck`, `npm run check:queries`, `npm run migrate:all` (`011_tasks.sql` applied to `PROD_DATABASE_URL`), and `npx vp test test/tenancy/tenancy.test.ts -t "tasks:"` (2/2 passed) passed; earlier run of `test/tenancy` had 43/44 passing before fixing the `tasks/result` assertion.
- **Deployment**: Deployed `learn-mcp-step-14` to `https://learn-mcp-step-14.sajidahaider889.workers.dev` (Version ID `4bec639d-4821-4c7e-ac4f-8e8ee02b26c9`) with `workflow: learn-mcp-step-14-sales-report` and queues `learn-mcp-step-14-order-imports` / `learn-mcp-step-14-order-imports-dlq`.

## Client Verification

- **Tasks extension support**: `io.modelcontextprotocol/tasks` is GA in Claude and Claude Code for Pro/Max/Ultra plans and rolling out to Team/Enterprise (in the Claude Free web session used here, `tasks/get` and `tasks/cancel` were not exposed directly; ChatGPT also does not expose `tasks/cancel` yet per the [extensions client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)). The `TaskStatus` widget and fallback tools (`get_report_status`, `approve_report`) worked end-to-end in both clients.
- **Claude (`claude.png`)**: Connected to `SajidaHaider889step14 MCP` (`https://learn-mcp-step-14.sajidahaider889.workers.dev/mcp`) as **Sajida Alpha**:
  - `generate_sales_report` (2026, 12 months) started `rep_4958d11ec93f4466` with the `TaskStatus` widget (`working · 5%`).
  - `get_report_status` reached `awaiting_approval` (`working · 85%`, `287` order lines, `PKR 1,960,830`, top product `Cooking Oil 5L` at `594,130`), `approve_report` approved it, and `get_report_status` confirmed `completed · 100%` (`published`).
  - `generate_sales_report` (2026, 18 months) started `rep_e3605c6ac6e843fc` and entered `input_required · 10%` (`awaiting-confirmation`).
- **ChatGPT (`chatgpt.png`)**: Connected to `https://learn-mcp-step-14.sajidahaider889.workers.dev/mcp` as **Sajida Alpha**:
  - `generate_sales_report` (2026, 12 months) started `rep_42015869f3884df1` with the `TaskStatus` widget (`working · 5%`).
  - `get_report_status` + `approve_report` + `get_report_status` confirmed `completed · 100%` (`published`, `287` order lines, `PKR 1,960,830`, top product `Cooking Oil 5L` at `594,130`, top customer `Sialkot Supplies` at `PKR 282,650`).
  - `generate_sales_report` (2026, 18 months) started `rep_72a26b3682c849cb` and entered `input_required · 10%` (`awaiting-confirmation`).

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** I learned how to layer the standard MCP Tasks protocol (`tasks/get`, `tasks/cancel`, `tasks/update`, `input_required`) on top of an existing Cloudflare Workflow so clients can track, confirm, and cancel long-running jobs without custom polling state in Worker memory.
- **What was hard and how I got past it:** Ensuring `input_required` confirmations re-check active company membership at the moment `tasks/update` arrives (and verifying both the HTTP gateway rejection and the handler-level cancellation in tests) required checking D1 via `resolveTenantContext` inside `updateTaskForTenant` and testing both paths.
- **What I will learn next on my own:** Next, I will verify the live `TaskStatus` widget and task lifecycle in Claude and ChatGPT, and move on to Step 15 (`Events`).
