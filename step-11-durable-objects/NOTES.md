# Step 11 Notes

Live URL: https://learn-mcp-step-11.sajidahaider889.workers.dev/mcp

## What is in place

- **`UserState` Durable Object ([src/user-state.ts](src/user-state.ts), [cloudflare.config.ts](cloudflare.config.ts), [src/index.ts](src/index.ts))**:
  - Exported as `UserState` (`exports.durableObject({ storage: "sqlite" })`) and bound as `env.USER_STATE`.
  - Named strictly from the verified tenant context via `userStateObjectName(tenant)` (`org:<orgId>:user:<userId>`) so two users with the same `userId` in different companies never share an object, while `/mcp` stays stateless (`createMcpHandler`).
  - Stores each user's draft order (`DRAFT_KEY`) and sliding-window write timestamps (`RATE_LIMIT_KEY`) in Durable Object storage, and sets a 24-hour alarm (`alarm()`) to clean up stale untouched drafts.
- **Draft Order & Rate-Limited Write Tools ([src/server.ts](src/server.ts), [src/company-tools.ts](src/company-tools.ts))**:
  - `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`: build an order across multiple turns and save to Neon via `createOrderInNeon()` only on `submit_draft`, clearing the draft only after the Neon transaction succeeds.
  - `enforceWriteRateLimit(tenant)` enforces at most 20 write-tool calls per user per minute across all write tools (`add_to_draft`, `clear_draft`, `submit_draft`, `create_order`, `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member`) and returns a recoverable `RateLimitError` telling the model how many seconds to wait.
- **Tests & Validation ([test/tenancy/tenancy.test.ts](test/tenancy/tenancy.test.ts), [test/tenancy/unit.test.ts](test/tenancy/unit.test.ts))**:
  - `npx vp check --fix`, `npm run typecheck`, `npm run check:queries`, `npx vp test test/tenancy` (all tenancy & unit tests passed, including multi-call draft isolation, `org:<orgId>:user:<userId>` naming, and 25 simultaneous `add_to_draft` calls where 20 succeed and 5 are rate-limited), and `npm run build` all passed.
- **Deployment**: Deployed `learn-mcp-step-11` to `https://learn-mcp-step-11.sajidahaider889.workers.dev` (Version ID `fc1b7f56-6d24-489f-b8a7-3154cdddc043`) with `UserState` Durable Object created.

## Client Verification

- **Claude (`claude.png`)**: Connected to `SajidaHaider889-step11 MCP` (`https://learn-mcp-step-11.sajidahaider889.workers.dev/mcp`) as **Sajida Alpha** and verified:
  - Multi-call draft flow (`add_to_draft` + `view_draft`), `submit_draft` (saved **Order `#1124`**, `PKR 48,000`, rendered in `Sajida Alpha — Order Entry`), and `view_draft` confirming the draft cleared.
  - Per-user rate limit: in a 22-call `add_to_draft` batch, **exactly 20 calls succeeded and calls 21–22 were rejected** with `"Rate limit exceeded: at most 20 write-tool calls per minute are allowed. Please wait 41 second(s) and do not retry before then."`
- **ChatGPT (`chatgpt.png`)**: Connected to `https://learn-mcp-step-11.sajidahaider889.workers.dev/mcp` as **Sajida Alpha** and verified:
  - Multi-call draft flow (`add_to_draft` qty `2` → `+3` = `5` via `view_draft`), `submit_draft` (saved **Order `#1123`**, `PKR 10,000`, rendered in `Sajida Alpha — Order Entry`), and `view_draft` confirming `draft: null`.
  - In the 22-call burst, ChatGPT's client execution environment stopped the batch after 19 calls (`19` units remained in `UserState` and were immediately visible in Claude because both clients share the same `org:<orgId>:user:<userId>` Durable Object); the exact 20/min limit was verified both in Claude and in `test/tenancy/tenancy.test.ts` (`Promise.all` with 25 simultaneous calls).

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** I learned how Cloudflare Durable Objects (`UserState` with `storage: "sqlite"`) provide strongly consistent per-user state (`org:<orgId>:user:<userId>`) behind a stateless `createMcpHandler` server, and how alarms clean up stale drafts automatically.
- **What was hard and how I got past it:** Configuring `bindings.durableObject` in `cloudflare.config.ts` with `exportName: "UserState"` alongside `exports.durableObject({ storage: "sqlite" })` and testing truly simultaneous write bursts with `Promise.all` verified both deployment reconciliation and race-free rate limiting.
- **What I will learn next on my own:** Before Step 12, I will test the draft-order flow and rate limit in Claude and ChatGPT and explore Cloudflare Queues for background bulk imports.
