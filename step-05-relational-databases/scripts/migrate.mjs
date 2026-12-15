// Applies db/migrations/*.sql in number order, once each.
// Usage: npm run migrate                      (uses DATABASE_URL, your dev branch)
//        npm run migrate -- PROD_DATABASE_URL (uses the step-05 branch)
import { readdirSync, readFileSync } from "node:fs";
import { connect } from "./lib.mjs";

const folder = new URL("../db/migrations/", import.meta.url);
const client = await connect(process.argv[2] ?? "DATABASE_URL");
try {
	await client.query("SELECT pg_advisory_lock(505)");
	await client.query(
		"CREATE TABLE IF NOT EXISTS public.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
	);
	const { rows } = await client.query("SELECT name FROM public.schema_migrations");
	const applied = new Set(rows.map((row) => row.name));
	for (const name of readdirSync(folder)
		.filter((file) => file.endsWith(".sql"))
		.sort()) {
		if (applied.has(name)) {
			console.log(`skip    ${name}`);
			continue;
		}
		await client.query("BEGIN");
		try {
			await client.query(readFileSync(new URL(name, folder), "utf8"));
			await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [name]);
			await client.query("COMMIT");
			console.log(`applied ${name}`);
		} catch (error) {
			await client.query("ROLLBACK");
			throw error;
		}
	}
} finally {
	await client.end();
}
