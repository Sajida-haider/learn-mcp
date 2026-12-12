Live URL: https://learn-mcp-step-03.sajidahaider889.workers.dev/mcp

# Step 03 Notes — `learn-mcp-step-03`

## File Overview

- `package.json` — Configures `learn-mcp-step-03` scripts (`dev`, `build`, `deploy`, `check`, `format`, `test`, `typecheck`) with TypeScript 7, Zod 4, `agents`, `@modelcontextprotocol/server@2.4.0`, `cf`, `vite-plus`, and `@cloudflare/vitest-plugin`.
- `cloudflare.config.ts` — Typed config naming Worker `learn-mcp-step-03`, setting `compatibilityDate: "2026-12-11"`, and binding `NOTES` (Workers KV).
- `src/notes-store.ts` — Shared Workers KV persistence (`createNote`, `getNote`, `listNotes`, `deleteNote`).
- `src/server.ts` — Builds a fresh stateless `McpServer` per request with `capabilities.resources.listChanged: true`, the four notes tools, the `note://{id}` resource template (`resources/list`, `resources/read`, ID completion), and the `summarize_notes` prompt.
- `src/index.ts` — Creates `createMcpHandler` once at module scope and triggers `handler.notify.resourcesChanged()` whenever a note is created or deleted.
- `test/index.test.ts` — Verifies `server/discover`, `resources/templates/list`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`, and live `notifications/resources/list_changed` delivery over `subscriptions/listen`.

## The Three MCP Primitives & Who Controls Each

- **Tools** (`list_notes`, `get_note`, `create_note`, `delete_note`): **Model-controlled** — the LLM decides when to call them based on tool names, descriptions, and schemas.
- **Resources** (`note://{id}`): **Application-controlled** — the host app or user chooses which read-only URI to attach to the conversation context.
- **Prompts** (`summarize_notes`): **User-controlled** — the user picks a named message template (for example from a slash menu) and fills in its string arguments.

## Resource List-Changed Notifications & `subscriptions/listen`

When `create_note` or `delete_note` runs, `src/index.ts` calls `handler.notify.resourcesChanged()`. That publishes `notifications/resources/list_changed` on the handler's in-memory `ServerEventBus`, which only reaches clients that hold an open `subscriptions/listen` SSE stream **on that same handler instance** (same process/isolate). Across multiple production Worker isolates, an event published in isolate A does not cross to isolate B without an external pub/sub or Durable Object bus (and in strict Workers runtime isolation, writing to another request's open stream across requests is blocked by `workerd`'s single-request I/O guard — which is why durable cross-request streams move to Durable Objects / Events in later steps, while for Step 03 `handler.notify.resourcesChanged()` wires up the protocol contract and clients also refresh on `resources/list`).

### Watch the notification live with two `curl` commands against `npm run dev`

1. Start the local server in terminal 1:
   ```bash
   npm run dev
   ```
2. Open a `subscriptions/listen` SSE stream (terminal 2 — keep it running):
   ```bash
   curl -N -X POST http://localhost:8787/mcp \
     -H "Content-Type: application/json" \
     -H "Accept: text/event-stream, application/json" \
     -H "MCP-Protocol-Version: 2026-07-28" \
     -H "Mcp-Method: subscriptions/listen" \
     -d '{
       "jsonrpc": "2.0",
       "id": 1,
       "method": "subscriptions/listen",
       "params": {
         "notifications": { "resourcesListChanged": true },
         "_meta": {
           "io.modelcontextprotocol/protocolVersion": "2026-07-28",
           "io.modelcontextprotocol/clientCapabilities": {}
         }
       }
     }'
   ```
3. In terminal 3, create a note while terminal 2 is still open, and watch `notifications/resources/list_changed` appear in terminal 2:
   ```bash
   curl -X POST http://localhost:8787/mcp \
     -H "Content-Type: application/json" \
     -H "Accept: application/json, text/event-stream" \
     -H "MCP-Protocol-Version: 2026-07-28" \
     -H "Mcp-Method: tools/call" \
     -H "Mcp-Name: create_note" \
     -d '{
       "jsonrpc": "2.0",
       "id": 2,
       "method": "tools/call",
       "params": {
         "name": "create_note",
         "arguments": {
           "account": "Karachi Foods",
           "title": "Demo note",
           "body": "Testing resource list_changed stream.",
           "category": "call"
         },
         "_meta": {
           "io.modelcontextprotocol/protocolVersion": "2026-07-28",
           "io.modelcontextprotocol/clientCapabilities": {}
         }
       }
     }'
   ```

## Why MCP Prompts Are Rarely Used Today (vs. Skills over MCP in Step 10)

MCP prompts remain in the spec, but few hosts expose them consistently and users rarely want to remember slash commands for every connector. Instead, modern servers ship reusable procedures as **Skills over MCP (`skill://`)** (Step 10):
- **Who picks it:** Prompts are **user-picked** from a UI menu; skills are **model-discovered and model-loaded** when the user's request matches the skill's description.
- **When it loads:** Prompts inject fixed template messages when the user triggers them; skills stay out of context until the model reads the `skill://` resource on demand.
- **Portability:** Clients vary in whether they render MCP prompts in their UI, whereas skills work across clients because they build on standard resources (`resources/read`) and tool flows.

## Feature Audit: Tool, Resource, or Prompt?

| Feature | Primitive | Why It Belongs Here | Should Anything Move? |
| --- | --- | --- | --- |
| `list_notes` | Tool | Model searches/filters by `category`, `account`, and pagination cursor mid-conversation. | Keep as tool. |
| `get_note` | Tool | Fallback path so the model can fetch a note by ID even in clients that do not expose resources in UI. | Keep as tool. |
| `create_note` | Tool | Mutates KV state; requires schema validation and non-read-only annotations. | Keep as tool. |
| `delete_note` | Tool | Destructive mutation; requires `destructiveHint: true` confirmation support. | Keep as tool. |
| `note://{id}` | Resource + Template | Read-only account record with a stable URI that reps can explicitly attach to a chat. | Keep as resource (add tenant auth check in Step 4). |
| `summarize_notes` | Prompt | Ready-made summary workflow triggered by a manager with an optional `tag`. | Candidate to move to a `skill://` skill in Step 10 so the model can invoke the summary workflow automatically. |

## Client Verification & Screenshots

- **Claude (`claude.png`, `claudemcp_03.png`):** Connected `https://learn-mcp-step-03.sajidahaider889.workers.dev/mcp` as `Sajidahaiderstep03 MCP` (`claudemcp_03.png`, showing read-only tools `get_note`, `list_notes` and write/delete tools `create_note`, `delete_note`). Tested creating a follow-up note for Karachi Traders (`note_e2f6821540c7`, `claude.png`).
- **ChatGPT (`chatgpt.png`, `chatgptmcp_03.png`):** Connected in Developer Mode as `hacka_step03` (`chatgptmcp_03.png`, Permission: `Allow low-risk`). Tested saving a follow-up note (`note_baf13919ac79`, `chatgpt.png`). ChatGPT today surfaces the connector's tools (`create_note`, `list_notes`, `get_note`, `delete_note`) directly in chat rather than a separate resources/prompts picker UI, so keeping tools alongside resources and prompts ensures the notes stay accessible in ChatGPT.
- **MCP Inspector (`Mcp_inspector.png`):** Connected to `learn-mcp-step-03` (`https://learn-mcp-step-03.sajidahaider889.workers.dev/mcp`), inspected the `note://{id}` template, and ran `resources/read` on `note://note_baf13919ac79`, returning its full `text/plain` content.

## How to Test Resources and Prompts in Clients & Inspector

- **claude.ai / Claude Desktop:** Connect your Step 03 `/mcp` URL under **Customize → Connectors**. Look in the chat **+** / attach menu for connector **Resources** (`note://...`) and **Prompts** (`/summarize_notes`). Keep tools enabled as well since client resource/prompt UI varies by surface.
- **ChatGPT (Custom MCP Server):** Connect your Step 03 `/mcp` URL in Developer Mode. ChatGPT primarily invokes the connector's tools (`list_notes`, `get_note`, `create_note`, `delete_note`) when asked to summarize or read notes.
- **MCP Inspector (to test resources and prompts directly):**
  ```bash
  npx @modelcontextprotocol/inspector
  ```
  Select **Streamable HTTP**, connect to `http://localhost:8787/mcp` (or `https://learn-mcp-step-03.sajidahaider889.workers.dev/mcp`), open the **Resources** tab (`List Resources` → read `note://...`), then open the **Prompts** tab (`List Prompts` → run `summarize_notes` with `tag: "pricing"`).

## Practice Questions

Practice: 1 D, 2 A, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D, 10 B, 11 C, 12 B, 13 A, 14 D, 15 A.

## Reflection

- **What I learned:** I learned the difference between the three MCP primitives. Tools are selected by the model, resources are attached by the app or user, and prompts are selected by the user. I also learned how notes can be shared as resources using `note://{id}` and how the `summarize_notes` prompt works.

- **What was hard and how I got past it:** Understanding the difference between tools, resources and prompts was a little difficult. I reviewed the examples and tested the features to understand how each one works.

- **What I will learn next on your own:** I will learn the basics of authentication, Better Auth and D1 database before starting Step 04. I will also read the official documentation to understand how to protect users' data.
