# Cross-Client Manual Test Plan (`learn-mcp-step-18`)

Run the same prompts against `https://learn-mcp-step-18.sajidahaider889.workers.dev/mcp` in **claude.ai**, **Claude Desktop**, and **ChatGPT**.

| Area | Prompt / Action | Expected Tool & Widget | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| Auth & Tenancy | Connect `/mcp` and sign in as Sajida Alpha | OAuth PKCE + company selection | [ ] | [ ] | [ ] |
| Orders Table | "Show me our recent orders." | `list_orders` + `Orders` widget | [x] | [ ] | [x] |
| Sales Chart | "Show a monthly sales chart." | `get_sales_summary` + `Sales Chart` widget | [x] | [ ] | [x] |
| Product Search | "Find products related to Cooking Oil." | `find_products` with `public.products` citations | [x] | [ ] | [x] |
| Order Entry + Events | "Create an order for customer 1 on 2026-12-31 with 1 unit of product 1." | `create_order` + `Order Entry` widget + `order.created` outbox | [ ] | [ ] | [ ] |
| Destructive Confirmation | "Cancel that order without confirmationToken, then confirm it." | `cancel_order` `input_required` -> `cancelled` | [ ] | [ ] | [ ] |
| Draft Orders (DO) | "Add 2 units of product 1 to my draft order, view it, then submit." | `add_to_draft`, `view_draft`, `submit_draft` | [ ] | [ ] | [ ] |
| Report Workflow / Tasks | "Generate the 2026 sales report and check status." | `generate_sales_report` + `TaskStatus` widget | [ ] | [ ] | [ ] |
| Admin Audit Log | "Show the recent tool-call audit logs." | `list_audit_logs` (no secrets/PII) | [x] | [ ] | [x] |
