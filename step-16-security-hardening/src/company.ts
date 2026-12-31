import { env } from "cloudflare:workers";
import { forTenant } from "./db.ts";
import { isAdminRole, tenantKey, type TenantContext } from "./tenant.ts";

/** The settings cache is optional: with no SETTINGS_KV binding, every read goes to Neon. */
function settingsKv(): KVNamespace | undefined {
	return (env as unknown as { SETTINGS_KV?: KVNamespace }).SETTINGS_KV;
}

export const MEMBER_ROLES = ["member", "admin"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export interface CompanySettings {
	currency: string;
	fiscalYearStartMonth: number;
	salesThreshold: number;
}

export const DEFAULT_SETTINGS: CompanySettings = {
	currency: "PKR",
	fiscalYearStartMonth: 7,
	salesThreshold: 0,
};

export interface CompanyPlaybook {
	salesTarget: string;
	productTerms: string;
	signOffRules: string;
}

export const DEFAULT_PLAYBOOK: CompanyPlaybook = {
	salesTarget: "Grow monthly recurring revenue by 10% across core categories.",
	productTerms: "Standard catalog pricing in company currency; no unapproved discounts.",
	signOffRules: "Orders above the company sales threshold require manager sign-off.",
};

export const SETTINGS_SQL = {
	read: `SELECT currency, fiscal_year_start_month AS "fiscalYearStartMonth",
		sales_threshold::float8 AS "salesThreshold"
		FROM public.company_settings WHERE org_id = $1`,
	upsert: `INSERT INTO public.company_settings
		(org_id, currency, fiscal_year_start_month, sales_threshold, updated_by, updated_at)
		VALUES ($1, $2, $3, $4, $5, now())
		ON CONFLICT (org_id) DO UPDATE SET
			currency = EXCLUDED.currency,
			fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
			sales_threshold = EXCLUDED.sales_threshold,
			updated_by = EXCLUDED.updated_by,
			updated_at = now()`,
};

export const PLAYBOOK_SQL = {
	read: `SELECT sales_target AS "salesTarget",
		product_terms AS "productTerms",
		sign_off_rules AS "signOffRules"
		FROM public.company_playbook WHERE org_id = $1`,
	upsert: `INSERT INTO public.company_playbook
		(org_id, sales_target, product_terms, sign_off_rules, updated_by, updated_at)
		VALUES ($1, $2, $3, $4, $5, now())
		ON CONFLICT (org_id) DO UPDATE SET
			sales_target = EXCLUDED.sales_target,
			product_terms = EXCLUDED.product_terms,
			sign_off_rules = EXCLUDED.sign_off_rules,
			updated_by = EXCLUDED.updated_by,
			updated_at = now()`,
};

/** Thrown for refusals the caller should see (403-style or not-found). */
export class CompanyError extends Error {
	constructor(
		message: string,
		readonly status: 403 | 404 | 409,
	) {
		super(message);
		this.name = "CompanyError";
	}
}

export function requireAdmin(tenant: TenantContext): void {
	if (!isAdminRole(tenant.role)) {
		throw new CompanyError("403: only company admins can do this.", 403);
	}
}

// --- Settings: Neon (row-level security) with a Workers KV cache under org:<orgId>:settings ---

export async function getSettings(tenant: TenantContext): Promise<CompanySettings> {
	const key = tenantKey(tenant, "settings");
	const kv = settingsKv();
	if (kv) {
		try {
			const cached = await kv.get<CompanySettings>(key, "json");
			if (cached) return cached;
		} catch {
			// A cache miss or outage must never block the real read.
		}
	}
	const rows = await forTenant(
		tenant,
		(query) => query<CompanySettings>(SETTINGS_SQL.read, [tenant.orgId]),
		{ readOnly: true },
	);
	const settings = rows[0] ?? DEFAULT_SETTINGS;
	if (kv) {
		try {
			await kv.put(key, JSON.stringify(settings), { expirationTtl: 300 });
		} catch {
			// Cache write failures are harmless.
		}
	}
	return settings;
}

export async function updateSettings(
	tenant: TenantContext,
	next: CompanySettings,
): Promise<CompanySettings> {
	requireAdmin(tenant);
	await forTenant(tenant, (query) =>
		query(SETTINGS_SQL.upsert, [
			tenant.orgId,
			next.currency,
			next.fiscalYearStartMonth,
			next.salesThreshold,
			tenant.userId,
		]),
	);
	try {
		await settingsKv()?.delete(tenantKey(tenant, "settings"));
	} catch {
		// The cache entry also expires by itself.
	}
	return next;
}

// --- Playbook: Neon (row-level security) with a Workers KV cache under org:<orgId>:playbook ---

export async function getPlaybook(tenant: TenantContext): Promise<CompanyPlaybook> {
	const key = tenantKey(tenant, "playbook");
	const kv = settingsKv();
	if (kv) {
		try {
			const cached = await kv.get<CompanyPlaybook>(key, "json");
			if (cached) return cached;
		} catch {
			// A cache miss or outage must never block the real read.
		}
	}
	const rows = await forTenant(
		tenant,
		(query) => query<CompanyPlaybook>(PLAYBOOK_SQL.read, [tenant.orgId]),
		{ readOnly: true },
	);
	const playbook = rows[0] ?? DEFAULT_PLAYBOOK;
	if (kv) {
		try {
			await kv.put(key, JSON.stringify(playbook), { expirationTtl: 300 });
		} catch {
			// Cache write failures are harmless.
		}
	}
	return playbook;
}

export async function updatePlaybook(
	tenant: TenantContext,
	next: CompanyPlaybook,
): Promise<CompanyPlaybook> {
	requireAdmin(tenant);
	await forTenant(tenant, (query) =>
		query(PLAYBOOK_SQL.upsert, [
			tenant.orgId,
			next.salesTarget,
			next.productTerms,
			next.signOffRules,
			tenant.userId,
		]),
	);
	try {
		await settingsKv()?.delete(tenantKey(tenant, "playbook"));
	} catch {
		// The cache entry also expires by itself.
	}
	return next;
}

// --- Members and invitations: D1 (Better Auth's tables), always inside the tenant context ---

function randomId(prefix: string): string {
	return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export async function inviteMember(
	db: D1Database,
	tenant: TenantContext,
	input: { email: string; role: MemberRole },
): Promise<{ invitationId: string; email: string; role: MemberRole; expiresAt: string }> {
	requireAdmin(tenant);
	const email = input.email.trim().toLowerCase();

	const already = await db
		.prepare(
			`SELECT m.id FROM member m INNER JOIN "user" u ON u.id = m.userId
			 WHERE m.organizationId = ? AND lower(u.email) = ? LIMIT 1`,
		)
		.bind(tenant.orgId, email)
		.first();
	if (already) throw new CompanyError("That person is already a member.", 409);

	const now = new Date();
	const expiresAt = new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString();
	const invitationId = randomId("inv");
	await db.batch([
		// A new invitation replaces any older pending one for the same email in this company.
		db
			.prepare(
				`UPDATE invitation SET status = 'canceled'
				 WHERE organizationId = ? AND lower(email) = ? AND status = 'pending'`,
			)
			.bind(tenant.orgId, email),
		db
			.prepare(
				`INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId)
				 VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
			)
			.bind(
				invitationId,
				tenant.orgId,
				email,
				input.role,
				expiresAt,
				now.toISOString(),
				tenant.userId,
			),
	]);
	return { invitationId, email, role: input.role, expiresAt };
}

/**
 * Accepting an invitation needs a signed-in user whose account email matches the
 * invited email. Every other case returns the same not-found error, so a guessed
 * invitation ID reveals nothing.
 */
export async function acceptInvitation(
	db: D1Database,
	user: { id: string; email: string },
	invitationId: string,
): Promise<{ orgId: string; orgName: string; role: string }> {
	const notFound = new CompanyError("Invitation not found or no longer valid.", 404);
	const invitation = await db
		.prepare(
			`SELECT i.id AS id, i.organizationId AS orgId, i.email AS email, i.role AS role,
				i.expiresAt AS expiresAt, o.name AS orgName
			 FROM invitation i INNER JOIN organization o ON o.id = i.organizationId
			 WHERE i.id = ? AND i.status = 'pending' LIMIT 1`,
		)
		.bind(invitationId)
		.first<{
			id: string;
			orgId: string;
			email: string;
			role: string | null;
			expiresAt: string;
			orgName: string;
		}>();
	if (!invitation) throw notFound;
	if (invitation.email.toLowerCase() !== user.email.trim().toLowerCase()) throw notFound;
	if (!(Date.parse(String(invitation.expiresAt)) > Date.now())) throw notFound;

	const role = invitation.role === "admin" ? "admin" : "member";
	const existing = await db
		.prepare(`SELECT id FROM member WHERE organizationId = ? AND userId = ? LIMIT 1`)
		.bind(invitation.orgId, user.id)
		.first();
	const statements = [
		db.prepare(`UPDATE invitation SET status = 'accepted' WHERE id = ?`).bind(invitation.id),
	];
	if (!existing) {
		statements.push(
			db
				.prepare(
					`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
				)
				.bind(randomId("mem"), invitation.orgId, user.id, role, new Date().toISOString()),
		);
	}
	await db.batch(statements);
	return { orgId: invitation.orgId, orgName: invitation.orgName, role };
}

/** Removes a member by email. Takes effect on their next call, because every request re-checks membership. */
export async function removeMember(
	db: D1Database,
	tenant: TenantContext,
	emailInput: string,
): Promise<void> {
	requireAdmin(tenant);
	const email = emailInput.trim().toLowerCase();
	const notFound = new CompanyError("No member with that email in this company.", 404);

	const target = await db
		.prepare(
			`SELECT m.id AS memberId, m.userId AS userId, m.role AS role
			 FROM member m INNER JOIN "user" u ON u.id = m.userId
			 WHERE m.organizationId = ? AND lower(u.email) = ? LIMIT 1`,
		)
		.bind(tenant.orgId, email)
		.first<{ memberId: string; userId: string; role: string }>();
	if (!target) throw notFound;
	if (target.userId === tenant.userId) {
		throw new CompanyError("You cannot remove yourself. Ask another admin.", 409);
	}
	if (isAdminRole(target.role)) {
		const admins = await db
			.prepare(
				`SELECT count(*) AS n FROM member WHERE organizationId = ? AND role IN ('admin', 'owner')`,
			)
			.bind(tenant.orgId)
			.first<{ n: number }>();
		if ((admins?.n ?? 0) <= 1) {
			throw new CompanyError("A company must keep at least one admin.", 409);
		}
	}
	await db.batch([
		db
			.prepare(`DELETE FROM member WHERE id = ? AND organizationId = ?`)
			.bind(target.memberId, tenant.orgId),
		db
			.prepare(
				`UPDATE session SET activeOrganizationId = NULL WHERE userId = ? AND activeOrganizationId = ?`,
			)
			.bind(target.userId, tenant.orgId),
	]);
}
