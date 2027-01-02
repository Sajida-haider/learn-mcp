---
name: monthly-sales-review
description: Prepare an intent-driven sales dashboard or monthly/quarterly sales review for the signed-in company using get_sales_kpis, get_sales_summary, list_orders, open_order_form, generate_sales_report, and get_company_settings. Use when the user asks how the business did, asks for a sales forecast, monthly sales review, performance report, or executive summary.
---

# Monthly Sales Review & Intent-Driven Dashboard

Choose the right combination of tools and widgets for the user's intent rather than forcing one fixed screen:

## Intent-to-Widget Mapping

1. **Executive snapshot / "how did we do last quarter?" / sales forecast**
   - Call `get_sales_kpis` (`period: "last_quarter"`, `"this_quarter"`, `"this_month"`, `"last_month"`, or `"ytd"`) to render the **KPI Card** widget (`ui://stockroom/kpi-card.html`), showing revenue, growth vs prior period, run-rate forecast, target progress, and live draft/import/report status.

2. **Monthly trend, top products, or top customers breakdown**
   - Call `get_sales_summary` with `groupBy: "month"`, `"product"`, or `"customer"` to render the **Sales Chart** widget (`ui://stockroom/sales-chart.html`).

3. **Order drill-down or filtering by date, customer, or product**
   - Call `list_orders` (e.g., `limit: 20`) to render the **Orders Table** widget (`ui://stockroom/orders-table.html`).

4. **Create a new order interactively or submit a draft**
   - Call `open_order_form` or `create_order` / `submit_draft` to render the **Order Entry Form** widget (`ui://stockroom/order-form.html`).

5. **Long-running annual/multi-month report**
   - Call `generate_sales_report` or `get_report_status` to render the **Report Task Status** widget (`ui://stockroom/task-status.html`).

## Full Review Workflow

1. Call `get_company_settings` to verify currency, fiscal year start month, and sales threshold.
2. Call `get_sales_kpis` for the requested period to render the KPI Card.
3. Call `get_sales_summary` (`groupBy: "month"` and `"product"`) to render the Sales Chart.
4. Call `list_orders` (`limit: 20`) when line-item detail or threshold sign-off checks are needed.
5. Check `company-playbook` if available, and summarize **only** exact figures returned by tools.
