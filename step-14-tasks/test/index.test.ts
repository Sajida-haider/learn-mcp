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
import connectorRoleSql from "../db/migrations/005_connector_role.sql?raw";
import rlsSql from "../db/migrations/006_row_level_security.sql?raw";
import settingsSql from "../db/migrations/007_company_settings.sql?raw";
import authSql from "../migrations/0001_better_auth.sql?raw";
import tenancySql from "../migrations/0002_tenancy.sql?raw";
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
	const db = new Client({ connectionString: env.HYPERDRIVE.connectionString });
	db.on("error", () => console.error("Postgres connection error."));
	await db.connect();
	try {
		return await work(db);
	} finally {
		await db.end();
	}
}

const BUSINESS_TABLES = [
	"staging.flat_sales",
	"nf1.order_lines",
	"nf2.orders",
	"nf2.products",
	"nf2.order_items",
	"public.customers",
	"public.categories",
	"public.products",
	"public.orders",
	"public.order_items",
] as const;

async function withTenantDb<T>(orgId: string, work: (db: Client) => Promise<T>): Promise<T> {
	return withTestDb(async (db) => {
		await db.query("BEGIN");
		try {
			await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
			const result = await work(db);
			await db.query("COMMIT");
			return result;
		} catch (error) {
			await db.query("ROLLBACK");
			throw error;
		}
	});
}

async function asConnector<T>(orgId: string | null, work: (db: Client) => Promise<T>): Promise<T> {
	return withTestDb(async (db) => {
		await db.query("BEGIN");
		try {
			await db.query("SET LOCAL ROLE learn_mcp_step06_connector");
			if (orgId) {
				await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
			}
			const result = await work(db);
			await db.query("COMMIT");
			return result;
		} catch (error) {
			await db.query("ROLLBACK");
			throw error;
		}
	});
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
	for (const sql of [authSql, tenancySql]) {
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
			"DROP SCHEMA IF EXISTS staging, nf1, nf2 CASCADE; DROP TABLE IF EXISTS public.company_settings, public.order_items, public.orders, public.products, public.categories, public.customers, public.schema_migrations CASCADE",
		);
		for (const migration of [flatSql, nf1Sql, nf2Sql, nf3Sql]) {
			await db.query(migration);
		}
		try {
			await db.query(connectorRoleSql);
		} catch (error) {
			const code = (error as { code?: string }).code;
			if (code !== "42501") throw error;
			// The throwaway test branch may already have this role owned so the test
			// owner cannot ALTER it. Re-apply grants for the rebuilt tables, then
			// require the role to remain least-privilege.
			await db.query(
				"REVOKE CREATE ON SCHEMA public, staging, nf1, nf2 FROM learn_mcp_step06_connector",
			);
			await db.query(
				"GRANT USAGE ON SCHEMA public, staging, nf1, nf2 TO learn_mcp_step06_connector",
			);
			await db.query(
				`GRANT SELECT, INSERT, UPDATE, DELETE ON
					public.customers, public.categories, public.products, public.orders, public.order_items,
					staging.flat_sales, nf1.order_lines, nf2.orders, nf2.products, nf2.order_items
				TO learn_mcp_step06_connector`,
			);
			const role = await db.query(
				`SELECT rolbypassrls, rolsuper, rolcreatedb, rolcreaterole
				 FROM pg_roles WHERE rolname = 'learn_mcp_step06_connector'`,
			);
			const ok =
				role.rows[0]?.rolbypassrls === false &&
				role.rows[0]?.rolsuper === false &&
				role.rows[0]?.rolcreatedb === false &&
				role.rows[0]?.rolcreaterole === false;
			if (!ok) throw error;
		}
		await db.query(rlsSql);
		await db.query(settingsSql);
	});
}, 60_000);

describe("learn-mcp-step-07 auth, schema and tenant isolation", () => {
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

		// Give only Alice's company a copy of the demo data, then normalize it under her policy.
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
		const demoColumnTypes: Record<string, string> = {
			"staging.flat_sales.order_no": "integer",
			"staging.flat_sales.order_date": "date",
			"staging.flat_sales.customer_name": "text",
			"staging.flat_sales.customer_email": "text",
			"staging.flat_sales.customer_city": "text",
			"staging.flat_sales.product_name": "text",
			"staging.flat_sales.category": "text",
			"staging.flat_sales.unit_price": "text",
			"staging.flat_sales.quantity": "text",
			"public.customers.customer_id": "integer",
			"public.customers.name": "text",
			"public.customers.email": "text",
			"public.customers.city": "text",
			"public.categories.category_id": "integer",
			"public.categories.name": "text",
			"public.products.product_id": "integer",
			"public.products.category_id": "integer",
			"public.products.name": "text",
			"public.products.list_price": "numeric",
			"public.orders.order_id": "integer",
			"public.orders.customer_id": "integer",
			"public.orders.order_date": "date",
			"public.order_items.order_id": "integer",
			"public.order_items.product_id": "integer",
			"public.order_items.quantity": "integer",
			"public.order_items.unit_price": "numeric",
		};
		const demoRows: Array<[string, string, Record<string, unknown>[]]> = await withTenantDb(
			"demo",
			async (db) => {
				const rows = [];
				for (const [table, columns] of demoTables) {
					const result = await db.query(`SELECT ${columns} FROM ${table} WHERE org_id = $1`, [
						"demo",
					]);
					rows.push([table, columns, result.rows] as [string, string, Record<string, unknown>[]]);
				}
				return rows;
			},
		);
		await withTenantDb(alice.orgId, async (db) => {
			for (const [table, columns, rows] of demoRows) {
				const names = columns.split(", ");
				const record = names
					.map((name) => `${name} ${demoColumnTypes[`${table}.${name}`]}`)
					.join(", ");
				const values = names.map((name) => `r.${name}`).join(", ");
				await db.query(
					`INSERT INTO ${table} (org_id, ${columns})
					SELECT $1, ${values}
					FROM jsonb_to_recordset($2::jsonb) AS r(${record})`,
					[alice.orgId, JSON.stringify(rows)],
				);
			}
			await db.query(
				`INSERT INTO nf1.order_lines
				SELECT f.org_id, f.order_no, f.order_date, f.customer_name, f.customer_email, f.customer_city,
				       item.product_name, item.category, item.unit_price::numeric, item.quantity::integer
				FROM staging.flat_sales f
				CROSS JOIN LATERAL unnest(
					string_to_array(f.product_name, ', '), string_to_array(f.category, ', '),
					string_to_array(f.unit_price, ', '), string_to_array(f.quantity, ', ')
				) AS item(product_name, category, unit_price, quantity)
				WHERE f.org_id = $1`,
				[alice.orgId],
			);
			await db.query(
				`INSERT INTO nf2.orders
				SELECT DISTINCT org_id, order_no, order_date, customer_name, customer_email, customer_city
				FROM nf1.order_lines WHERE org_id = $1`,
				[alice.orgId],
			);
			await db.query(
				`INSERT INTO nf2.products
				SELECT DISTINCT ON (org_id, product_name) org_id, product_name, category, unit_price
				FROM nf1.order_lines WHERE org_id = $1
				ORDER BY org_id, product_name, order_date DESC, order_no DESC`,
				[alice.orgId],
			);
			await db.query(
				`INSERT INTO nf2.order_items
				SELECT org_id, order_no, product_name, quantity, unit_price
				FROM nf1.order_lines WHERE org_id = $1`,
				[alice.orgId],
			);
		});
		await withTenantDb(bob.orgId, async (db) => {
			await db.query(
				`INSERT INTO public.customers (org_id, customer_id, name, email, city)
				VALUES ($1, 777777, 'Bob Only', 'bob-only@stockroom.test', 'Islamabad')`,
				[bob.orgId],
			);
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
			expect((mine.structuredContent!.rows as unknown[]).length, question).toBeGreaterThan(0);
			expect(theirs.structuredContent?.rows, question).toEqual([]);
		}

		// The normalized total equals a total worked out separately from the flat lines.
		const monthly = await call(alice.accessToken, "answer_business_question", {
			question: "monthly_revenue",
		});
		const total = (monthly.structuredContent!.rows as { revenue: number }[]).reduce(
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

		interface OrderLine {
			orderId: number;
			orderDate: string;
			customer: string;
			product: string;
			quantity: number;
			unitPrice: number;
			lineTotal: number;
		}

		const firstPage = await call(alice.accessToken, "list_orders", { limit: 2 });
		expect(firstPage.isError).not.toBe(true);
		const firstRows = firstPage.structuredContent?.rows as OrderLine[];
		expect(firstRows).toHaveLength(2);
		expect(firstPage.structuredContent?.hasMore).toBe(true);
		const cursor = firstPage.structuredContent?.nextCursor as string;
		expect(cursor).toBeTruthy();

		const secondPage = await call(alice.accessToken, "list_orders", { limit: 2, cursor });
		expect(secondPage.isError).not.toBe(true);
		const secondRows = secondPage.structuredContent?.rows as OrderLine[];
		expect(secondRows.length).toBeGreaterThan(0);
		const keys = (rows: OrderLine[]) => rows.map((r) => `${r.orderId}:${r.product}`);
		expect(keys(secondRows)).not.toContain(keys(firstRows)[0]);
		expect(await call(bob.accessToken, "list_orders", { cursor }).then((r) => r.isError)).toBe(
			true,
		);
		expect(
			await call(alice.accessToken, "list_orders", { cursor: `${cursor}tampered` }).then(
				(r) => r.isError,
			),
		).toBe(true);

		const filtered = await call(alice.accessToken, "list_orders", {
			fromDate: "2026-01-01",
			toDate: "2026-01-31",
			customer: "multan",
			product: "turmeric",
		});
		const filteredRows = filtered.structuredContent?.rows as OrderLine[];
		expect(filteredRows.length).toBeGreaterThan(0);
		for (const row of filteredRows) {
			expect(row.orderDate >= "2026-01-01" && row.orderDate <= "2026-01-31").toBe(true);
			expect(row.customer.toLowerCase()).toContain("multan");
			expect(row.product.toLowerCase()).toContain("turmeric");
		}
		const noMatch = await call(alice.accessToken, "list_orders", { customer: "Karachi" });
		expect((noMatch.structuredContent!.rows as OrderLine[]).length).toBeGreaterThan(0);
		expect(
			(noMatch.structuredContent!.rows as OrderLine[]).every((r) =>
				r.customer.toLowerCase().includes("karachi"),
			),
		).toBe(true);

		for (const groupBy of ["month", "product", "customer"] as const) {
			const summary = await call(alice.accessToken, "get_sales_summary", { groupBy });
			expect(summary.isError, groupBy).not.toBe(true);
			const rows = summary.structuredContent?.rows as Array<Record<string, unknown>>;
			expect(rows.length, groupBy).toBeGreaterThan(0);
			expect(rows.length, groupBy).toBeLessThanOrEqual(24);
			expect(typeof rows[0].revenue, groupBy).toBe("number");
			expect(typeof rows[0][groupBy === "month" ? "month" : groupBy], groupBy).toBe("string");
		}
		const monthSummary = await call(alice.accessToken, "get_sales_summary", {
			groupBy: "month",
		});
		expect(monthSummary.structuredContent?.rows).toEqual(monthly.structuredContent?.rows);
		expect(
			(await call(bob.accessToken, "get_sales_summary", { groupBy: "product" }).then(
				(r) => r.structuredContent?.rows,
			)) ?? [],
		).toEqual([]);

		const customerRows = await withTestDb(async (db) =>
			db.query<{ customer_id: number }>(
				"SELECT customer_id FROM public.customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1",
				[alice.orgId],
			),
		);
		const productRows = await withTestDb(async (db) =>
			db.query<{ product_id: number; list_price: number }>(
				"SELECT product_id, list_price::float8 AS list_price FROM public.products WHERE org_id = $1 ORDER BY product_id LIMIT 2",
				[alice.orgId],
			),
		);
		const customerId = customerRows.rows[0]!.customer_id;
		const orderItems = productRows.rows.map((row) => ({
			productId: row.product_id,
			quantity: 2,
		}));

		const created = await call(alice.accessToken, "create_order", {
			customerId,
			orderDate: "2026-02-02",
			items: orderItems,
		});
		expect(created.isError).not.toBe(true);
		const savedOrder = created.structuredContent as {
			orderId: number;
			total: number;
			items: Array<{ productId: number; quantity: number; unitPrice: number; lineTotal: number }>;
		};
		expect(savedOrder.items).toHaveLength(2);
		expect(savedOrder.total).toBe(savedOrder.items.reduce((sum, item) => sum + item.lineTotal, 0));
		for (const item of savedOrder.items) {
			expect(item.lineTotal).toBe(item.quantity * item.unitPrice);
		}

		const savedLines = await withTestDb(async (db) =>
			db.query<{ product_id: number; quantity: number; unit_price: number; list_price: number }>(
				`SELECT i.product_id, i.quantity, i.unit_price::float8 AS unit_price, p.list_price::float8 AS list_price
				FROM public.order_items i
				JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
				WHERE i.org_id = $1 AND i.order_id = $2 ORDER BY i.product_id`,
				[alice.orgId, savedOrder.orderId],
			),
		);
		expect(savedLines.rows).toHaveLength(2);
		for (const row of savedLines.rows) {
			expect(row.unit_price).toBe(row.list_price);
			expect(row.quantity).toBe(2);
		}

		const missingCustomer = await call(alice.accessToken, "create_order", {
			customerId: 999_999,
			orderDate: "2026-02-02",
			items: [orderItems[0]!],
		});
		expect(missingCustomer.isError).toBe(true);
		expect(missingCustomer.content[0]?.text).toBe("Customer not found.");

		const missingProduct = await call(alice.accessToken, "create_order", {
			customerId,
			orderDate: "2026-02-02",
			items: [{ productId: 999_999, quantity: 1 }],
		});
		expect(missingProduct.isError).toBe(true);
		expect(missingProduct.content[0]?.text).toBe("One or more products were not found.");

		const otherTenant = await call(bob.accessToken, "create_order", {
			customerId,
			orderDate: "2026-02-02",
			items: [orderItems[0]!],
		});
		expect(otherTenant.isError).toBe(true);
		expect(otherTenant.content[0]?.text).toBe("Customer not found.");

		const maxOrderId = () =>
			withTestDb(async (db) =>
				db.query<{ max_id: number }>(
					"SELECT coalesce(max(order_id), 0)::int AS max_id FROM public.orders WHERE org_id = $1",
					[alice.orgId],
				),
			);
		const beforeFailure = (await maxOrderId()).rows[0]!.max_id;
		const faultProductId = orderItems[0]!.productId;
		await withTestDb(async (db) => {
			await db.query("DROP TRIGGER IF EXISTS fail_create_order_line ON public.order_items");
			await db.query("DROP FUNCTION IF EXISTS fail_create_order_line_fn()");
			await db.query(
				"CREATE FUNCTION fail_create_order_line_fn() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE EXCEPTION 'planned rollback'; END $fn$",
			);
			await db.query(
				`CREATE TRIGGER fail_create_order_line BEFORE INSERT ON public.order_items
					FOR EACH ROW WHEN (NEW.product_id = ${faultProductId})
					EXECUTE FUNCTION fail_create_order_line_fn()`,
			);
		});
		try {
			const failed = await call(alice.accessToken, "create_order", {
				customerId,
				orderDate: "2026-02-03",
				items: orderItems,
			});
			expect(failed.isError).toBe(true);
			expect(failed.content[0]?.text).toBe("The order could not be saved. Please try again.");
			expect((await maxOrderId()).rows[0]!.max_id).toBe(beforeFailure);
		} finally {
			await withTestDb(async (db) => {
				await db.query("DROP TRIGGER IF EXISTS fail_create_order_line ON public.order_items");
				await db.query("DROP FUNCTION IF EXISTS fail_create_order_line_fn()");
			});
		}

		for (const table of BUSINESS_TABLES) {
			const aliceRows = await asConnector(alice.orgId, (db) =>
				db.query<{ org_id: string }>(`SELECT org_id FROM ${table} LIMIT 1`),
			);
			const bobRows = await asConnector(bob.orgId, (db) =>
				db.query<{ org_id: string }>(`SELECT org_id FROM ${table} LIMIT 1`),
			);
			const noCompany = await asConnector(null, (db) =>
				db.query<{ org_id: string }>(`SELECT org_id FROM ${table} LIMIT 1`),
			);
			expect(
				aliceRows.rows.every((row) => row.org_id === alice.orgId),
				table,
			).toBe(true);
			expect(
				bobRows.rows.every((row) => row.org_id === bob.orgId),
				table,
			).toBe(true);
			expect(noCompany.rows, table).toEqual([]);
		}

		await expect(
			asConnector(alice.orgId, (db) =>
				db.query(
					`INSERT INTO public.customers (org_id, customer_id, name, email, city)
					VALUES ($1, 888888, 'Cross Company', 'cross@stockroom.test', 'Lahore')`,
					[bob.orgId],
				),
			),
		).rejects.toThrow(/row-level security/);

		const bobCrossCustomer = await call(bob.accessToken, "create_order", {
			customerId,
			orderDate: "2026-02-04",
			items: [orderItems[0]!],
		});
		const bobMissingCustomer = await call(bob.accessToken, "create_order", {
			customerId: 999_999,
			orderDate: "2026-02-04",
			items: [orderItems[0]!],
		});
		expect(bobCrossCustomer.content[0]?.text).toBe(bobMissingCustomer.content[0]?.text);
		const bobCrossProduct = await call(bob.accessToken, "create_order", {
			customerId: 777_777,
			orderDate: "2026-02-04",
			items: [{ productId: orderItems[0]!.productId, quantity: 1 }],
		});
		const bobMissingProduct = await call(bob.accessToken, "create_order", {
			customerId: 777_777,
			orderDate: "2026-02-04",
			items: [{ productId: 999_999, quantity: 1 }],
		});
		expect(bobCrossProduct.content[0]?.text).toBe(bobMissingProduct.content[0]?.text);

		const toolCalls: Array<[string, Record<string, unknown>]> = [
			["describe_schema", {}],
			...QUESTION_NAMES.map(
				(question) =>
					["answer_business_question", { question }] as [string, Record<string, unknown>],
			),
			["list_orders", { limit: 5 }],
			["get_sales_summary", { groupBy: "product" }],
			["compare_designs", { comparison: "customer_cities" }],
			["create_order", { customerId, orderDate: "2026-02-05", items: [orderItems[0]!] }],
		];
		for (const [name, args] of toolCalls) {
			const [mine, theirs] = await Promise.all([
				call(alice.accessToken, name, args),
				call(bob.accessToken, name, args),
			]);
			expect(mine.isError, name).not.toBe(true);
			expect(JSON.stringify(mine), name).not.toContain("Bob Only");
			expect(JSON.stringify(theirs), name).not.toContain("Karachi Foods");
		}

		const noOrgCustomers = await asConnector(null, (db) =>
			db.query<{ name: string }>("SELECT name FROM public.customers"),
		);
		expect(noOrgCustomers.rows).toEqual([]);
		const aliceCustomers = await asConnector(alice.orgId, (db) =>
			db.query<{ name: string }>("SELECT name FROM public.customers"),
		);
		expect(aliceCustomers.rows.some((row) => row.name === "Bob Only")).toBe(false);

		await withTestDb(async (db) => {
			const definers = await db.query(
				`SELECT p.proname FROM pg_proc p
				JOIN pg_namespace n ON n.oid = p.pronamespace
				WHERE p.prosecdef AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = CURRENT_USER)
					AND has_function_privilege('learn_mcp_step06_connector', p.oid, 'EXECUTE')`,
			);
			expect(definers.rows).toEqual([]);
			const views = await db.query(
				`SELECT c.relname FROM pg_class c
				JOIN pg_namespace n ON n.oid = c.relnamespace
				WHERE c.relkind IN ('v', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
					AND has_table_privilege('learn_mcp_step06_connector', c.oid, 'SELECT')
					AND (c.relkind = 'm' OR NOT (c.reloptions @> ARRAY['security_invoker=true']))`,
			);
			expect(views.rows).toEqual([]);
			const truncates = await db.query(
				`SELECT c.relname FROM pg_class c
				JOIN pg_namespace n ON n.oid = c.relnamespace
				WHERE c.relkind = 'r' AND c.oid::regclass::text = ANY($1)
					AND has_table_privilege('learn_mcp_step06_connector', c.oid, 'TRUNCATE')`,
				[[...BUSINESS_TABLES]],
			);
			expect(truncates.rows).toEqual([]);
		});

		const schema = await call(bob.accessToken, "describe_schema", {});
		expect((schema.structuredContent!.keys as unknown[]).length).toBe(9);
	}, 300_000);

	it("refuses rows that break the rules", async () => {
		await withTenantDb("demo", async (db) => {
			await expect(
				db.query("INSERT INTO public.order_items VALUES ('demo', 1001, 1, -3, 10)"),
			).rejects.toThrow(/check constraint/);
		});
		await withTenantDb("demo", async (db) => {
			await expect(
				db.query("INSERT INTO public.orders VALUES ('demo', 999999, 99999999, '2026-01-01')"),
			).rejects.toThrow(/foreign key/);
		});
	});

	it("gives the connector read/write access without BYPASSRLS or schema changes", async () => {
		await withTestDb(async (db) => {
			const { rows } = await db.query(
				`SELECT r.rolbypassrls, r.rolsuper, r.rolcreatedb, r.rolcreaterole,
					has_schema_privilege(r.rolname, 'public', 'CREATE') AS public_create,
					has_schema_privilege(r.rolname, 'staging', 'CREATE') AS staging_create,
					has_schema_privilege(r.rolname, 'nf1', 'CREATE') AS nf1_create,
					has_schema_privilege(r.rolname, 'nf2', 'CREATE') AS nf2_create,
					has_table_privilege(r.rolname, 'public.orders', 'SELECT') AS can_read,
					has_table_privilege(r.rolname, 'public.orders', 'INSERT') AS can_insert,
					has_table_privilege(r.rolname, 'public.orders', 'TRUNCATE') AS can_truncate
				FROM pg_roles r WHERE r.rolname = $1`,
				["learn_mcp_step06_connector"],
			);
			expect(rows).toHaveLength(1);
			expect(rows[0].rolbypassrls).toBe(false);
			expect(rows[0].rolsuper).toBe(false);
			expect(rows[0].rolcreatedb).toBe(false);
			expect(rows[0].rolcreaterole).toBe(false);
			expect(rows[0].public_create).toBe(false);
			expect(rows[0].staging_create).toBe(false);
			expect(rows[0].nf1_create).toBe(false);
			expect(rows[0].nf2_create).toBe(false);
			expect(rows[0].can_read).toBe(true);
			expect(rows[0].can_insert).toBe(true);
			expect(rows[0].can_truncate).toBe(false);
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
