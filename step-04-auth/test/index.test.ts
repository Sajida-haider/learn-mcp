import {
	CLIENT_CAPABILITIES_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";
import migrationSql from "../migrations/0001_better_auth.sql?raw";
import { fetchClientMetadataResource } from "../src/cimd-fetch.ts";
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

function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function createPkceChallenge(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	return base64UrlEncode(new Uint8Array(digest));
}

function extractCookies(response: Response, jar: Map<string, string>): void {
	const headers = response.headers as Headers & { getSetCookie?: () => string[] };
	const setCookies = headers.getSetCookie?.() ?? [];
	for (const raw of setCookies) {
		const [nameValue] = raw.split(";");
		const eqIdx = nameValue.indexOf("=");
		if (eqIdx > 0) {
			jar.set(nameValue.slice(0, eqIdx).trim(), nameValue.slice(eqIdx + 1).trim());
		}
	}
}

function cookieHeader(jar: Map<string, string>): string {
	return Array.from(jar.entries())
		.map(([k, v]) => `${k}=${v}`)
		.join("; ");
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
	token: string,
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

	const headers: Record<string, string> = {
		Host: "localhost",
		Authorization: `Bearer ${token}`,
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
		"MCP-Protocol-Version": MODERN_PROTOCOL_VERSION,
		"Mcp-Method": method,
	};
	if (mcpName) {
		headers["Mcp-Name"] = mcpName;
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

/**
 * Registers a user and completes the full Better Auth OAuth 2.1 PKCE + consent flow
 * against the Worker to obtain a real audience-bound JWT access token.
 */
async function signUpAndGetToken(userInput: {
	name: string;
	email: string;
	password: string;
}): Promise<{ userId: string; accessToken: string; orgId: string }> {
	const jar = new Map<string, string>();

	// 1. Register an OAuth client via Dynamic Client Registration fallback.
	const regRes = await exports.default.fetch("http://localhost/api/auth/oauth2/register", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			client_name: "Test MCP Client",
			redirect_uris: ["http://127.0.0.1:9999/callback"],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
			application_type: "native",
		}),
	});
	expect(regRes.status).toBe(201);
	const clientData = (await regRes.json()) as { client_id: string };

	// 2. Sign up the user (triggers personal company creation hook).
	const signUpRes = await exports.default.fetch("http://localhost/api/auth/sign-up/email", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(userInput),
	});
	expect(signUpRes.status).toBe(200);
	extractCookies(signUpRes, jar);
	const signUpJson = (await signUpRes.json()) as { user: { id: string } };

	// 3. Start OAuth /authorize with PKCE and resource=http://localhost/mcp.
	const verifier = "verifier_" + crypto.randomUUID().replace(/-/g, "") + "_1234567890";
	const challenge = await createPkceChallenge(verifier);
	const state = crypto.randomUUID();
	const authorizeUrl = new URL("http://localhost/api/auth/oauth2/authorize");
	authorizeUrl.searchParams.set("response_type", "code");
	authorizeUrl.searchParams.set("client_id", clientData.client_id);
	authorizeUrl.searchParams.set("redirect_uri", "http://127.0.0.1:9999/callback");
	authorizeUrl.searchParams.set("scope", "openid profile email notes:read notes:write");
	authorizeUrl.searchParams.set("state", state);
	authorizeUrl.searchParams.set("code_challenge", challenge);
	authorizeUrl.searchParams.set("code_challenge_method", "S256");
	authorizeUrl.searchParams.set("resource", "http://localhost/mcp");

	const authRes = await exports.default.fetch(authorizeUrl.toString(), {
		headers: { Cookie: cookieHeader(jar), Origin: "http://localhost" },
		redirect: "manual",
	});
	expect(authRes.status).toBe(302);
	extractCookies(authRes, jar);
	const consentLocation = new URL(authRes.headers.get("location")!, "http://localhost");
	expect(consentLocation.pathname).toBe("/consent");

	// 4. Approve consent on behalf of the signed-in user.
	const consentRes = await exports.default.fetch("http://localhost/api/auth/oauth2/consent", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Cookie: cookieHeader(jar),
			Origin: "http://localhost",
		},
		body: JSON.stringify({
			accept: true,
			oauth_query: consentLocation.search.slice(1),
		}),
	});
	expect(consentRes.status).toBe(200);
	const consentJson = (await consentRes.json()) as { redirect: boolean; url: string };
	const callbackUrl = new URL(consentJson.url);
	const code = callbackUrl.searchParams.get("code");
	expect(code).toBeTruthy();

	// 5. Exchange authorization code for JWT access token.
	const tokenRes = await exports.default.fetch("http://localhost/api/auth/oauth2/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code: code!,
			redirect_uri: "http://127.0.0.1:9999/callback",
			client_id: clientData.client_id,
			code_verifier: verifier,
			resource: "http://localhost/mcp",
		}).toString(),
	});
	expect(tokenRes.status).toBe(200);
	const tokenJson = (await tokenRes.json()) as { access_token: string };
	const payloadSegment = tokenJson.access_token.split(".")[1]!;
	const claims = JSON.parse(atob(payloadSegment.replace(/-/g, "+").replace(/_/g, "/"))) as {
		org_id: string;
		aud: string | string[];
	};
	expect(claims.org_id).toBeTruthy();
	expect(claims.aud).toContain("http://localhost/mcp");

	return {
		userId: signUpJson.user.id,
		accessToken: tokenJson.access_token,
		orgId: claims.org_id,
	};
}

beforeAll(async () => {
	const statements = migrationSql
		.split(";")
		.map((s) => s.trim())
		.filter(Boolean);
	for (const stmt of statements) {
		await env.AUTH_DB.prepare(stmt).run();
	}
});

describe("learn-mcp-step-04 auth, tenants, and security", () => {
	it("returns 401 with RFC 9728 WWW-Authenticate discovery info when token is missing", async () => {
		const res = await exports.default.fetch("http://localhost/mcp", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(res.status).toBe(401);
		const wwwAuth = res.headers.get("www-authenticate") ?? "";
		expect(wwwAuth).toContain("Bearer");
		expect(wwwAuth).toContain("resource_metadata=");
		expect(wwwAuth).toContain("/.well-known/oauth-protected-resource/mcp");
	});

	it("publishes protected-resource and OAuth authorization server metadata with CIMD and DCR", async () => {
		const prRes = await exports.default.fetch(
			"http://localhost/.well-known/oauth-protected-resource/mcp",
		);
		expect(prRes.status).toBe(200);
		const pr = (await prRes.json()) as {
			resource: string;
			authorization_servers: string[];
			bearer_methods_supported: string[];
		};
		expect(pr.resource).toBe("http://localhost/mcp");
		expect(pr.authorization_servers).toContain("http://localhost/api/auth");
		expect(pr.bearer_methods_supported).toContain("header");

		const asRes = await exports.default.fetch(
			"http://localhost/.well-known/oauth-authorization-server/api/auth",
		);
		expect(asRes.status).toBe(200);
		const asMeta = (await asRes.json()) as {
			authorization_endpoint: string;
			token_endpoint: string;
			jwks_uri: string;
			registration_endpoint?: string;
			client_id_metadata_document_supported?: boolean;
		};
		expect(asMeta.authorization_endpoint).toContain("/api/auth/oauth2/authorize");
		expect(asMeta.token_endpoint).toContain("/api/auth/oauth2/token");
		expect(asMeta.jwks_uri).toContain("/api/auth/jwks");
		expect(asMeta.client_id_metadata_document_supported).toBe(true);
		expect(asMeta.registration_endpoint).toContain("/api/auth/oauth2/register");
	});

	it("isolates notes per user and company, and enforces live admin role checks for list_company_members", async () => {
		const alice = await signUpAndGetToken({
			name: "Alice Admin",
			email: `alice-${crypto.randomUUID()}@stockroom.test`,
			password: "Password123!",
		});
		const bob = await signUpAndGetToken({
			name: "Bob Teammate",
			email: `bob-${crypto.randomUUID()}@stockroom.test`,
			password: "Password123!",
		});

		// Alice creates a note in her personal company.
		const created = await mcpRequest<ToolCallResult>(alice.accessToken, "tools/call", {
			name: "create_note",
			arguments: {
				account: "Karachi Foods",
				title: "Confidential pricing",
				body: "10% distributor discount approved.",
				category: "pricing",
			},
		});
		expect(created.response.status).toBe(200);
		const aliceNote = created.payload.result?.structuredContent?.note as { id: string };
		expect(aliceNote.id).toMatch(/^note_/);

		// Alice can read her own note and call admin-only list_company_members.
		const aliceGet = await mcpRequest<ToolCallResult>(alice.accessToken, "tools/call", {
			name: "get_note",
			arguments: { id: aliceNote.id },
		});
		expect(aliceGet.payload.result?.isError).not.toBe(true);

		const aliceMembers = await mcpRequest<ToolCallResult>(alice.accessToken, "tools/call", {
			name: "list_company_members",
			arguments: {},
		});
		expect(aliceMembers.payload.result?.isError).not.toBe(true);
		expect(aliceMembers.payload.result?.structuredContent?.count).toBe(1);

		// Bob (different user and company) cannot list, get, delete, or read Alice's note.
		const bobList = await mcpRequest<ToolCallResult>(bob.accessToken, "tools/call", {
			name: "list_notes",
			arguments: {},
		});
		expect(bobList.payload.result?.structuredContent?.count).toBe(0);

		const bobGet = await mcpRequest<ToolCallResult>(bob.accessToken, "tools/call", {
			name: "get_note",
			arguments: { id: aliceNote.id },
		});
		expect(bobGet.payload.result?.isError).toBe(true);

		const bobDelete = await mcpRequest<ToolCallResult>(bob.accessToken, "tools/call", {
			name: "delete_note",
			arguments: { id: aliceNote.id },
		});
		expect(bobDelete.payload.result?.isError).toBe(true);

		const bobResource = await mcpRequest(bob.accessToken, "resources/read", {
			uri: `note://${aliceNote.id}`,
		});
		expect(bobResource.payload.error).toBeDefined();

		// Add a third user Charlie directly into Alice's company as a 'member'.
		const charlie = await signUpAndGetToken({
			name: "Charlie Member",
			email: `charlie-${crypto.randomUUID()}@stockroom.test`,
			password: "Password123!",
		});

		// Replace Charlie's membership so his token's org_id points to Alice's org, or issue a token bound to Alice's org:
		const charlieMemberId = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
		await env.AUTH_DB.prepare(
			`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)`,
		)
			.bind(charlieMemberId, alice.orgId, charlie.userId, new Date().toISOString())
			.run();

		// Demote Alice to 'member' in D1 and confirm her EXISTING token is blocked on the very next call!
		await env.AUTH_DB.prepare(
			`UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`,
		)
			.bind(alice.userId, alice.orgId)
			.run();

		const demotedCall = await mcpRequest<ToolCallResult>(alice.accessToken, "tools/call", {
			name: "list_company_members",
			arguments: {},
		});
		expect(demotedCall.payload.result?.isError).toBe(true);
		expect(demotedCall.payload.result?.content[0]?.text).toContain("403");

		// Restore Alice as admin and confirm she now sees both herself and Charlie.
		await env.AUTH_DB.prepare(
			`UPDATE member SET role = 'admin' WHERE userId = ? AND organizationId = ?`,
		)
			.bind(alice.userId, alice.orgId)
			.run();

		const restoredCall = await mcpRequest<ToolCallResult>(alice.accessToken, "tools/call", {
			name: "list_company_members",
			arguments: {},
		});
		expect(restoredCall.payload.result?.isError).not.toBe(true);
		expect(restoredCall.payload.result?.structuredContent?.count).toBe(2);

		// Remove Bob's membership in D1 and verify his existing token receives 403 on /mcp.
		await env.AUTH_DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`)
			.bind(bob.userId, bob.orgId)
			.run();
		const revokedRes = await mcpRequest(bob.accessToken, "tools/call", {
			name: "list_notes",
			arguments: {},
		});
		expect(revokedRes.response.status).toBe(403);
	});

	it("refuses HTTP redirects (301, 302, 303, 307, 308) in CIMD fetcher while allowing 304 Not Modified", async () => {
		const fetchSpy = vi.spyOn(globalThis, "fetch");
		try {
			for (const status of [301, 302, 303, 307, 308]) {
				fetchSpy.mockResolvedValueOnce(
					new Response(null, {
						status,
						headers: { Location: "https://evil.example/client.json" },
					}),
				);
				await expect(
					fetchClientMetadataResource("https://chatgpt.com/oauth/client.json"),
				).rejects.toThrow(/redirect/i);
			}

			fetchSpy.mockResolvedValueOnce(
				new Response(null, {
					status: 304,
					headers: { ETag: '"v1"' },
				}),
			);
			const notModified = await fetchClientMetadataResource(
				"https://chatgpt.com/oauth/client.json",
				{ headers: { "If-None-Match": '"v1"' } },
			);
			expect(notModified.status).toBe(304);
			expect(notModified.headers.get("etag")).toBe('"v1"');

			// Non-HTTPS and loopback hosts must also be rejected before fetching.
			await expect(
				fetchClientMetadataResource("http://chatgpt.com/oauth/client.json"),
			).rejects.toThrow(/HTTPS/i);
			await expect(
				fetchClientMetadataResource("https://127.0.0.1/oauth/client.json"),
			).rejects.toThrow(/Invalid CIMD metadata URL|public-routable/i);
		} finally {
			fetchSpy.mockRestore();
		}
	});

	it("returns 404 for unknown routes", async () => {
		const response = await exports.default.fetch("http://localhost/health");
		expect(response.status).toBe(404);
		expect(handler).toBeDefined();
	});
});
