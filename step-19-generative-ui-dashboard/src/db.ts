import { env } from "cloudflare:workers";
import { Client } from "pg";
import { createTraceId, withSpan } from "./observability.ts";
import type { TenantContext } from "./tenant.ts";

export type Query = <Row = Record<string, unknown>>(
	sql: string,
	params?: unknown[],
) => Promise<Row[]>;

const DEDICATED_BINDING = /^HYPERDRIVE_[A-Z0-9_]+$/;

/**
 * The tenant router: the one place that turns a tenant context into a database.
 * Shared-tier companies use the shared Hyperdrive config (isolated by row-level
 * security); an enterprise company uses the Hyperdrive config of its own Neon
 * database. Tools never see the tier.
 */
export function connectionStringFor(
	tenant: Pick<TenantContext, "tier" | "dbBinding">,
	bindings: { HYPERDRIVE: Hyperdrive } & Record<string, unknown> = env as never,
): string {
	if (tenant.tier !== "enterprise") {
		return bindings.HYPERDRIVE.connectionString;
	}
	const name = tenant.dbBinding;
	const binding = name && DEDICATED_BINDING.test(name) ? bindings[name] : undefined;
	const connectionString = (binding as Hyperdrive | undefined)?.connectionString;
	if (!connectionString) {
		// Never fall back to the shared database for a company that must be isolated.
		throw new Error("The dedicated database for this company is not configured.");
	}
	return connectionString;
}

export async function forTenant<T>(
	tenant: TenantContext,
	work: (query: Query) => Promise<T>,
	options: { readOnly?: boolean } = {},
): Promise<T> {
	return withSpan(
		"db.transaction",
		createTraceId(),
		{ orgId: tenant.orgId, readOnly: Boolean(options.readOnly) },
		async () => {
			const client = new Client({ connectionString: connectionStringFor(tenant) });
			client.on("error", () => console.error("Postgres connection error."));
			await client.connect();
			try {
				await client.query("BEGIN");
				if (options.readOnly) await client.query("SET TRANSACTION READ ONLY");
				await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.orgId]);
				const result = await work(async <Row>(sql: string, params: unknown[] = []) => {
					const response = await client.query(sql, params);
					return response.rows as Row[];
				});
				await client.query("COMMIT");
				return result;
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			} finally {
				await client.end();
			}
		},
	);
}
