import {
	CLIENT_CAPABILITIES_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

const MODERN_PROTOCOL_VERSION = "2026-07-28";

interface JsonRpcSuccess<T = unknown> {
	jsonrpc: "2.0";
	id: number | string;
	result: T;
}

interface JsonRpcResponse<T = unknown> {
	jsonrpc: "2.0";
	id: number | string | null;
	result?: T;
	error?: { code: number; message: string; data?: unknown };
}

interface ToolCallResult {
	content: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
}

interface ListedTool {
	name: string;
	description?: string;
	outputSchema?: Record<string, unknown>;
	annotations?: {
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
		openWorldHint?: boolean;
	};
}

async function parseMcpResponse<T>(response: Response): Promise<JsonRpcResponse<T>> {
	const contentType = response.headers.get("content-type") ?? "";
	const bodyText = await response.text();

	if (contentType.includes("text/event-stream")) {
		const dataLines = bodyText
			.split("\n")
			.filter((line) => line.startsWith("data:"))
			.map((line) => line.slice(5).trim())
			.filter(Boolean);
		const lastPayload = dataLines.at(-1);
		if (!lastPayload) {
			throw new Error(`Empty SSE response body: ${bodyText}`);
		}
		return JSON.parse(lastPayload) as JsonRpcResponse<T>;
	}

	return JSON.parse(bodyText) as JsonRpcResponse<T>;
}

async function mcpRequest<T>(
	method: string,
	params: Record<string, unknown> = {},
	id: number | string = 1,
): Promise<{ response: Response; payload: JsonRpcSuccess<T> }> {
	const headers: Record<string, string> = {
		Host: "localhost",
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": MODERN_PROTOCOL_VERSION,
		"Mcp-Method": method,
	};
	if (typeof params.name === "string") {
		headers["Mcp-Name"] = params.name;
	}

	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers,
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			params: {
				...params,
				_meta: {
					[PROTOCOL_VERSION_META_KEY]: MODERN_PROTOCOL_VERSION,
					[CLIENT_CAPABILITIES_META_KEY]: {},
				},
			},
		}),
	});

	const payload = (await parseMcpResponse<T>(response)) as JsonRpcSuccess<T>;
	return { response, payload };
}

describe("learn-mcp-step-02", () => {
	it("returns 404 for routes other than /mcp", async () => {
		const response = await exports.default.fetch("http://localhost/health");
		expect(response.status).toBe(404);
	});

	it("lists the four notes tools with descriptions, output schemas, and safety annotations", async () => {
		const { response, payload } = await mcpRequest<{ tools: ListedTool[] }>("tools/list");
		expect(response.status).toBe(200);

		const toolsByName = new Map(payload.result.tools.map((tool) => [tool.name, tool]));
		expect([...toolsByName.keys()].sort()).toEqual([
			"create_note",
			"delete_note",
			"get_note",
			"list_notes",
		]);

		const listNotes = toolsByName.get("list_notes");
		const getNote = toolsByName.get("get_note");
		const createNote = toolsByName.get("create_note");
		const deleteNote = toolsByName.get("delete_note");

		expect(listNotes?.annotations?.readOnlyHint).toBe(true);
		expect(listNotes?.annotations?.destructiveHint).toBe(false);
		expect(getNote?.annotations?.readOnlyHint).toBe(true);
		expect(getNote?.annotations?.destructiveHint).toBe(false);
		expect(createNote?.annotations?.readOnlyHint).toBe(false);
		expect(createNote?.annotations?.destructiveHint).toBe(false);
		expect(deleteNote?.annotations?.readOnlyHint).toBe(false);
		expect(deleteNote?.annotations?.destructiveHint).toBe(true);

		for (const tool of toolsByName.values()) {
			expect(tool.description?.length).toBeGreaterThan(30);
			expect(tool.outputSchema).toBeDefined();
		}
	});

	it("creates, lists, reads, filters, and deletes notes in KV", async () => {
		const created1 = await mcpRequest<ToolCallResult>("tools/call", {
			name: "create_note",
			arguments: {
				account: "Karachi Foods",
				title: "Price list follow-up",
				body: "Called Ali at Karachi Foods; wants updated wholesale price list on Friday.",
				category: "pricing",
			},
		});
		expect(created1.response.status).toBe(200);
		expect(created1.payload.result.isError).not.toBe(true);

		const note1 = created1.payload.result.structuredContent?.note as {
			id: string;
			account: string;
			category: string;
		};
		expect(note1.id).toMatch(/^note_[a-z0-9-]+$/);
		expect(note1.account).toBe("Karachi Foods");
		expect(note1.category).toBe("pricing");

		const created2 = await mcpRequest<ToolCallResult>("tools/call", {
			name: "create_note",
			arguments: {
				account: "Lahore Traders",
				title: "Invoice support ticket",
				body: "Helped Fatima check invoice #408 status.",
				category: "support",
			},
		});
		expect(created2.response.status).toBe(200);
		const note2 = created2.payload.result.structuredContent?.note as { id: string };

		const listedPricing = await mcpRequest<ToolCallResult>("tools/call", {
			name: "list_notes",
			arguments: { category: "pricing", account: "karachi" },
		});
		expect(listedPricing.response.status).toBe(200);
		const listedNotes = listedPricing.payload.result.structuredContent?.notes as Array<{
			id: string;
		}>;
		expect(listedNotes.some((n) => n.id === note1.id)).toBe(true);
		expect(listedNotes.some((n) => n.id === note2.id)).toBe(false);

		const fetched = await mcpRequest<ToolCallResult>("tools/call", {
			name: "get_note",
			arguments: { id: note1.id },
		});
		expect(fetched.response.status).toBe(200);
		expect(fetched.payload.result.isError).not.toBe(true);
		const fetchedNote = fetched.payload.result.structuredContent?.note as { body: string };
		expect(fetchedNote.body).toContain("Karachi Foods");

		const deleted = await mcpRequest<ToolCallResult>("tools/call", {
			name: "delete_note",
			arguments: { id: note1.id },
		});
		expect(deleted.response.status).toBe(200);
		expect(deleted.payload.result.structuredContent?.deleted).toBe(true);

		const missingAfterDelete = await mcpRequest<ToolCallResult>("tools/call", {
			name: "get_note",
			arguments: { id: note1.id },
		});
		expect(missingAfterDelete.response.status).toBe(200);
		expect(missingAfterDelete.payload.result.isError).toBe(true);
		expect(missingAfterDelete.payload.result.content[0]?.text).toContain("list_notes");

		await mcpRequest<ToolCallResult>("tools/call", {
			name: "delete_note",
			arguments: { id: note2.id },
		});
	});

	it("paginates list_notes with limit and cursor", async () => {
		const createdIds: string[] = [];
		for (let i = 1; i <= 3; i += 1) {
			const res = await mcpRequest<ToolCallResult>("tools/call", {
				name: "create_note",
				arguments: {
					account: `Page Account ${i}`,
					title: `Pagination note ${i}`,
					body: `Body for pagination test ${i}`,
					category: "general",
				},
			});
			const note = res.payload.result.structuredContent?.note as { id: string };
			createdIds.push(note.id);
		}

		const page1 = await mcpRequest<ToolCallResult>("tools/call", {
			name: "list_notes",
			arguments: { limit: 2 },
		});
		expect(page1.payload.result.structuredContent?.count).toBe(2);
		const hasMore = page1.payload.result.structuredContent?.hasMore as boolean;
		const nextCursor = page1.payload.result.structuredContent?.nextCursor as string | null;
		expect(hasMore).toBe(true);
		expect(typeof nextCursor).toBe("string");

		const page2 = await mcpRequest<ToolCallResult>("tools/call", {
			name: "list_notes",
			arguments: { limit: 2, cursor: nextCursor ?? undefined },
		});
		const page2Count = page2.payload.result.structuredContent?.count as number;
		expect(page2Count).toBeGreaterThanOrEqual(1);

		for (const id of createdIds) {
			await mcpRequest<ToolCallResult>("tools/call", {
				name: "delete_note",
				arguments: { id },
			});
		}
	});

	it("returns recoverable errors for missing notes and rejects invalid note IDs", async () => {
		const missingDelete = await mcpRequest<ToolCallResult>("tools/call", {
			name: "delete_note",
			arguments: { id: "note_doesnotexist" },
		});
		expect(missingDelete.response.status).toBe(200);
		expect(missingDelete.payload.result.isError).toBe(true);
		expect(missingDelete.payload.result.content[0]?.text).toContain("list_notes");

		const invalidIdCall = await mcpRequest<ToolCallResult>("tools/call", {
			name: "get_note",
			arguments: { id: "bad-id-without-prefix" },
		});
		expect(invalidIdCall.response.status).toBe(200);
		expect(invalidIdCall.payload.result.isError).toBe(true);
	});

	it("handles 10 concurrent create_note and get_note calls without mixing request data", async () => {
		const accounts = Array.from({ length: 10 }, (_, index) => `Concurrent-Account-${index + 1}`);

		const createResults = await Promise.all(
			accounts.map((account, index) =>
				mcpRequest<ToolCallResult>(
					"tools/call",
					{
						name: "create_note",
						arguments: {
							account,
							title: `Concurrent note ${index + 1}`,
							body: `Unique body for ${account}`,
							category: "call",
						},
					},
					index + 1,
				),
			),
		);

		const createdNotes = createResults.map(({ payload }, index) => {
			expect(payload.id).toBe(index + 1);
			expect(payload.result.isError).not.toBe(true);
			const note = payload.result.structuredContent?.note as { id: string; account: string };
			expect(note.account).toBe(accounts[index]);
			return note;
		});

		const readResults = await Promise.all(
			createdNotes.map((note, index) =>
				mcpRequest<ToolCallResult>(
					"tools/call",
					{
						name: "get_note",
						arguments: { id: note.id },
					},
					index + 100,
				),
			),
		);

		readResults.forEach(({ payload }, index) => {
			expect(payload.id).toBe(index + 100);
			const note = payload.result.structuredContent?.note as {
				id: string;
				account: string;
				body: string;
			};
			expect(note.id).toBe(createdNotes[index]?.id);
			expect(note.account).toBe(accounts[index]);
			expect(note.body).toContain(accounts[index]);
		});

		await Promise.all(
			createdNotes.map((note) =>
				mcpRequest<ToolCallResult>("tools/call", {
					name: "delete_note",
					arguments: { id: note.id },
				}),
			),
		);
	});
});
