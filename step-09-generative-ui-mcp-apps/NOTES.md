# Step 09 Notes

Live URL: https://learn-mcp-step-09.sajidahaider889.workers.dev/mcp

## What is in place

- **Self-contained React MCP Apps widgets ([widgets/](widgets/), [scripts/build-widgets.mjs](scripts/build-widgets.mjs))**:
  - Built with React and `@modelcontextprotocol/ext-apps/react` (`useApp`, `useHostStyleVariables`, `useHostFonts`, `useDocumentTheme`) and bundled into single-file HTML resources via `vite-plugin-singlefile` (`npm run build:widgets`, wired into `npm run build` and `npm run deploy`).
  - **Orders Table (`ui://stockroom/orders-table.html`, [orders-table.tsx](widgets/src/orders-table.tsx))**: Linked to `list_orders` via `registerAppTool` / `registerAppResource`; supports customer/product filtering and cursor pagination (`Next Page →`) through `app.callServerTool({ name: "list_orders", ... })`.
  - **Sales Chart (`ui://stockroom/sales-chart.html`, [sales-chart.tsx](widgets/src/sales-chart.tsx))**: Linked to `get_sales_summary`; renders a bar chart in PKR with `By Month`, `By Product`, and `By Customer` switcher buttons calling `get_sales_summary`.
  - **Order Entry Form (`ui://stockroom/order-form.html`, [order-form.tsx](widgets/src/order-form.tsx))**: Linked to `open_order_form` and `create_order`; lets the user submit a new order directly from the widget via `create_order` and displays the saved order confirmation.
- **`find_products` tool ([src/server.ts](src/server.ts))**: Searches the authenticated company's `public.products` and `public.categories` using PostgreSQL text search (`ILIKE ANY` + `to_tsvector`/`plainto_tsquery`) inside `forTenant(tenant, ..., { readOnly: true })` with explicit `org_id = $1` filtering, PostgreSQL RLS, and exact row-level citations (`table`, `orgId`, `productId`, `fields`).
- **Tests ([test/tenancy/tenancy.test.ts](test/tenancy/tenancy.test.ts), [test/tenancy/unit.test.ts](test/tenancy/unit.test.ts))**:
  - `npm run typecheck`, `npm run check:queries`, `npx vp test test/tenancy` (all 21 tenancy tests and 9 unit tests, including `ui://` resource listing/reading with `text/html;profile=mcp-app` and `find_products` isolation), `npm run check`, and `npm run build` all passed.
- **Deployment**: Deployed `learn-mcp-step-09` to `https://learn-mcp-step-09.sajidahaider889.workers.dev` (Version ID `55f22c63-1c0c-4b6b-bd06-1b8d3e73d039`).

## Client Verification

- **Claude (`claude.png`)**: Connected to `SajidaHaider889step09 MCP` (`https://learn-mcp-step-09.sajidahaider889.workers.dev/mcp`) as **Sajida Alpha** and verified all three widgets inline:
  - `List Orders` rendered the interactive **Sajida Alpha — Orders** table (50 order lines `#1105`–`#1120`, `PKR 381,280`, filters + `Next Page →`).
  - `Get Sales Summary` rendered the **Sajida Alpha — Sales by product** bar chart (`PKR 1,982,740`, `Cooking Oil 5L` at `PKR 622,730`, `By Month` / `By Product` / `By Customer` buttons).
  - `Open Order Form` rendered **Sajida Alpha — Order Entry** and submitted Order `#1121` for customer `#1` (`PKR 2,000`).
- **ChatGPT (`chatgpt.png`)**: Connected to `https://learn-mcp-step-09.sajidahaider889.workers.dev/mcp` as **Sajida Alpha** and verified all three widgets inline:
  - `Opened List Orders` rendered the interactive **Sajida Alpha — Orders** table (`#1105`–`#1121`, `PKR 377,500`, filters + `Next Page →`).
  - `Opened Get Sales Summary` rendered the **Sajida Alpha — Sales by product** bar chart (`PKR 1,984,740`).
  - `Open Order Form` rendered **Sajida Alpha — Order Entry** and submitted Order `#1122` for customer `#1` (`PKR 2,000`).

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** I learned how MCP Apps (`@modelcontextprotocol/ext-apps`) link tools to `ui://` HTML resources (`text/html;profile=mcp-app`) via `_meta.ui.resourceUri`, how React widgets adapt to host themes and call server tools back through `app.callServerTool`, and how to keep every widget scoped to the authenticated company via `forTenant` and RLS.
- **What was hard and how I got past it:** Bundling React widgets so they work inside both Claude and ChatGPT's strict iframe sandboxes without external CDN fetches required building self-contained single-file HTML bundles with `vite-plugin-singlefile` and importing them as raw strings before deploying to Cloudflare Workers.
- **What I will learn next on my own:** Before Step 10, I will answer the 15 practice questions without AI and explore how Skills over MCP can be served alongside MCP Apps widgets.
