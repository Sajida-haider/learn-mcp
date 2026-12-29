# Step 15 Notes

Live URL: https://learn-mcp-step-15.sajidahaider889.workers.dev/mcp

## What is in place

- **Events & Transactional Outbox ([src/events.ts](src/events.ts), [db/migrations/012_events_outbox.sql](db/migrations/012_events_outbox.sql), [src/server.ts](src/server.ts))**:
  - Defined two events with small, actionable payloads (no personal data):
    - `order.created`: `{ orderId, orderDate, total, customerName, itemCount }`
    - `sales.threshold_reached`: `{ month, total, threshold }`
  - `create_order` inserts `order.created` (and `sales.threshold_reached` when the month's sales cross `monthly_sales_threshold`) into `public.event_outbox` inside the **same Neon transaction**, and enqueues onto `EVENTS_QUEUE` (`learn-mcp-step-15-events`) only after commit.
- **Subscriptions & Deduplication ([src/user-state.ts](src/user-state.ts), [src/events.ts](src/events.ts))**:
  - **Design trade-off (UserState DO vs. company-wide DO)**: Subscriptions, `deliveredEventIds` (last 200 event IDs for idempotent deduplication), and `lastThresholdMonth` live in each user's `UserState` Durable Object (`org:<orgId>:user:<userId>`), while `SETTINGS_KV` (`org:<orgId>:event_subscribers`) indexes which user IDs in the company have subscribed. This keeps per-user state isolated without storing every member's webhooks in a single DO, while still allowing company-wide fan-out and D1 membership re-checks at delivery time (dropping any removed member).
  - **Webhook SSRF protection (`validateWebhookUrl`)**: Enforces `https:`, rejects credentials in the URL, blocks localhost/private/link-local IPs (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `::1`, `fc00::/7`, `fe80::/10`, `.local`, `.internal`), sends with `redirect: "manual"`, and signs deliveries with HMAC-SHA256 (`X-Stockroom-Signature`) when a secret is provided.
- **MCP Protocol Handlers & Fallback Tools ([src/events.ts](src/events.ts), [src/server.ts](src/server.ts))**:
  - Protocol handlers: `events/subscribe`, `events/unsubscribe`, `events/list`.
  - Tools: `subscribe_events`, `list_recent_events` (fallback returning company outbox events plus `suggestedAction` pointing to `generate_sales_report` / `get_sales_summary`), and admin-only `set_sales_threshold`.
- **Tests & Validation ([test/tenancy/tenancy.test.ts](test/tenancy/tenancy.test.ts))**:
  - `npm run build:widgets`, `npm run typecheck`, `npm run check:queries`, `npm run migrate:all` (`012_events_outbox.sql` applied to `PROD_DATABASE_URL`), and `npx vp test test/tenancy/tenancy.test.ts -t "events:"` (**1/1** passed; 32 earlier tests skipped by `-t`) all passed.
- **Deployment**: Deployed `learn-mcp-step-15` to `https://learn-mcp-step-15.sajidahaider889.workers.dev` (Version ID `7d0ae5e8-c6df-4805-a419-9839bd871c10`) with `EVENTS_QUEUE` (`learn-mcp-step-15-events`), `EVENTS_DLQ` (`learn-mcp-step-15-events-dlq`), `ORDER_IMPORTS_QUEUE`, `ORDER_IMPORTS_DLQ`, and `learn-mcp-step-15-sales-report`.

## Client Verification

- **Events extension support**: As of November 2026, the [extensions client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists no Events support in Claude yet and webhook-only support in ChatGPT, so both clients used `subscribe_events`, `set_sales_threshold`, `create_order`, and the `list_recent_events` fallback tool.
- **Claude (`claude.png`)**: Connected to `Sajidahaider889step-15 MCP` (`https://learn-mcp-step-15.sajidahaider889.workers.dev/mcp`) as **Sajida Alpha**:
  - `subscribe_events` created subscription `sub_d964a7c40c654b` (`order.created`, `sales.threshold_reached`, `poll` mode) and `set_sales_threshold` set `100 PKR`.
  - `create_order` saved Order `#1131` (`PKR 2,060`), and `list_recent_events` returned `order.created` and `sales.threshold_reached` (`December 2026` sales `82,000 PKR` vs `100 PKR` threshold) with suggested follow-up actions (`generate_sales_report`, `get_sales_summary`, `list_orders`).
- **ChatGPT (`chatgpt.png`)**: Connected to `https://learn-mcp-step-15.sajidahaider889.workers.dev/mcp` as **Sajida Alpha**:
  - `subscribe_events` created subscription `sub_ccceed646cbf41` (`order.created`, `sales.threshold_reached`, `poll` mode) and `set_sales_threshold` set `PKR 100`.
  - `create_order` saved Order `#1129` (`Faisal Superstore`, `2026-12-29`, `PKR 4,000`), and `list_recent_events` returned `order.created` (`evt_8e2f743c24b74050`) and `sales.threshold_reached` (`evt_26a87c8657574ff9`) with suggested follow-up actions (`generate_sales_report`, `get_sales_summary`).
- **Pending manual steps**:
  - Record your Step 15 **project defence** (up to 5 minutes) and add its link below.

Project defence: <paste video link here>

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** I learned how the transactional outbox pattern (`public.event_outbox` + Cloudflare Queues) guarantees that rolled-back orders never emit events and slow webhook subscribers never block `create_order`.
- **What was hard and how I got past it:** Coordinating company-wide threshold alerts with per-user `UserState` Durable Objects required indexing subscriber IDs per company in KV, re-checking D1 membership at delivery time, and deduplicating both `eventId` and `lastThresholdMonth` inside each user's DO.
- **What I will learn next on my own:** Next, I will test `subscribe_events`, `set_sales_threshold`, `create_order`, and `list_recent_events` in Claude and ChatGPT, record my Step 15 project defence, and move on to Step 16 (`Security Hardening`).
