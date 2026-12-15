Live URL: https://learn-mcp-step-05.sajidahaider889.workers.dev/mcp

# Step 05 Notes — `learn-mcp-step-05`

## File Overview

- `db/migrations/` — Numbered SQL: the flat spreadsheet, then 1NF, 2NF and 3NF.
- `db/anomalies.sql` — Update, insert and delete anomalies in the flat table (each rolls back).
- `scripts/migrate.mjs` — Applies each migration once, in order, and records it in `schema_migrations`.
- `scripts/seed-company.mjs` — Copies the demo sales into my company.
- `src/db.ts` — One `pg` connection per tool call, inside a `READ ONLY` transaction, with an error listener.
- `src/questions.ts` — The fixed, parameterized queries. The model never writes SQL.
- `src/server.ts` — `describe_schema`, `answer_business_question` and `compare_designs`.
- D1 is still used for sign-in only. The KV notes tools are removed.

## The Flat Table

`staging.flat_sales` has one row per order line and repeats the customer's name, email and city and the product's name, category and price. Four orders put two products in one cell.

| Anomaly | Example |
| --- | --- |
| Update | Changing the city on one row leaves the customer with two cities. |
| Insert | A new product cannot be added until someone orders it. |
| Delete | Deleting a customer's orders also erases the customer. |

## 1NF: one value per cell

- **Broken by:** `product_name`, `category`, `unit_price`, `quantity` holding lists such as `"2, 3"`.
- **Fix (`002`):** each item becomes its own row in `nf1.order_lines`, keyed by `(org_id, order_no, product_name)`.

## 2NF: every column depends on the whole key

- **Broken by:** `order_date` and `customer_*` depend only on the order; `category` depends only on the product.
- **Fix (`003`):** split into `nf2.orders`, `nf2.products` and `nf2.order_items`.

## 3NF: no column depends on another non-key column

- **Broken by:** `customer_name` and `customer_city` depend on `customer_email`. Category names are repeated on products.
- **Fix (`004`):** `customers`, `categories`, `products`, `orders`, `order_items`. Every key and foreign key includes `org_id`, so no row can point at another company's row.
- **Copy kept on purpose:** `order_items.unit_price` is the price at the time of sale, so old orders do not change when the catalog price does.
- A customer with two cities keeps the city from their latest order.

## ER Diagram

```mermaid
erDiagram
    customers ||--o{ orders : places
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "sold as"
    categories ||--o{ products : groups
    customers {
        text org_id PK
        int customer_id PK
        text name
        text email
        text city
    }
    orders {
        text org_id PK
        int order_id PK
        int customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        int order_id PK
        int product_id PK
        int quantity
        numeric unit_price
    }
    products {
        text org_id PK
        int product_id PK
        int category_id FK
        text name
        numeric list_price
    }
    categories {
        text org_id PK
        int category_id PK
        text name
    }
```

## Client Verification

- **Claude (`claude.png`):** Connected `Sajidahaider889-step05MCP` to the live URL, ran `describe_schema`, answered business questions (`Indus Traders` top in November 2026, top 10 products, monthly revenue chart), and compared flat vs normalized designs for `Karachi Foods` (`Karachi | Lahore` vs `Lahore`).
- **ChatGPT (`chatgpt.png`):** Connected `Hacka Step 05` to the live URL, ran `describe_schema` for the 5 normalized tables and 1NF/2NF/3NF explanation, and queried sales for `sajida haider's Company`.

## Reflection

- **What I learned:** I learned how to move business data out of KV into Neon Postgres, normalize a flat spreadsheet from 1NF to 3NF while keeping `unit_price` on `order_items` on purpose, and expose fixed parameterized queries scoped by `org_id` without letting the model write SQL.
- **What was hard and how I got past it:** Setting up separate Neon branches, getting `pg` working inside the Vitest Workers runtime (`deps.optimizer.ssr` + Node built-in externals in `vitest.config.ts`), fixing a pooled-connection `TEMP TABLE` clash in tests, and getting ChatGPT to actually invoke the Step 05 MCP connector instead of answering from general knowledge were tricky—we fixed the test config and verified live tool calls in both clients.
- **What I will learn next on my own:** Before Step 06, I will practice Hyperdrive connection pooling and Postgres row-level security (RLS) concepts on my own.
