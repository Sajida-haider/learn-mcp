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

export async function connect(name) {
	const client = new pg.Client({ connectionString: readSetting(name) });
	client.on("error", (error) => console.error("Postgres connection error:", error.message));
	await client.connect();
	return client;
}
