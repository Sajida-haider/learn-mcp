import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately badly designed tool example for Step 02 comparison only.
 * Not registered on the live server.
 *
 * Problems demonstrated:
 * 1. Vague name (`manage`) that collides with unrelated tasks and misses user search keywords ("note", "account").
 * 2. No description, so the model has to guess what the tool does, what inputs it expects, and when not to call it.
 * 3. Combines read and write/delete actions in one tool, preventing proper `readOnlyHint` / `destructiveHint` annotations.
 * 4. Loose `z.string()` inputs with no enum, format, or length limits.
 * 5. No `outputSchema` or `structuredContent`, and throws raw exceptions instead of recoverable MCP errors.
 */
export function registerBadNoteToolExample(
	server: McpServer,
	notesStore: Map<string, string>,
): void {
	server.registerTool(
		"manage",
		{
			inputSchema: z.object({
				action: z.string(),
				id: z.string().optional(),
				data: z.string().optional(),
			}),
		},
		async ({ action, id, data }) => {
			if (action === "get") {
				if (!id || !notesStore.has(id)) {
					throw new Error("ERR_404");
				}
				return { content: [{ type: "text", text: notesStore.get(id) ?? "" }] };
			}
			if (action === "add") {
				const key = String(Date.now());
				notesStore.set(key, data ?? "");
				return { content: [{ type: "text", text: "ok" }] };
			}
			throw new Error("unknown");
		},
	);
}
