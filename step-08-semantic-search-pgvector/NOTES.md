# Step 08: Search by Meaning with pgvector

Live URL: https://learn-mcp-step-08.sajidahaider889.workers.dev/mcp

## What is in place

- **Database Migration (`migrations/0003_pgvector.sql`)**: Enabled `vector` extension on Neon, created `policy_documents` and `policy_passages` tables with `vector(1024)` column for `bge-m3` embeddings, and added RLS policies.
- **Semantic Search Tools (`src/server.ts`)**:
  - `search_sales_policy`: Embeds queries via Cloudflare Workers AI (`@cf/baai/bge-m3`) and searches policy passages with cosine similarity, returning cited excerpts or abstaining when no relevant policy matches.
  - `find_products`: Semantic product search over product descriptions.
  - `add_policy_document`: Admin tool to add and embed new policy documents.
- **Evaluation Set (`evals/retrieval.json`)**: 12 evaluation questions (6 per company) testing policy retrieval, product search, and abstention behavior.
- **Deployment**: Deployed successfully as `learn-mcp-step-08` on Cloudflare Workers with `AUTH_DB`, `SETTINGS_KV`, `HYPERDRIVE`, and `AI` bindings.

## Client Verification

- **ChatGPT (`chatgpt.png`)**: Verified successfully connecting to the MCP server endpoint (`/mcp`), authenticating, and executing `search_sales_policy` and `find_products` queries with proper multi-tenant isolation and policy citations.

## Reflection

- **What I learned:** I learned how to integrate Cloudflare Workers AI (`bge-m3`) and Neon's `pgvector` extension to perform semantic similarity search inside an MCP server while maintaining strict multi-tenant row-level security (RLS).
- **What was hard and how I got past it:** Ensuring the vector dimensions (1024) matched perfectly between the Workers AI embedding model and the PostgreSQL table column, and wiring the `env.AI` binding correctly in `cloudflare.config.ts` for deployment.
- **What I will learn next on my own:** Before Step 09, I will explore building rich generative UI MCP Apps with React and integrating client-side tool rendering.
