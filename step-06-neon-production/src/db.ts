import { env } from "cloudflare:workers";
import { Client } from "pg";
import type { TenantContext } from "./tenant.ts";

export type Query = <Row = Record<string, unknown>>(
	sql: string,
	params?: unknown[],
) => Promise<Row[]>;

export async function forTenant<T>(
	tenant: TenantContext,
	work: (query: Query) => Promise<T>,
	options: { readOnly?: boolean } = {},
): Promise<T> {
	const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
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
}
