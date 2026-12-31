# Step 17 Notes

Live URL: https://learn-mcp-step-17.sajidahaider889.workers.dev/mcp

## What is in place

- **Observability ([src/observability.ts](src/observability.ts), [src/db.ts](src/db.ts), [cloudflare.config.ts](cloudflare.config.ts), [OBSERVABILITY.md](OBSERVABILITY.md))**:
  - Enabled Workers Logs (`invocationLogs: true`) and Traces (`headSamplingRate: 1`) in `cloudflare.config.ts`.
  - `logToolCall` emits structured JSON (`type: "tool_call"`, `traceId`, `orgId`, `userId`, `tool`, `durationMs`, `outcome`, optional `errorType`) without secrets or PII.
  - `withSpan` wraps Neon transactions (`db.transaction`) with `traceId`/`spanId` timing logs.
  - `OBSERVABILITY.md` documents how to tail logs (`npx cf observability tail`), query telemetry (`npx cf o11y telemetry query`), and inspect queues/workflows/audit logs.
- **Architecture Boundaries & Check ([ARCHITECTURE.md](ARCHITECTURE.md), [scripts/check-architecture.sh](scripts/check-architecture.sh))**:
  - Enforces 4 rules: (1) `pg` / `set_config('app.tenant_id', ...)` only in `src/db.ts`, (2) `widgets/` isolated from `src/`, (3) no `orgId` or `userId` fields in tool `inputSchema`s, (4) secret env vars (`BETTER_AUTH_SECRET`, `PROD_DATABASE_URL`, `TEST_DATABASE_URL`) only read in `src/auth.ts`, `src/security.ts`, `src/db.ts`, and `src/pagination.ts`.
  - **Deliberate failure test output** (temporarily importing `pg` in `src/company-tools.ts`, then undone):
    ```text
    ARCHITECTURE VIOLATION [Rule 1 (db driver only in src/db.ts)]: src/company-tools.ts:1:import { Client } from "pg";
    EXIT=1
    ```
  - After restoring `src/company-tools.ts`: `Architecture check passed (4 rules verified across 19 src files and 5 widget files).`
- **Evals ([evals/prompts.json](evals/prompts.json), [evals/results.md](evals/results.md), [scripts/run-evals.mjs](scripts/run-evals.mjs))**:
  - 30 realistic prompts with `expectedTool`, `expectedArgs`, `expectedWidget`, and `mode`.
  - `npm run evals` implements Part 1 (choice-only via `tools/list` + Claude Messages API) and Part 2 (read-only live MCP connector pass). Loaded 30 prompts; without `ANTHROPIC_API_KEY` / `MCP_EVAL_TOKEN`, the manual pass in `evals/results.md` replaces the automated API run per the Quratulain Zero-Cost AI Workflow.
- **CI & Tests ([.github/workflows/step-17-ci.yml](.github/workflows/step-17-ci.yml), [test/tenancy/unit.test.ts](test/tenancy/unit.test.ts))**:
  - CI runs `npm run build:widgets`, `npm run typecheck`, `npm run check:queries`, `bash scripts/check-architecture.sh`, and `npx vp test test/tenancy/unit.test.ts` on push/PR.
  - Local verification: `npm run build:widgets`, `npm run typecheck`, `npm run check:queries`, `bash scripts/check-architecture.sh`, and `npx vp test test/tenancy/unit.test.ts` (**14/14** passed) all passed.
- **Deployment**: Deployed `learn-mcp-step-17` to `https://learn-mcp-step-17.sajidahaider889.workers.dev` (Version ID `48483f50-1ce8-4d7a-a91e-3322a4f6c893`) with Workers Logs & Traces enabled (`headSamplingRate: 1`), `learn-mcp-step-17-order-imports`, `learn-mcp-step-17-events`, their DLQs, and `learn-mcp-step-17-sales-report`.

## Client Verification

- **Claude (`claude.png`)**: Connected to `Sajidahaider889 step17 MCP` (`https://learn-mcp-step-17.sajidahaider889.workers.dev/mcp`) as **Sajida Alpha**:
  - `list_orders` rendered the `Orders Table` widget (`50 order line(s) shown`, `PKR 351,720`).
  - `get_sales_summary` (`groupBy: "month"`) rendered the `Sales Chart` widget (`13 group(s) shown`, `PKR 2,159,830`).
  - `find_products` (`query: "Cooking Oil"`) returned `Cooking Oil 5L` (`PKR 2,810`) and `Ghee 1kg` (`PKR 840`).
- **ChatGPT (`chatgpt.png`)**: Connected to `https://learn-mcp-step-17.sajidahaider889.workers.dev/mcp` as **Sajida Alpha**:
  - `list_orders` rendered the `Orders Table` widget (`50 order line(s) shown`, `PKR 351,720`, latest order `#1132`).
  - `get_sales_summary` (`groupBy: "month"`) rendered the `Sales Chart` widget (`PKR 2,159,830`, top month October 2026 `PKR 233,130`).
  - `find_products` (`query: "Cooking Oil"`) returned `Cooking Oil 5L` (`PKR 2,810`) and `Ghee 1kg` (`PKR 840`) with `public.products` citations.
- **Pending manual steps**:
  - Run `npx cf observability tail` / `npx cf o11y telemetry query` to inspect live logs/traces, and finish any remaining rows in [evals/results.md](evals/results.md).

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** I learned how `ARCHITECTURE.md` + a blocking `scripts/check-architecture.sh` gate keep coding-agent changes inside strict boundaries, and how structured logs, custom spans, and a 30-prompt eval set catch regressions that unit tests miss.
- **What was hard and how I got past it:** Distinguishing `orgId`/`userId` in tool `outputSchema`s from `inputSchema`s in `scripts/check-architecture.sh`, and validating the deliberate `pg` import failure cleanly, required scoping Rule 3 to `inputSchema` blocks and documenting `src/pagination.ts`'s HMAC secret usage in Rule 4.
- **What I will learn next on my own:** Next, I will run the live manual eval pass in Claude and ChatGPT, inspect live traces with `cf`, and move on to Step 18 (`Deploy and Test`).
