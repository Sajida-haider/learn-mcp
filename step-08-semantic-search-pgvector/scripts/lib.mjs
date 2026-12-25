import { existsSync, readFileSync } from "node:fs";
import pg from "pg";

/** Reads one value from the environment, or from the git-ignored .dev.vars file. */
export function readSetting(name) {
	if (process.env[name]) return process.env[name];
	const file = new URL("../.dev.vars", import.meta.url);
	if (existsSync(file)) {
		for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
			const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
			if (match && match[1] === name) return match[2].replace(/^["']|["']$/g, "");
		}
	}
	throw new Error(`${name} is not set. Add it to .dev.vars.`);
}

/** Names of every setting that starts with a prefix, from the environment and the git-ignored .dev.vars file. */
export function listSettingNames(prefix) {
	const names = new Set(Object.keys(process.env).filter((name) => name.startsWith(prefix)));
	const file = new URL("../.dev.vars", import.meta.url);
	if (existsSync(file)) {
		for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
			const match = line.match(/^\s*([A-Z0-9_]+)\s*=/);
			if (match && match[1].startsWith(prefix)) names.add(match[1]);
		}
	}
	return [...names].sort();
}

export async function connect(name) {
	const client = new pg.Client({ connectionString: readSetting(name) });
	client.on("error", () => console.error("Postgres connection error."));
	await client.connect();
	return client;
}

/** Runs owner-side script work inside one company's policies, never on the open connection. */
export async function withOrg(client, orgId, work) {
	await client.query("BEGIN");
	try {
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
		const result = await work();
		await client.query("COMMIT");
		return result;
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
}
