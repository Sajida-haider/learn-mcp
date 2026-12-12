Live URL: https://learn-mcp-step-02.sajidahaider889.workers.dev/mcp

# Step 02 Notes — `learn-mcp-step-02`

## File Overview

- `package.json` — Defines scripts (`dev`, `build`, `deploy`, `typecheck`, `check`, `format`, `test`) and pins TypeScript 7, Zod 4, `agents`, `@modelcontextprotocol/server@2.4.0`, `cf`, `vite-plus`, and `@cloudflare/vitest-plugin`.
- `cloudflare.config.ts` — Typed Cloudflare configuration naming the Worker `learn-mcp-step-02`, setting `compatibilityDate` to `2026-12-11` (UTC), and binding the `NOTES` Workers KV namespace (`learn-mcp-step-02-notes`).
- `tsconfig.json` — Strict TypeScript 7 type-checking config (`noEmit: true`, `moduleResolution: "bundler"`, `isolatedModules: true`) including `.cloudflare/types` and `node` types.
- `vite.config.ts` — Configures `@cloudflare/vite-plugin` and `vite-plus` formatting/linting while ignoring `README.md` and `NOTES.md`.
- `vitest.config.ts` — Configures Vitest with `@cloudflare/vitest-plugin` (`config: true`) so tests run inside the Cloudflare Workers runtime.
- `src/notes-store.ts` — Workers KV persistence layer (`createNote`, `getNote`, `listNotes`, `deleteNote`) using `note:<id>` keys and KV key metadata for fast paginated summaries.
- `src/server.ts` — Exports `createServer()`, which creates a fresh stateless `McpServer` per request and registers `list_notes`, `get_note`, `create_note`, and `delete_note` with tight Zod 4 input/output schemas, structured content, safety annotations, and recoverable errors.
- `src/index.ts` — Creates `createMcpHandler(createServer)` once at module scope and routes `/mcp` requests.
- `src/bad-tool-example.ts` — Deliberately poorly designed `manage` tool example (not registered on the live server) for comparison.
- `TOOL_COMPARISON.md` — Side-by-side comparison explaining why the well-designed `notes` toolset outperforms the vague `manage` anti-pattern.
- `test/index.test.ts` — Workers runtime test suite verifying `/mcp` routing, tool schemas/annotations, KV CRUD + pagination/filtering, recoverable errors, and concurrent request isolation.

## Why Worker Memory Fails in Production

In production, Cloudflare Workers runs multiple isolated copies of your Worker across edge locations and spins isolates down when idle. Any `Map` or array kept in module memory lives only inside one isolate: a note saved during one request disappears on the next request if a different isolate answers or the isolate restarts. Storing notes in Workers KV (`env.NOTES`) puts them in a shared store every copy of the Worker can read. (KV is eventually consistent — writes and deletes can take up to ~60 seconds to propagate globally — which is acceptable for demo account notes before moving to Postgres in Step 5.)

## How Claude and ChatGPT Use `readOnlyHint` and `destructiveHint`

- **`readOnlyHint: true` (`list_notes`, `get_note`)**: Signals that calling the tool reads data without modifying state, allowing hosts like Claude and ChatGPT to treat them as read-only tools (visible in `claudemcp.png` under "Read-only tools").
- **`destructiveHint: true` (`delete_note`)**: Signals that the tool permanently removes data, so hosts categorize it under write/delete tools (`claudemcp.png`) and can prompt for confirmation before deleting.
- **`readOnlyHint: false, destructiveHint: false` (`create_note`)**: Signals a non-destructive write operation (adds a new note without deleting existing records).

## Client Verification & Practical Test Results

I tested my deployed Notes MCP connector (`https://learn-mcp-step-02.sajidahaider889.workers.dev/mcp`) in both **Claude** and **ChatGPT** with these six steps:

1. Created a note: `"My name is Sajida. I am learning MCP."`
2. Listed all my notes.
3. Read the note I created.
4. Listed all my notes again.
5. Deleted the note.
6. Listed all notes again to check if it was deleted.

- **Claude (`claude.png`, `claudemcp.png`):** Connected `Sajidahaider step 02 MCP` (no sign-in required). Claude categorized `get_note` and `list_notes` as read-only tools and `create_note` and `delete_note` as write/delete tools (`claudemcp.png`). In chat (`claude.png`), Claude created `note_4ce484c041bd`, listed it, fetched its full body, deleted it, and confirmed the final list was empty.
- **ChatGPT (`chatgpt.png`, `gptmcp.png`):** Connected in Developer Mode as `hackha_2` with Permission set to `Allow low-risk` (`gptmcp.png`). In chat (`chatgpt.png`), ChatGPT successfully created, listed, read, and deleted the note (`deleted: true`). In step 6, the final `list_notes` call still returned the deleted note right after deletion — this happens because Workers KV is eventually consistent, so a delete can take a short time to propagate across edge locations.

## How to Run, Inspect, Test, and Deploy

```bash
npm run typecheck
npm run check
npm test -- --run
npm run dev
npx @modelcontextprotocol/inspector
npm run deploy
```

## Practice Questions

Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D, 11 A, 12 C, 13 D, 14 C, 15 B.

## Reflection

- **What I learned:** I learned how to create, list, read and delete notes using MCP tools. I also learned about good tool descriptions, input schemas, structured outputs and annotations.
- **What was hard and how I got past it:** The delete test in ChatGPT was a little difficult because the note still appeared in the final list right after deletion. I checked the results and learned that Workers KV is eventually consistent.
- **What I will learn next on my own:** I will learn more about MCP resources, prompts and how AI assistants connect with external services.
