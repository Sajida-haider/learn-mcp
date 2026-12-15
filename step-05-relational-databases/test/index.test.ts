import {
	CLIENT_CAPABILITIES_META_KEY,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { Client } from "pg";
import flatSql from "../db/migrations/001_flat_sales.sql?raw";
import nf1Sql from "../db/migrations/002_first_normal_form.sql?raw";
import nf2Sql from "../db/migrations/003_second_normal_form.sql?raw";
import nf3Sql from "../db/migrations/004_third_normal_form.sql?raw";
import authSql from "../migrations/0001_better_auth.sql?raw";
import { fetchClientMetadataResource } from "../src/cimd-fetch.ts";
import { handler } from "../src/index.ts";
import { COMPARISON_NAMES, QUESTION_NAMES } from "../src/questions.ts";

const MODERN_PROTOCOL_VERSION = "2026-07-28";

interface JsonRpcResponse<T = unknown> {
	jsonrpc: "2.0";
	id: number | string | null;
	result?: T;
	error?: { code: number; message: string; data?: unknown };
}

async function withTestDb<T>(work: (db: Client) => Promise<T>): Promise<T> {
	const db = new Client({ connectionString: env.DATABASE_URL });
	db.on("error", (error) => console.error(error.message));
	await db.connect();
	try {
		return await work(db);
	} finally {
		await db.end();
	}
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

beforeAll(async () => {
	for (const sql of [authSql]) {
		for (const statement of sql
			.split(";")
			.map((s) => s.trim())
			.filter(Boolean)) {
			await env.AUTH_DB.prepare(statement).run();
		}
	}
	// Rebuild the business database. This is the throwaway TEST branch only (see vitest.config.ts).
	await withTestDb(async (db) => {
		await db.query(
			"DROP SCHEMA IF EXISTS staging, nf1, nf2 CASCADE; DROP TABLE IF EXISTS public.order_items, public.orders, public.products, public.categories, public.customers, public.schema_migrations CASCADE",
		);
		for (const migration of [flatSql, nf1Sql, nf2Sql, nf3Sql]) {
			await db.query(migration);
		}
	});
}, 60_000);

describe("learn-mcp-step-05 auth, schema and tenant isolation", () => {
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

	it("normalizes every order line and keeps each company's sales apart", async () => {
		const alice = await signUpAndGetToken({
			name: "Alice Admin",
			email: `alice-${crypto.randomUUID()}@stockroom.test`,
			password: "Password123!",
		});
		const bob = await signUpAndGetToken({
			name: "Bob Other",
			email: `bob-${crypto.randomUUID()}@stockroom.test`,
			password: "Password123!",
		});

		// Give only Alice's company a copy of the demo data (parents first, pooler-safe).
		await withTestDb(async (db) => {
			const demoTables: Array<[string, string]> = [
				[
					"staging.flat_sales",
					"order_no, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity",
				],
				["public.customers", "customer_id, name, email, city"],
				["public.categories", "category_id, name"],
				["public.products", "product_id, category_id, name, list_price"],
				["public.orders", "order_id, customer_id, order_date"],
				["public.order_items", "order_id, product_id, quantity, unit_price"],
			];
			for (const [table, columns] of demoTables) {
				await db.query(
					`INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM ${table} WHERE org_id = 'demo'`,
					[alice.orgId],
				);
			}
		});

		const call = async (token: string, name: string, args: Record<string, unknown>) =>
			(await mcpRequest<ToolCallResult>(token, "tools/call", { name, arguments: args })).payload
				.result!;

		for (const question of QUESTION_NAMES) {
			const [mine, theirs] = await Promise.all([
				call(alice.accessToken, "answer_business_question", { question }),
				call(bob.accessToken, "answer_business_question", { question }),
			]);
			expect(mine.isError, question).not.toBe(true);
			expect((mine.structuredContent?.rows as unknown[]).length, question).toBeGreaterThan(0);
			expect(theirs.structuredContent?.rows, question).toEqual([]);
		}

		// The normalized total equals a total worked out separately from the flat lines.
		const monthly = await call(alice.accessToken, "answer_business_question", {
			question: "monthly_revenue",
		});
		const total = (monthly.structuredContent?.rows as { revenue: number }[]).reduce(
			(sum, row) => sum + row.revenue,
			0,
		);
		const flatTotal = await withTestDb(async (db) => {
			const result = await db.query(
				`SELECT sum(p::numeric * q::int)::float8 AS total FROM staging.flat_sales f,
				unnest(string_to_array(f.unit_price, ', '), string_to_array(f.quantity, ', ')) AS x(p, q)
				WHERE f.org_id = 'demo'`,
			);
			return result.rows[0].total as number;
		});
		expect(total).toBe(flatTotal);

		const cities = await call(alice.accessToken, "compare_designs", {
			comparison: "customer_cities",
		});
		expect(cities.structuredContent?.flat).toEqual([
			{ customer: "Karachi Foods", cities: "Karachi | Lahore" },
		]);
		for (const comparison of COMPARISON_NAMES) {
			const result = await call(alice.accessToken, "compare_designs", { comparison });
			expect(result.isError, comparison).not.toBe(true);
		}

		const schema = await call(bob.accessToken, "describe_schema", {});
		expect((schema.structuredContent?.keys as unknown[]).length).toBe(9);
	}, 180_000);

	it("refuses rows that break the rules", async () => {
		await withTestDb(async (db) => {
			await expect(
				db.query("INSERT INTO public.order_items VALUES ('demo', 1001, 1, -3, 10)"),
			).rejects.toThrow(/check constraint/);
			await expect(
				db.query("INSERT INTO public.orders VALUES ('other', 1, 1, '2026-01-01')"),
			).rejects.toThrow(/foreign key/);
		});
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
