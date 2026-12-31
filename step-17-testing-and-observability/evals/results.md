# Step 17 Eval Results (`learn-mcp-step-17`)

- **Prompt set**: [prompts.json](prompts.json) (30 prompts covering orders, charts, search, drafts, imports, workflows/tasks, events, company admin, and audit logs).
- **Automated run (`npm run evals`)**: Script implemented in [scripts/run-evals.mjs](../scripts/run-evals.mjs) (Part 1: choice-only via `tools/list` + Claude API; Part 2: read-only live MCP connector).

## Tool-Set Overlap Review
- `start_sales_report` (Step 13 fallback) and `generate_sales_report` (Step 14 Tasks + `TaskStatus` widget) overlap intentionally: `generate_sales_report` is the primary tool for Tasks-capable clients, while `start_sales_report` stays as the plain fallback.
- `open_order_form` vs. `create_order`: `open_order_form` opens the interactive UI when line items are omitted; `create_order` saves immediately when `customerId`, `orderDate`, and `items` are provided.

## Manual Pass Matrix (30 Prompts)

| # | Expected Tool | Expected Widget | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 1 | `list_orders` | `orders-table.html` | Pass | Pass |
| 2 | `list_orders` | `orders-table.html` | Pending | Pending |
| 3 | `list_orders` | `orders-table.html` | Pending | Pending |
| 4 | `list_orders` | `orders-table.html` | Pending | Pending |
| 5 | `get_sales_summary` | `sales-chart.html` | Pass | Pass |
| 6 | `get_sales_summary` | `sales-chart.html` | Pending | Pending |
| 7 | `get_sales_summary` | `sales-chart.html` | Pending | Pending |
| 8 | `find_products` | — | Pass | Pass |
| 9 | `find_products` | — | Pending | Pending |
| 10 | `list_tables` | — | Pending | Pending |
| 11 | `describe_table` | — | Pending | Pending |
| 12 | `open_order_form` | `order-form.html` | Pending | Pending |
| 13 | `create_order` | `order-form.html` | Pending | Pending |
| 14 | `cancel_order` | — | Pending | Pending |
| 15 | `add_to_draft` | — | Pending | Pending |
| 16 | `view_draft` | — | Pending | Pending |
| 17 | `submit_draft` | `order-form.html` | Pending | Pending |
| 18 | `bulk_import_orders` | — | Pending | Pending |
| 19 | `get_import_status` | — | Pending | Pending |
| 20 | `generate_sales_report` | `task-status.html` | Pending | Pending |
| 21 | `generate_sales_report` | `task-status.html` | Pending | Pending |
| 22 | `get_report_status` | `task-status.html` | Pending | Pending |
| 23 | `approve_report` | — | Pending | Pending |
| 24 | `subscribe_events` | — | Pending | Pending |
| 25 | `list_recent_events` | — | Pending | Pending |
| 26 | `set_sales_threshold` | — | Pending | Pending |
| 27 | `get_company_settings` | — | Pending | Pending |
| 28 | `list_company_members` | — | Pending | Pending |
| 29 | `update_company_playbook` | — | Pending | Pending |
| 30 | `list_audit_logs` | — | Pending | Pending |
