# Step 19 Notes

Live URL: https://learn-mcp-step-19.sajidahaider889.workers.dev/mcp

## Dashboard Architecture & Composable Widget Library

All five widgets share one composable React component library in [widgets/src/shared.tsx](widgets/src/shared.tsx) (`WidgetShell`, `KpiTile`, `BarChartList`, `DataTable`, `StatusBadge`, `reportModelContext`) with host-theme CSS variables (`light` and `dark`), React-escaped text rendering (no raw HTML injection), and `updateModelContext` reporting when the user changes interactive filters or periods.

| Intent | Tool | Widget | Data Sources |
| --- | --- | --- | --- |
| "How did we do last quarter?" / forecast | `get_sales_kpis` (`last_quarter`) | `ui://stockroom/kpi-card.html` | Neon orders + KV threshold + DO draft + latest import & report |
| "Year-to-date executive snapshot" | `get_sales_kpis` (`ytd`) | `ui://stockroom/kpi-card.html` | Neon + KV + DO + Workflow/Queue status |
| "Show monthly sales trend" | `get_sales_summary` (`month`) | `ui://stockroom/sales-chart.html` | Neon |
| "Top products by revenue" | `get_sales_summary` (`product`) | `ui://stockroom/sales-chart.html` | Neon |
| "Top customers by revenue" | `get_sales_summary` (`customer`) | `ui://stockroom/sales-chart.html` | Neon |
| "Show recent orders" / filter orders | `list_orders` | `ui://stockroom/orders-table.html` | Neon (keyset-paginated) |
| "Open order entry form" | `open_order_form` | `ui://stockroom/order-form.html` | Company catalog on submit |
| "Submit my draft order" | `submit_draft` | `ui://stockroom/order-form.html` | UserState DO -> Neon |
| "Generate 2026 annual report" | `generate_sales_report` | `ui://stockroom/task-status.html` | Cloudflare Workflow + Neon |
| "Check report status" | `get_report_status` | `ui://stockroom/task-status.html` | Cloudflare Workflow + Neon |

## Retrospective: Generative UI vs Fixed UI

- **Where Generative UI works well:** Open-ended manager questions ("how did we do last quarter?", "who are our top customers?", "show me orders for Faisal Superstore") where the model selects the right approved widget (`kpi-card`, `sales-chart`, `orders-table`) and pre-fills period/groupBy/filters without making the user hunt through navigation menus.
- **Where a fixed UI is better:** High-frequency, repetitive data entry (such as clerks entering dozens of orders a day with the same fields) or strict multi-step approval workflows where predictability, muscle memory, and deterministic field validation matter more than conversational flexibility.

## Deployment

- Deployed `learn-mcp-step-19` to `https://learn-mcp-step-19.sajidahaider889.workers.dev` (Version ID `800bd024-50c3-4d67-854f-95f995531064`) with `learn-mcp-step-19-order-imports`, `learn-mcp-step-19-events`, their DLQs, and `learn-mcp-step-19-sales-report`.

## Client Verification

- **Claude (`claude.png`)**: Connected to `Sajidahaider889 step 19 MCP` (`https://learn-mcp-step-19.sajidahaider889.workers.dev/mcp`) as **Sajida Alpha**:
  - `get_sales_kpis` (`last_quarter` and `this_quarter`) rendered the **KPI Card** widget (`USD 500,340`, `+35.5% vs prior period`, forecast `USD 677,961`, `32` orders; and `USD 517,750`, `+3.5%`, `30` orders), plus live operational badges (`Draft: empty`, `Import imp_6d55c1b430f84d9b: completed (2/5)`, `Report 2026: running`).
  - `list_orders` rendered the **Orders Table** widget (`12 order line(s) shown`, `PKR 86,060`, latest `#1132`).
  - `get_sales_summary` (`groupBy: "month"` and `"product"`) rendered the **Sales Chart** widget (`13 group(s) shown`, `PKR 2,159,830`; and `10 group(s) shown`, `PKR 2,068,800`, top product `Cooking Oil 5L` at `PKR 622,730`).
- **ChatGPT (`chatgpt.png`)**: Connected to `https://learn-mcp-step-19.sajidahaider889.workers.dev/mcp` as **Sajida Alpha**:
  - `get_sales_kpis` (`last_quarter`) rendered the **KPI Card** widget (`USD 500,340`, `+35.5% vs prior period`, forecast `USD 677,961`, `32` orders, `Cooking Oil 5L`, `Karachi Foods`, plus draft/import/report badges).
  - `get_sales_summary` (`groupBy: "month"`) rendered the **Sales Chart** widget (`PKR 2,159,830`, top month October 2026 `PKR 233,130`, top product `Cooking Oil 5L` `PKR 622,730`).

## Pending Manual Steps

- Answer the 15 Practice questions on the `Practice:` line below and fill in your 3-line **Reflection**
- Commit, tag `step-19-done`, and push in **GitHub Desktop**

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- What I learned:
- What was hard and how I got past it:
- What I will learn next on your own:
