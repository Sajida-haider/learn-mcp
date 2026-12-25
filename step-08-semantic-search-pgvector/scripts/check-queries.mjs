import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const issues = [];

function businessSqlLiterals(source, name) {
	const literals = [
		...[...source.matchAll(/`([^`]*)`/gs)].map((m) => m[1]),
		...[...source.matchAll(/'([^'\\]*(?:\\.[^'\\]*)*)'/gs)].map((m) => m[1]),
	];
	for (const sql of literals) {
		if (sql.includes("${QUESTIONS.") || /pg_advisory_xact_lock/.test(sql)) continue;
		if (!/\bSELECT\b|\bINSERT\s+INTO\b|\bUPDATE\b/i.test(sql)) continue;
		const touchesBusiness =
			/\b(?:FROM|JOIN|INSERT\s+INTO|UPDATE)\s+(?:public|staging|nf1|nf2)\./i.test(sql) ||
			/\bVALUES\s*\(\s*\$1/i.test(sql);
		if (!touchesBusiness) continue;
		if (!/\$1/.test(sql)) {
			issues.push(`${name}: a business query has no tenant parameter`);
		} else if (/\bINSERT\s+INTO|\bUPDATE\b/i.test(sql)) {
			if (!/\bVALUES\s*\(\s*\$1/i.test(sql) && !/\bSET\s+org_id\s*=\s*\$1/i.test(sql)) {
				issues.push(`${name}: a write does not put the tenant in org_id`);
			}
		} else if (!/\borg_id\s*=\s*\$1/i.test(sql)) {
			issues.push(`${name}: a business query has no org_id = $1 filter`);
		}
	}
}

function toolSource(source) {
	const blocks = source.split(/(?=server\.registerTool\()/).slice(1);
	for (const [index, block] of blocks.entries()) {
		if (/query(?:<[^>]*>)?\s*\(/.test(block) && !/forTenant\s*\(/.test(block)) {
			issues.push(`server.ts tool ${index + 1}: a query runs outside forTenant`);
		}
	}
}

const tables = [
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
];

function migration(source) {
	for (const table of tables) {
		if (!source.includes(`'${table}'`))
			issues.push(`006: ${table} is missing from the policy migration`);
	}
	if (!/ENABLE\s+ROW\s+LEVEL\s+SECURITY/i.test(source))
		issues.push("006: no ENABLE ROW LEVEL SECURITY");
	if (!/FORCE\s+ROW\s+LEVEL\s+SECURITY/i.test(source))
		issues.push("006: no FORCE ROW LEVEL SECURITY");
	if (!/FOR\s+ALL\s+TO\s+PUBLIC/i.test(source)) issues.push("006: policy is not for all roles");
	if (
		!/USING\s*\(\s*org_id\s*=\s*current_setting\s*\(\s*'{1,2}app\.tenant_id'{1,2}\s*,\s*true\s*\)\s*\)/i.test(
			source,
		)
	) {
		issues.push("006: USING is not org_id = current_setting(...)");
	}
	if (/WITH\s+CHECK\s*\(\s*true\s*\)/i.test(source)) {
		issues.push("006: WITH CHECK (true) would let a write cross companies");
	}
	if (
		!/WITH\s+CHECK\s*\(\s*org_id\s*=\s*current_setting\s*\(\s*'{1,2}app\.tenant_id'{1,2}\s*,\s*true\s*\)\s*\)/i.test(
			source,
		)
	) {
		issues.push("006: WITH CHECK is not org_id = current_setting(...)");
	}
	if (!/REVOKE\s+TRUNCATE/i.test(source)) issues.push("006: TRUNCATE was not revoked");
}

function logging(sources) {
	for (const [name, source] of sources) {
		for (const line of source.split(/\r?\n/)) {
			if (
				/console\.(?:error|log|warn)\([^)]*[,:]\s*(?:error|row|rows|connectionString|sql)\b/i.test(
					line,
				)
			) {
				issues.push(`${name}: a log may carry a value, row, SQL or connection string`);
			}
		}
	}
}

const questions = read("src/questions.ts");
const server = read("src/server.ts");
const db = read("src/db.ts");
const lib = read("scripts/lib.mjs");
const migrateScript = read("scripts/migrate.mjs");
const seedScript = read("scripts/seed-company.mjs");
const rls = read("db/migrations/006_row_level_security.sql");
const company = read("src/company.ts");
const companyTools = read("src/company-tools.ts");
const settingsMigration = read("db/migrations/007_company_settings.sql");

businessSqlLiterals(questions, "questions.ts");
businessSqlLiterals(server, "server.ts");
businessSqlLiterals(company, "company.ts");
toolSource(server);
toolSource(companyTools);
migration(rls);
for (const [needle, label] of [
	[/ENABLE\s+ROW\s+LEVEL\s+SECURITY/i, "ENABLE ROW LEVEL SECURITY"],
	[/FORCE\s+ROW\s+LEVEL\s+SECURITY/i, "FORCE ROW LEVEL SECURITY"],
	[/FOR\s+ALL\s+TO\s+PUBLIC/i, "a policy for all roles"],
	[/WITH\s+CHECK\s*\(\s*org_id\s*=\s*current_setting/i, "WITH CHECK on org_id"],
	[/REVOKE\s+TRUNCATE/i, "REVOKE TRUNCATE"],
]) {
	if (!needle.test(settingsMigration)) issues.push(`007: missing ${label}`);
}
if (/WITH\s+CHECK\s*\(\s*true\s*\)/i.test(settingsMigration)) {
	issues.push("007: WITH CHECK (true) would let a write cross companies");
}
logging([
	["server.ts", server],
	["db.ts", db],
	["company.ts", company],
	["company-tools.ts", companyTools],
	["lib.mjs", lib],
]);

if (!db.includes("set_config('app.tenant_id', $1, true)")) {
	issues.push("db.ts: forTenant does not set the transaction-local company");
}
if (/set_config\('app\.tenant_id',\s*\$1,\s*false\)/.test(db)) {
	issues.push("db.ts: the company is set on the whole connection");
}
if (!migrateScript.includes('withOrg(client, "demo"')) {
	issues.push("migrate.mjs: migrations do not run under a company");
}
if (
	!seedScript.includes('withOrg(client, "demo"') ||
	!seedScript.includes("withOrg(client, orgId")
) {
	issues.push("seed-company.mjs: copies do not run under a company");
}

if (process.argv.includes("--plant")) {
	const checks = [];
	const badPolicy = rls.replace(
		/WITH CHECK \(org_id = current_setting\(''app\.tenant_id'', true\)\)/,
		"WITH CHECK (true)",
	);
	checks.push({
		bug: "WITH CHECK (true) on a business table",
		caughtBy: "migration policy check",
		fails: /WITH\s+CHECK\s*\(\s*true\s*\)/i.test(badPolicy),
	});
	const badTool = server.replace("await forTenant(", "await Promise.resolve(");
	checks.push({
		bug: "a tool query outside forTenant",
		caughtBy: "tool-source check",
		fails: badTool
			.split(/(?=server\.registerTool\()/)
			.slice(1)
			.some((block) => /query(?:<[^>]*>)?\s*\(/.test(block) && !/forTenant\s*\(/.test(block)),
	});
	const badQuery = questions.replace("WHERE i.org_id = $1", "WHERE $1 IS NOT NULL");
	const badQueryBlock = badQuery.match(/SELECT p\.name[\s\S]*?LIMIT 10/)?.[0] ?? "";
	checks.push({
		bug: "a business query with no org_id filter",
		caughtBy: "business-query source check",
		fails: /\$1/.test(badQueryBlock) && !/\borg_id\s*=\s*\$1/i.test(badQueryBlock),
	});
	const badDb = db.replace(", true)", ", false)");
	checks.push({
		bug: "company set on the whole connection",
		caughtBy: "forTenant source check",
		fails: /set_config\('app\.tenant_id',\s*\$1,\s*false\)/.test(badDb),
	});
	for (const check of checks) {
		console.log(`${check.fails ? "CAUGHT" : "MISSED"}  ${check.bug} -> ${check.caughtBy}`);
	}
} else {
	if (issues.length) {
		console.error("Business-query checks failed:");
		for (const issue of issues) console.error(`- ${issue}`);
		process.exitCode = 1;
	} else {
		console.log("Business-query checks passed.");
	}
}
