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

interface ToolCallResult {
	content: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
}

async function parseMcpResponse<T>(response: Response): Promise<JsonRpcSuccess<T>> {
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
		return JSON.parse(lastPayload) as JsonRpcSuccess<T>;
	}

	return JSON.parse(bodyText) as JsonRpcSuccess<T>;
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

	const payload = await parseMcpResponse<T>(response);
	return { response, payload };
}

describe("learn-mcp-step-01", () => {
	it("returns 404 for routes other than /mcp", async () => {
		const response = await exports.default.fetch("http://localhost/health");
		expect(response.status).toBe(404);
	});

	it("lists greet and get_time tools", async () => {
		const { response, payload } = await mcpRequest<{
			tools: Array<{ name: string }>;
		}>("tools/list");

		expect(response.status, JSON.stringify(payload)).toBe(200);
		const toolNames = payload.result.tools.map((tool) => tool.name);
		expect(toolNames).toContain("greet");
		expect(toolNames).toContain("get_time");
	});

	it("handles 20 concurrent greet calls without mixing names", async () => {
		const names = Array.from({ length: 20 }, (_, index) => `Learner-${index + 1}`);

		const results = await Promise.all(
			names.map((name, index) =>
				mcpRequest<ToolCallResult>(
					"tools/call",
					{
						name: "greet",
						arguments: { name },
					},
					index + 1,
				),
			),
		);

		results.forEach(({ response, payload }, index) => {
			const expectedName = names[index];
			expect(response.status, JSON.stringify(payload)).toBe(200);
			expect(payload.id).toBe(index + 1);
			expect(payload.result.isError).not.toBe(true);

			const text = payload.result.content[0]?.text ?? "";
			expect(text).toContain(expectedName);

			for (const otherName of names) {
				if (otherName !== expectedName) {
					expect(text).not.toContain(`${otherName}!`);
				}
			}
		});
	});

	it("returns current time for UTC and specific IANA timezones, and handles invalid timezones", async () => {
		const utcCall = await mcpRequest<ToolCallResult>("tools/call", {
			name: "get_time",
			arguments: {},
		});
		expect(utcCall.response.status).toBe(200);
		expect(utcCall.payload.result.isError).not.toBe(true);
		expect(utcCall.payload.result.structuredContent?.timezone).toBe("UTC");

		const karachiCall = await mcpRequest<ToolCallResult>("tools/call", {
			name: "get_time",
			arguments: { timezone: "Asia/Karachi" },
		});
		expect(karachiCall.response.status).toBe(200);
		expect(karachiCall.payload.result.isError).not.toBe(true);
		expect(karachiCall.payload.result.structuredContent?.timezone).toBe("Asia/Karachi");

		const invalidCall = await mcpRequest<ToolCallResult>("tools/call", {
			name: "get_time",
			arguments: { timezone: "Mars/Olympus_Mons" },
		});
		expect(invalidCall.response.status).toBe(200);
		expect(invalidCall.payload.result.isError).toBe(true);
		expect(invalidCall.payload.result.content[0]?.text).toContain("Invalid IANA timezone");
	});
});
