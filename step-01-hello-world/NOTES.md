Live URL: https://learn-mcp-step-01.sajidahaider889.workers.dev/mcp

# Step 01 Notes — `learn-mcp-step-01`

## File Overview

- `package.json` — Defines the `learn-mcp-step-01` scripts (`dev`, `build`, `deploy`, `typecheck`, `check`, `test`) and dependencies (`agents`, `@modelcontextprotocol/server@2.4.0`, `zod`, TypeScript 7, `cf` CLI, `vite-plus`, and `@cloudflare/vitest-plugin`).
- `cloudflare.config.ts` — Typed Cloudflare configuration naming the Worker `learn-mcp-step-01`, setting `compatibilityDate` to `2026-12-11` (UTC, with Node.js compatibility enabled by default), and pointing to `./src/index.ts`.
- `tsconfig.json` — Strict TypeScript 7 type-checking config (`noEmit: true`, `moduleResolution: "bundler"`, `isolatedModules: true`) including `.cloudflare/types` and `node` types.
- `vite.config.ts` — Configures `@cloudflare/vite-plugin` and `vite-plus` formatting/linting while keeping `README.md` and `NOTES.md` ignored by the formatter.
- `vitest.config.ts` — Configures Vitest with `@cloudflare/vitest-plugin` (`config: true`) so tests execute inside the Cloudflare Workers runtime.
- `src/server.ts` — Exports `createServer()`, which builds a fresh `McpServer` per request and registers the `greet` and `get_time` tools with Zod 4 input and output schemas.
- `src/index.ts` — Creates `createMcpHandler(createServer)` once at module level and delegates Worker `fetch` requests to serve the stateless `/mcp` endpoint.
- `test/index.test.ts` — Tests `/mcp` routing, `tools/list`, 20 concurrent `greet` calls, and `get_time` (UTC, `Asia/Karachi`, and invalid timezone error handling).

## How to Run, Inspect, Test, and Deploy

1. **Type-check, lint/format check, and test:**
   ```bash
   npm run typecheck
   npm run check
   npm test -- --run
   ```
2. **Run locally:**
   ```bash
   npm run dev
   ```
   This starts the Worker locally (typically at `http://localhost:8787/mcp` or the URL printed in the terminal).
3. **Inspect with MCP Inspector:**
   ```bash
   npx @modelcontextprotocol/inspector
   ```
   Choose **Streamable HTTP** transport, connect to your local `/mcp` URL (or deployed `https://.../mcp` URL), list tools, and call `greet` and `get_time`.
4. **Sign in to Cloudflare and deploy:**
   ```bash
   npx cf auth login
   npm run deploy
   ```
   Update the `Live URL:` line at the top of this file with the deployed `https://learn-mcp-step-01.<subdomain>.workers.dev/mcp` URL.

## Why `McpServer` Must Be Created Per Request (Not at Module Level)

`createMcpHandler` is created once at module level because it holds no request state. Inside it, the `createServer` factory builds a fresh `McpServer` for every incoming HTTP request. If `McpServer` were created once at module level instead, all concurrent requests handled by the same Worker isolate would share one `McpServer` instance and its bound `transport`/request context — causing `assertNotServing` errors ("still serving another request") or mixing request state and responses across users.

## Client Verification & Screenshots

- **Claude (`claude.png`, `claude-connector.png`):** Connected `https://learn-mcp-step-01.sajidahaider889.workers.dev/mcp` as a custom connector (`Sajidahaider MCP`) with no sign-in required; verified both `greet` and `get_time` tools appear and calling `greet` returns `Hello, Sajida! Welcome to Stockroom's MCP server.`
- **ChatGPT (`chatgpt.png`, `chatgpt-connector.png`):** Connected `https://learn-mcp-step-01.sajidahaider889.workers.dev/mcp` as a custom MCP app (`hackha-1`) in Developer Mode; verified `greet` returns `Hello, Sajida! Welcome to Stockroom's MCP server.` and `get_time` returns the current `Asia/Karachi` time.

## Practice Questions

Practice: 1 B, 2 D, 3 A, 4 C, 5 A, 6 C, 7 B, 8 D, 9 B, 10 C, 11 D, 12 C, 13 A, 14 A, 15 D.

## Reflection

- **What I learned:** I learned how to build and deploy a remote MCP server using Cloudflare Workers. I learned how to create tools like `greet` and `get_time`, and connect my server with Claude and ChatGPT.

- **What was hard and how I got past it:** Understanding how the MCP server works and how to connect it with Claude and ChatGPT was a little difficult. I followed the steps, tested the tools and checked the results to understand everything.

- **What I will learn next on my own:** I will learn more about MCP tools, resources, prompts and how to build more useful AI applications.
