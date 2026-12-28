export const BUSINESS_TABLES = [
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

export function checkBusinessSql(entries: Array<[string, string]>): string[] {
	const issues: string[] = [];
	for (const [name, sql] of entries) {
		if (/pg_advisory_xact_lock/.test(sql)) {
			if (!/\$1/.test(sql)) issues.push(`${name}: advisory lock must use the tenant parameter`);
			continue;
		}
		const touchesBusinessTable =
			/\b(?:FROM|JOIN|INSERT\s+INTO|UPDATE)\s+(?:public|staging|nf1|nf2)\./i.test(sql) ||
			/\bVALUES\s*\(\s*\$1/i.test(sql);
		if (!touchesBusinessTable) continue;
		if (!/\$1/.test(sql)) {
			issues.push(`${name}: no tenant parameter`);
			continue;
		}
		if (/\bINSERT\s+INTO|\bUPDATE\b/i.test(sql)) {
			if (!/\bVALUES\s*\(\s*\$1/i.test(sql) && !/\bSET\s+org_id\s*=\s*\$1/i.test(sql)) {
				issues.push(`${name}: write does not put the tenant in org_id`);
			}
		} else if (!/\borg_id\s*=\s*\$1/i.test(sql)) {
			issues.push(`${name}: read has no org_id = $1 filter`);
		}
	}
	return issues;
}

export function checkToolSource(source: string): string[] {
	const issues: string[] = [];
	const blocks = source.split(/(?=server\.registerTool\()/).slice(1);
	for (const [index, block] of blocks.entries()) {
		if (/query(?:<[^>]*>)?\s*\(/.test(block) && !/forTenant\s*\(/.test(block)) {
			issues.push(`tool ${index + 1}: a query runs outside forTenant`);
		}
	}
	return issues;
}

export function checkMigrationSql(source: string): string[] {
	const issues: string[] = [];
	if (!/ENABLE\s+ROW\s+LEVEL\s+SECURITY/i.test(source)) {
		issues.push("migration: no table enables row-level security");
	}
	if (!/FORCE\s+ROW\s+LEVEL\s+SECURITY/i.test(source)) {
		issues.push("migration: no table forces row-level security");
	}
	if (!/FOR\s+ALL\s+TO\s+PUBLIC/i.test(source)) {
		issues.push("migration: policy is not for all roles");
	}
	const setting = "current_setting\\s*\\(\\s*'{1,2}app\\.tenant_id'{1,2}\\s*,\\s*true\\s*\\)";
	if (!new RegExp(setting, "i").test(source)) {
		issues.push("migration: policy does not read app.tenant_id safely");
	}
	if (!new RegExp(`USING\\s*\\(\\s*org_id\\s*=\\s*${setting}\\s*\\)`, "i").test(source)) {
		issues.push("migration: USING is not org_id = current_setting(...)");
	}
	if (/WITH\s+CHECK\s*\(\s*true\s*\)/i.test(source)) {
		issues.push("migration: WITH CHECK (true) would let a write cross companies");
	}
	if (!new RegExp(`WITH\\s+CHECK\\s*\\(\\s*org_id\\s*=\\s*${setting}\\s*\\)`, "i").test(source)) {
		issues.push("migration: WITH CHECK is not org_id = current_setting(...)");
	}
	return issues;
}

export function checkLogging(sources: Array<[string, string]>): string[] {
	const issues: string[] = [];
	for (const [name, source] of sources) {
		for (const line of source.split(/\r?\n/)) {
			if (
				/console\.(?:error|log|warn)\([^)]*[,:]\s*(?:error|row|rows|connectionString|sql)\b/i.test(
					line,
				)
			) {
				issues.push(`${name}: a log line may carry a value, row, SQL or connection string`);
			}
		}
	}
	return issues;
}
