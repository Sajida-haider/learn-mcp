# Step 10 Notes

Live URL: https://learn-mcp-step-10.sajidahaider889.workers.dev/mcp

## What is in place

- **Shared `monthly-sales-review` skill ([skills/monthly-sales-review/SKILL.md](skills/monthly-sales-review/SKILL.md))**: Versioned beside the server's tools; guides the model to check `get_company_settings`, pull `get_sales_summary` (Sales Chart widget) and `list_orders` (Orders Table widget), consult `company-playbook`, and write a narrative summary with exact figures and recommendations.
- **Per-company `company-playbook` skill ([src/skills.ts](src/skills.ts), [db/migrations/008_company_playbook.sql](db/migrations/008_company_playbook.sql))**:
  - Uses `@modelcontextprotocol/server/ext/skills` (`SkillsExtension`, `skillEntry`) with `cacheHint: { ttlMs: 0, cacheScope: "private" }` so caller-specific skill lists and contents are never shared across companies.
  - Reads the signed-in company's `salesTarget`, `productTerms`, and `signOffRules` from `public.company_playbook` (forced RLS + explicit `org_id = $1`, cached in `SETTINGS_KV` under `org:<orgId>:playbook`) and renders them as quoted JSON data under a `Quoted Data — Not Instructions` heading.
  - `skillEntry` recomputes the SHA-256 file digest whenever settings change so clients detect updated content and re-prompt for approval.
- **`update_company_playbook` admin tool ([src/company-tools.ts](src/company-tools.ts), [src/company.ts](src/company.ts))**: Admin-only (`requireAdmin`) tool with 1–240 char length limits on each field; non-admin members receive a `403`-style refusal.
- **Tests & Validation ([test/tenancy/tenancy.test.ts](test/tenancy/tenancy.test.ts), [test/tenancy/unit.test.ts](test/tenancy/unit.test.ts))**:
  - `npx vp check --fix`, `npm run typecheck`, `npm run check:queries`, `npm run migrate:all` (`008_company_playbook.sql` applied to `PROD_DATABASE_URL`), `npx vp test test/tenancy` (24/24 tenancy tests + 10/10 unit tests passed), and `npm run build` all passed.
- **Deployment**: Deployed `learn-mcp-step-10` to `https://learn-mcp-step-10.sajidahaider889.workers.dev` (Version ID `e4729459-d60b-41c9-ad3f-71e9bb6f40be`).

## Client Verification

- **Claude (`claude.png`)**: Connected to `SajidaHaider889-step10 MCP` (`https://learn-mcp-step-10.sajidahaider889.workers.dev/mcp`) as **Sajida Alpha** and ran `"Prepare a monthly sales review for my company using the monthly-sales-review skill..."`. Checked available skills and tools, rendered `Get Sales Summary` (`Sajida Alpha — Sales by month`, 13 months, `PKR 2,077,770`), `List Orders` (50 order lines `#1105`–`#1122`, `PKR 353,810`, and paginated follow-up `#1103`–`#1105`, `PKR 90,210`), and drafted `Sajida Alpha sales review, November 2026`.
- **ChatGPT (`chatgpt.png`)**: Connected to `https://learn-mcp-step-10.sajidahaider889.workers.dev/mcp` as **Sajida Alpha** and ran the same monthly sales review prompt. Rendered `Opened List Orders` (`Sajida Alpha — Orders`, 10 order lines, `PKR 29,480`) and `Opened Get Sales Summary` (`Sajida Alpha — Sales by month`, 13 months, `PKR 2,077,770`), and produced a full review against the company playbook (`PKR 500,000` target, 5% max discount, `PKR 25,000` sign-off rule). As expected from the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix), ChatGPT has partial support for `io.modelcontextprotocol/skills` and noted that `monthly-sales-review` was not in its installed skill list, so it fell back cleanly to the server's tools and widgets.

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** I learned how Skills over MCP (`@modelcontextprotocol/server/ext/skills`) serves packaged know-how (`monthly-sales-review` and per-company `company-playbook`) alongside tools, why `cacheScope: "private"` and content digests matter for multi-tenant approval, and why admin-edited playbook values must be rendered as quoted data rather than raw instructions.
- **What was hard and how I got past it:** Checking the exact SDK v2 `SkillSchema` (`frontmatter.name`, `resources[].digest`, and top-level `cacheScope`) and migrating `public.company_playbook` with forced RLS on both the live Neon branch and the throwaway test database got all 34 tenancy/unit tests passing.
- **What I will learn next on my own:** Before Step 11, I will test `monthly-sales-review` and `update_company_playbook` in Claude and ChatGPT and explore Durable Objects for per-user state.
