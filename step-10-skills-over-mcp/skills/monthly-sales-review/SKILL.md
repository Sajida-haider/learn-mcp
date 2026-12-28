---
name: monthly-sales-review
description: Prepare a monthly sales review for the signed-in company using get_sales_summary, list_orders, and get_company_settings. Use when the user asks for a monthly sales review, performance report, or executive summary.
---

# Monthly Sales Review

Follow these steps to prepare a concise, accurate monthly sales review for the signed-in company:

1. **Check company settings**
   - Call `get_company_settings` to get the company's currency, fiscal year start month, and sales threshold.

2. **Pull sales totals and render the chart**
   - Call `get_sales_summary` with `groupBy: "month"` to inspect monthly trends and render the Sales Chart widget.
   - Call `get_sales_summary` with `groupBy: "product"` (and optionally `groupBy: "customer"`) to identify top-performing products and customers.

3. **Inspect recent orders**
   - Call `list_orders` (e.g., `limit: 20`) to verify recent order activity and render the Orders Table widget when detailed line items help.

4. **Check the company playbook**
   - If `company-playbook` is available, load it and compare the observed numbers against the company's quoted sales target, product terms, and sign-off rules.

5. **Write the narrative summary**
   - Report only exact figures returned by the tools (never calculate or invent totals on your own).
   - Summarize:
     - Monthly trend and total revenue in the company's currency.
     - Top products and customers.
     - Any recent orders above the company's sales threshold that need sign-off.
     - 2–3 concrete recommendations for next month.
