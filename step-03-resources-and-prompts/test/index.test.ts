import {
	CLIENT_CAPABILITIES_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { handler } from "../src/index.ts";

const MODERN_PROTOCOL_VERSION = "2026-07-28";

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

function buildMcpHeaders(method: string, mcpName?: string): Record<string, string> {
	const headers: Record<string, string> = {
		Host: "localhost",
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": MODERN_PROTOCOL_VERSION,
		"Mcp-Method": method,
	};
	if (mcpName) {
		headers["Mcp-Name"] = mcpName;
	}
	return headers;
}

async function mcpRequest<T>(
	method: string,
	params: Record<string, unknown> = {},
	id: number | string = 1,
): Promise<{ response: Response; payload: JsonRpcResponse<T> }> {
	const mcpName =
		typeof params.name === "string"
			? params.name
			: typeof params.uri === "string"
				? params.uri
				: undefined;

	const response = await exports.default.fetch("http://localhost/mcp", {
		method: "POST",
		headers: buildMcpHeaders(method, mcpName),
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

	const payload = await parseMcpResponse<T>(response);
	return { response, payload };
}

describe("learn-mcp-step-03", () => {
	it("returns 404 for routes other than /mcp", async () => {
		const response = await exports.default.fetch("http://localhost/health");
		expect(response.status).toBe(404);
	});

	it("advertises tools, resources with listChanged, and prompts via server/discover", async () => {
		const { response, payload } = await mcpRequest<{
			capabilities: {
				tools?: Record<string, unknown>;
				resources?: { listChanged?: boolean };
				prompts?: Record<string, unknown>;
			};
		}>("server/discover");

		expect(response.status).toBe(200);
		expect(payload.result?.capabilities.tools).toBeDefined();
		expect(payload.result?.capabilities.resources?.listChanged).toBe(true);
		expect(payload.result?.capabilities.prompts).toBeDefined();
	});

	it("exposes note://{id} resource template, lists created notes, and reads/errors cleanly", async () => {
		const templatesRes = await mcpRequest<{
			resourceTemplates: Array<{ uriTemplate: string; name: string }>;
		}>("resources/templates/list");
		expect(templatesRes.response.status).toBe(200);
		expect(
			templatesRes.payload.result?.resourceTemplates.some(
				(template) => template.uriTemplate === "note://{id}",
			),
		).toBe(true);

		const created = await mcpRequest<ToolCallResult>("tools/call", {
			name: "create_note",
			arguments: {
				account: "Karachi Foods",
				title: "Weekly pricing follow-up",
				body: "Ali asked for Q1 distributor price sheet by Friday.",
				category: "pricing",
			},
		});
		const note = created.payload.result?.structuredContent?.note as { id: string };
		const expectedUri = `note://${note.id}`;

		const listed = await mcpRequest<{
			resources: Array<{ uri: string; name: string; title?: string; mimeType?: string }>;
		}>("resources/list");
		expect(listed.response.status).toBe(200);
		const matchingResource = listed.payload.result?.resources.find((r) => r.uri === expectedUri);
		expect(matchingResource).toBeDefined();
		expect(matchingResource?.mimeType).toBe("text/plain");

		const readRes = await mcpRequest<{
			contents: Array<{ uri: string; text?: string; mimeType?: string }>;
		}>("resources/read", { uri: expectedUri });
		expect(readRes.response.status).toBe(200);
		expect(readRes.payload.result?.contents[0]?.uri).toBe(expectedUri);
		expect(readRes.payload.result?.contents[0]?.text).toContain("Karachi Foods");
		expect(readRes.payload.result?.contents[0]?.text).toContain("Q1 distributor price sheet");

		await mcpRequest<ToolCallResult>("tools/call", {
			name: "delete_note",
			arguments: { id: note.id },
		});

		const missingRead = await mcpRequest("resources/read", { uri: expectedUri });
		expect(missingRead.response.status).toBe(200);
		expect(missingRead.payload.error).toBeDefined();
	});

	it("lists summarize_notes prompt and builds messages with optional tag", async () => {
		const promptsRes = await mcpRequest<{
			prompts: Array<{
				name: string;
				arguments?: Array<{ name: string; required?: boolean }>;
			}>;
		}>("prompts/list");
		expect(promptsRes.response.status).toBe(200);
		const prompt = promptsRes.payload.result?.prompts.find((p) => p.name === "summarize_notes");
		expect(prompt).toBeDefined();
		expect(prompt?.arguments?.some((arg) => arg.name === "tag" && !arg.required)).toBe(true);

		const withoutTag = await mcpRequest<{
			messages: Array<{ role: string; content: { type: string; text: string } }>;
		}>("prompts/get", { name: "summarize_notes", arguments: {} });
		expect(withoutTag.response.status).toBe(200);
		expect(withoutTag.payload.result?.messages[0]?.role).toBe("user");
		expect(withoutTag.payload.result?.messages[0]?.content.text).toContain("list_notes");
		expect(withoutTag.payload.result?.messages[0]?.content.text).toContain("note://");

		const withTag = await mcpRequest<{
			messages: Array<{ role: string; content: { type: string; text: string } }>;
		}>("prompts/get", { name: "summarize_notes", arguments: { tag: "pricing" } });
		expect(withTag.response.status).toBe(200);
		expect(withTag.payload.result?.messages[0]?.content.text).toContain("pricing");
	});

	it("acknowledges subscriptions/listen for resourcesListChanged and calls notify.resourcesChanged on create/delete", async () => {
		const controller = new AbortController();
		const listenResponse = await exports.default.fetch("http://localhost/mcp", {
			method: "POST",
			signal: controller.signal,
			headers: {
				Host: "localhost",
				"Content-Type": "application/json",
				Accept: "text/event-stream, application/json",
				"MCP-Protocol-Version": MODERN_PROTOCOL_VERSION,
				"Mcp-Method": "subscriptions/listen",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 99,
				method: "subscriptions/listen",
				params: {
					notifications: {
						resourcesListChanged: true,
					},
					_meta: {
						[PROTOCOL_VERSION_META_KEY]: MODERN_PROTOCOL_VERSION,
						[CLIENT_CAPABILITIES_META_KEY]: {},
					},
				},
			}),
		});

		expect(listenResponse.status).toBe(200);
		expect(listenResponse.headers.get("content-type")).toContain("text/event-stream");
		const reader = listenResponse.body?.getReader();
		expect(reader).toBeDefined();

		const firstChunk = await reader!.read();
		const ackText = new TextDecoder().decode(firstChunk.value);
		expect(ackText).toContain("notifications/subscriptions/acknowledged");
		expect(ackText).toContain('"resourcesListChanged":true');

		controller.abort();
		await reader!.cancel().catch(() => {});

		const notifySpy = vi.spyOn(handler.notify, "resourcesChanged");
		try {
			const created = await mcpRequest<ToolCallResult>("tools/call", {
				name: "create_note",
				arguments: {
					account: "Lahore Distributors",
					title: "Notify spy check",
					body: "Confirming notify.resourcesChanged runs on create and delete.",
					category: "general",
				},
			});
			const createdNote = created.payload.result?.structuredContent?.note as { id: string };
			expect(notifySpy).toHaveBeenCalledTimes(1);

			await mcpRequest<ToolCallResult>("tools/call", {
				name: "delete_note",
				arguments: { id: createdNote.id },
			});
			expect(notifySpy).toHaveBeenCalledTimes(2);
		} finally {
			notifySpy.mockRestore();
		}
	});
});
