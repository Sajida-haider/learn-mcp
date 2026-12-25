// Applies db/migrations/*.sql in number order, once each, to one or more databases.
// Usage: npm run migrate                      (uses DATABASE_URL, the owner's dev branch)
//        npm run migrate -- PROD_DATABASE_URL (uses the step-07 branch)
//        npm run migrate:all                  (the shared database PROD_DATABASE_URL and every
//                                              dedicated tenant database ENTERPRISE_DATABASE_URL_*)
// Every database gets the same numbered migrations, so a dedicated company never drifts behind.
import { readdirSync, readFileSync } from "node:fs";
import { connect, listSettingNames, withOrg } from "./lib.mjs";

const folder = new URL("../db/migrations/", import.meta.url);

async function migrate(settingName) {
	console.log(`== ${settingName}`);
	const client = await connect(settingName);
	try {
		await client.query("SELECT pg_advisory_lock(606)");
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
			await withOrg(client, "demo", async () => {
				await client.query(readFileSync(new URL(name, folder), "utf8"));
				await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [name]);
			});
			console.log(`applied ${name}`);
		}
	} finally {
		await client.end();
	}
}

const args = process.argv.slice(2);
const targets = args.includes("--all")
	? ["PROD_DATABASE_URL", ...listSettingNames("ENTERPRISE_DATABASE_URL")]
	: args.length
		? args
		: ["DATABASE_URL"];
for (const target of targets) {
	await migrate(target);
}
