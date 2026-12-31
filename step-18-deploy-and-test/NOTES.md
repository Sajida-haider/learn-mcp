# Step 18 Notes

Live URL: https://learn-mcp-step-18.sajidahaider889.workers.dev/mcp

## What is in place

- **Multi-Environment Config ([cloudflare.config.ts](cloudflare.config.ts), [package.json](package.json))**:
  - `defineConfig(({ mode }) => ...)` switches between `staging` (`learn-mcp-step-18-staging`) and `production` (`learn-mcp-step-18`), binding separate Worker names, `BETTER_AUTH_URL`, Durable Objects, Queues (`*-order-imports`, `*-events`, and their DLQs), and Workflows (`*-sales-report`).
  - Added scripts: `deploy:staging`, `deploy:prod`, and `deploy:prebuilt` (`cf deploy --prebuilt`).
- **CI/CD Pipeline ([.github/workflows/step-18-ci.yml](.github/workflows/step-18-ci.yml))**:
  - `test` job runs `npm run build:widgets`, `npm run typecheck`, `npm run check:queries`, `bash scripts/check-architecture.sh`, `npx vp test test/tenancy/unit.test.ts`, and `npm run build` on every push/PR.
  - `deploy-staging` job deploys the prebuilt artifact (`--prebuilt --mode staging`) on `main` and runs `npm run evals` against staging.
  - `deploy-production` job gates on `deploy-staging` + GitHub `production` environment manual approval before deploying with `--prebuilt --mode production`.
- **Cross-Client Test Plan & Release Checklist ([TEST_PLAN.md](TEST_PLAN.md), [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md))**:
  - `TEST_PLAN.md` covers auth, orders, charts, search, `create_order` + events, `cancel_order` confirmation, drafts, tasks/workflows, and audit logs across `claude.ai`, `Claude Desktop`, and `ChatGPT`.
  - `RELEASE_CHECKLIST.md` documents pre-release gates, backward-compatible migrations, gradual rollout, post-release log/trace monitoring, and `cf rollback --version-id <previous-version-id>`.
- **Tests & Validation**:
  - `npm run build:widgets`, `npm run typecheck`, `npm run check:queries`, `bash scripts/check-architecture.sh` (4 rules verified), and `npx vp test test/tenancy/unit.test.ts` (**14/14** passed) all passed.
- **Deployment**: Deployed `learn-mcp-step-18` (`--mode production`) to `https://learn-mcp-step-18.sajidahaider889.workers.dev` (Version ID `9cdc1078-4493-46a3-b3e9-0880d40235eb`) with `learn-mcp-step-18-order-imports`, `learn-mcp-step-18-events`, their DLQs, and `learn-mcp-step-18-sales-report`.

## Client Verification

- **Claude (`claude.png`)**: Connected to `Sajidahaider889step18 MCP` (`https://learn-mcp-step-18.sajidahaider889.workers.dev/mcp`) as **Sajida Alpha**:
  - `list_orders` rendered the `Orders` widget (`20 order line(s) shown`, `PKR 111,540`, latest `#1132`).
  - `get_sales_summary` (`groupBy: "month"`) rendered `Sales by month` (`13 group(s) shown`, `PKR 2,159,830`).
  - `find_products` (`query: "Cooking Oil"`) returned `Cooking Oil 5L` (`PKR 2,810`) and `Ghee 1kg` (`PKR 840`).
  - `list_audit_logs` returned 4 audit entries with no secrets or PII.
- **ChatGPT (`chatgpt.png`)**: Connected to `https://learn-mcp-step-18.sajidahaider889.workers.dev/mcp` as **Sajida Alpha** (`4/4 PASSED`):
  - `list_orders` rendered the `Orders` widget (`20 order line(s) shown`, `PKR 111,540`, latest `#1132`).
  - `get_sales_summary` (`groupBy: "month"`) rendered `Sales by month` (`13 group(s) shown`, `PKR 2,159,830`, top month October 2026 `PKR 233,130`).
  - `find_products` (`query: "Cooking Oil"`) returned `Cooking Oil 5L` (`PKR 2,810`) and `Ghee 1kg` (`PKR 840`).
  - `list_audit_logs` returned 4 audit entries (`ok` / `denied`) with no secrets or PII.
- **Pending manual steps**:
  - Record your Step 18 **project defence** (up to 5 minutes) and add its link below.

Project defence: <paste video link here>

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** I learned how to separate staging and production in `cloudflare.config.ts` using `--mode`, build once and deploy with `cf deploy --prebuilt` in CI/CD, and structure a repeatable cross-client test plan and rollback checklist.
- **What was hard and how I got past it:** Keeping every environment's Worker, Queues, Workflow, and `BETTER_AUTH_URL` isolated without duplicating config files required parameterizing `defineConfig(({ mode }) => ...)` by `workerName` and gating production deploys behind staging evals and manual approval.
- **What I will learn next on my own:** Next, I will run the full cross-client test plan in Claude and ChatGPT, record my Step 18 project defence, and move on to Step 19 (`Generative UI: An Intent-Driven Sales Dashboard`).
