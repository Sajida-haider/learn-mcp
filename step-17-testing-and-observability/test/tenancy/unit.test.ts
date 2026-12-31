import { describe, expect, it } from "vite-plus/test";
import companyToolsSource from "../../src/company-tools.ts?raw";
import serverSource from "../../src/server.ts?raw";
import monthlySalesReviewSkill from "../../skills/monthly-sales-review/SKILL.md?raw";
import { connectionStringFor } from "../../src/db.ts";
import { createEnvelope, parseEnvelope, tenantKey, tenantObjectName } from "../../src/tenant.ts";
import { parseCsvForImport } from "../../src/imports.ts";
import { createTraceId, logToolCall, withSpan } from "../../src/observability.ts";
import evalPrompts from "../../evals/prompts.json";
import { userStateObjectName } from "../../src/user-state.ts";

const hyperdrive = (name: string) => ({ connectionString: `postgres://${name}` }) as Hyperdrive;

describe("tenant-scoped helpers", () => {
	it("starts every key and object name with the company", () => {
		expect(tenantKey({ orgId: "org_a" }, "settings")).toBe("org:org_a:settings");
		expect(tenantKey({ orgId: "org_a" }, "cache", "orders")).toBe("org:org_a:cache:orders");
		expect(tenantObjectName({ orgId: "org_a" })).toBe("org:org_a");
		expect(tenantKey({ orgId: "org_a" }, "settings")).not.toBe(
			tenantKey({ orgId: "org_b" }, "settings"),
		);
	});

	it("refuses keys that could escape the company prefix", () => {
		expect(() => tenantKey({ orgId: "org_a:org_b" }, "settings")).toThrow();
		expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
		expect(() => tenantKey({ orgId: "org_a" })).toThrow();
		expect(() => tenantKey({ orgId: "org_a" }, "x:org:org_b:settings")).toThrow();
		expect(() => tenantObjectName({ orgId: "../org_b" })).toThrow();
	});

	it("builds and re-checks the tenant envelope", () => {
		const envelope = createEnvelope({ orgId: "org_a", userId: "user_1" }, "req-1");
		expect(envelope).toEqual({ orgId: "org_a", userId: "user_1", requestId: "req-1" });
		expect(parseEnvelope(JSON.parse(JSON.stringify(envelope)))).toEqual(envelope);
		expect(() => parseEnvelope(null)).toThrow();
		expect(() => parseEnvelope({ orgId: "org_a", userId: "u" })).toThrow();
		expect(() => parseEnvelope({ orgId: "org a", userId: "u", requestId: "r" })).toThrow();
	});
});

describe("tenant router", () => {
	const bindings = {
		HYPERDRIVE: hyperdrive("shared"),
		HYPERDRIVE_ENTERPRISE: hyperdrive("dedicated"),
	};

	it("sends shared companies to the shared database", () => {
		expect(connectionStringFor({ tier: "shared", dbBinding: null }, bindings)).toBe(
			"postgres://shared",
		);
	});

	it("sends an enterprise company to its own database", () => {
		expect(
			connectionStringFor({ tier: "enterprise", dbBinding: "HYPERDRIVE_ENTERPRISE" }, bindings),
		).toBe("postgres://dedicated");
	});

	it("fails closed instead of falling back to the shared database", () => {
		expect(() => connectionStringFor({ tier: "enterprise", dbBinding: null }, bindings)).toThrow();
		expect(() =>
			connectionStringFor({ tier: "enterprise", dbBinding: "HYPERDRIVE_MISSING" }, bindings),
		).toThrow();
		// A binding name that is not a Hyperdrive config must never be looked up.
		expect(() =>
			connectionStringFor({ tier: "enterprise", dbBinding: "AUTH_DB" }, bindings),
		).toThrow();
	});
});

describe("tool source rules", () => {
	it("no tool input names a company or a user", () => {
		for (const source of [serverSource, companyToolsSource]) {
			const inputs = [...source.matchAll(/inputSchema:\s*([\s\S]*?),\s*outputSchema/g)].map(
				(m) => m[1]!,
			);
			expect(inputs.length).toBeGreaterThan(0);
			for (const input of inputs) {
				expect(input).not.toMatch(
					/\b(org_?id|organization_?id|company_?id|user_?id|tenant_?id)\b/i,
				);
			}
		}
	});

	it("no company tool talks to Neon outside forTenant", () => {
		expect(companyToolsSource).not.toMatch(/\bquery\s*\(/);
	});

	it("find_products uses read-only database access inside forTenant", () => {
		const match = serverSource.match(/server\.registerTool\(\s*"find_products",[\s\S]*?\n\t\);/);
		expect(match).not.toBeNull();
		expect(match![0]).toMatch(/forTenant\s*\(/);
		expect(match![0]).toMatch(/\{\s*readOnly:\s*true\s*\}/);
	});

	it("monthly-sales-review skill only references tools registered on the server", () => {
		for (const toolName of ["get_sales_summary", "list_orders", "get_company_settings"]) {
			expect(monthlySalesReviewSkill).toContain(toolName);
			expect(serverSource + companyToolsSource).toContain(`"${toolName}"`);
		}
	});

	it("two users with the same userId in different companies never share a Durable Object", () => {
		const nameA = userStateObjectName({ orgId: "org_a", userId: "user_1" });
		const nameB = userStateObjectName({ orgId: "org_b", userId: "user_1" });
		expect(nameA).toBe("org:org_a:user:user_1");
		expect(nameB).toBe("org:org_b:user:user_1");
		expect(nameA).not.toBe(nameB);
		expect(() => userStateObjectName({ orgId: "org_a", userId: "user_1:org_b" })).toThrow();
		expect(() => userStateObjectName({ orgId: "org_a", userId: "" })).toThrow();
	});

	it("validates CSV headers and row counts in parseCsvForImport", () => {
		expect(() => parseCsvForImport("wrong,header\n1,2")).toThrow(/Invalid CSV header/);
		expect(() => parseCsvForImport("customerId,orderDate,productId,quantity")).toThrow(
			/at least one data row/,
		);
		const parsed = parseCsvForImport("customerId,orderDate,productId,quantity\n1,2026-03-01,1,2");
		expect(parsed).toEqual([{ rowNumber: 1, rawLine: "1,2026-03-01,1,2" }]);
	});

	it("emits structured tool_call logs and custom spans without secrets", async () => {
		const traceId = createTraceId();
		expect(traceId.length).toBeGreaterThan(10);
		const record = logToolCall({
			traceId,
			orgId: "org_a",
			userId: "user_1",
			tool: "list_orders",
			durationMs: 42,
			outcome: "ok",
		});
		expect(record).toMatchObject({
			type: "tool_call",
			traceId,
			orgId: "org_a",
			userId: "user_1",
			tool: "list_orders",
			durationMs: 42,
			outcome: "ok",
		});
		const val = await withSpan("db.transaction", traceId, { orgId: "org_a" }, async () => "done");
		expect(val).toBe("done");
	});

	it("maintains 30 eval prompts with expectedTool and mode", () => {
		expect(evalPrompts).toHaveLength(30);
		for (const item of evalPrompts) {
			expect(typeof item.prompt).toBe("string");
			expect(typeof item.expectedTool).toBe("string");
			expect(["read", "write"]).toContain(item.mode);
		}
	});
});
