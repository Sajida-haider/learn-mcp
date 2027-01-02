import {
	CLIENT_CAPABILITIES_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { exports } from "cloudflare:workers";
import { expect } from "vite-plus/test";

const MODERN_PROTOCOL_VERSION = "2026-07-28";

export interface JsonRpcResponse<T = unknown> {
	jsonrpc: "2.0";
	id: number | string | null;
	result?: T;
	error?: { code: number; message: string; data?: unknown };
}

export interface ToolCallResult {
	content: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
}

export function base64UrlEncode(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function createPkceChallenge(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	return base64UrlEncode(new Uint8Array(digest));
}

export function extractCookies(response: Response, jar: Map<string, string>): void {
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

export function cookieHeader(jar: Map<string, string>): string {
	return Array.from(jar.entries())
		.map(([k, v]) => `${k}=${v}`)
		.join("; ");
}

export async function parseMcpResponse<T>(response: Response): Promise<JsonRpcResponse<T>> {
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

export async function mcpRequest<T>(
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
				: typeof params.taskId === "string"
					? params.taskId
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
export async function signUpAndGetToken(
	userInput: {
		name: string;
		email: string;
		password: string;
	},
	// Runs after sign-up and before the token is issued, e.g. to put the user into another company.
	beforeAuthorize?: (userId: string) => Promise<void>,
): Promise<{ userId: string; accessToken: string; orgId: string }> {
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

	if (beforeAuthorize) await beforeAuthorize(signUpJson.user.id);

	// 3. Start OAuth /authorize with PKCE and resource=http://localhost/mcp.
	const verifier = "verifier_" + crypto.randomUUID().replace(/-/g, "") + "_1234567890";
	const challenge = await createPkceChallenge(verifier);
	const state = crypto.randomUUID();
	const authorizeUrl = new URL("http://localhost/api/auth/oauth2/authorize");
	authorizeUrl.searchParams.set("response_type", "code");
	authorizeUrl.searchParams.set("client_id", clientData.client_id);
	authorizeUrl.searchParams.set("redirect_uri", "http://127.0.0.1:9999/callback");
	authorizeUrl.searchParams.set("scope", "openid profile email sales:read");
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
