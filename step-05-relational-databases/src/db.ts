import { Client } from "pg";

export type Query = <Row = Record<string, unknown>>(
	sql: string,
	params?: unknown[],
) => Promise<Row[]>;

/** Opens one connection, runs the work inside a READ ONLY transaction, then closes it. */
export async function withReadOnlyDb<T>(
	connectionString: string,
	work: (query: Query) => Promise<T>,
): Promise<T> {
	const client = new Client({ connectionString });
	// Without a listener, a dropped connection would surface as an unhandled error.
	client.on("error", (error) => console.error("Postgres connection error:", error.message));
	await client.connect();
	try {
		await client.query("BEGIN TRANSACTION READ ONLY");
		const result = await work(async <Row>(sql: string, params: unknown[] = []) => {
			const response = await client.query(sql, params);
			return response.rows as Row[];
		});
		await client.query("COMMIT");
		return result;
	} finally {
		await client.end();
	}
}
