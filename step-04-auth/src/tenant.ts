export type CompanyRole = "admin" | "member" | "owner";

export interface TenantContext {
	userId: string;
	orgId: string;
	orgName: string;
	role: string;
}

export interface UserOrganizationSummary {
	organizationId: string;
	name: string;
	slug: string;
	role: string;
}

export interface CompanyMemberSummary {
	userId: string;
	name: string;
	email: string;
	role: string;
	joinedAt: string;
}

function slugifyCompanyName(input: string, suffix: string): string {
	const base = input
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32);
	return `${base || "company"}-${suffix}`;
}

/**
 * Ensures a user belongs to at least one company (tenant) in D1.
 * On first sign-in / sign-up, creates a personal company with role "admin".
 */
export async function ensurePersonalOrganization(
	db: D1Database,
	user: { id: string; name: string; email: string },
): Promise<string> {
	const existing = await db
		.prepare(`SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1`)
		.bind(user.id)
		.first<{ organizationId: string }>();

	if (existing?.organizationId) {
		return existing.organizationId;
	}

	const now = new Date().toISOString();
	const orgId = `org_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
	const memberId = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
	const label = user.name?.trim() || user.email.split("@")[0] || "Personal";
	const orgName = `${label}'s Company`;
	const slug = slugifyCompanyName(label, orgId.slice(-6));

	await db.batch([
		db
			.prepare(`INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`)
			.bind(orgId, orgName, slug, now),
		db
			.prepare(
				`INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
			)
			.bind(memberId, orgId, user.id, "admin", now),
	]);

	return orgId;
}

/**
 * Lists all companies a user currently belongs to, ordered oldest-first.
 */
export async function getUserOrganizations(
	db: D1Database,
	userId: string,
): Promise<UserOrganizationSummary[]> {
	const result = await db
		.prepare(
			`SELECT o.id AS organizationId, o.name AS name, o.slug AS slug, m.role AS role
       FROM member m
       INNER JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ?
       ORDER BY m.createdAt ASC`,
		)
		.bind(userId)
		.all<UserOrganizationSummary>();

	return result.results ?? [];
}

/**
 * Sets the active organization on a Better Auth session row in D1, verifying
 * membership first so a session can never be bound to a company the user isn't in.
 */
export async function setSessionActiveOrganization(
	db: D1Database,
	sessionId: string,
	userId: string,
	orgId: string,
): Promise<boolean> {
	const membership = await db
		.prepare(`SELECT id FROM member WHERE userId = ? AND organizationId = ? LIMIT 1`)
		.bind(userId, orgId)
		.first<{ id: string }>();

	if (!membership) {
		return false;
	}

	await db
		.prepare(`UPDATE session SET activeOrganizationId = ? WHERE id = ? AND userId = ?`)
		.bind(orgId, sessionId, userId)
		.run();

	return true;
}

/**
 * Resolves the current tenant context from D1 on every /mcp request using the
 * user ID and company ID extracted from the verified access token.
 * Role and membership are never cached in the token or Worker memory.
 */
export async function resolveTenantContext(
	db: D1Database,
	userId: string,
	orgIdFromToken: string,
): Promise<TenantContext | null> {
	const row = await db
		.prepare(
			`SELECT m.userId AS userId, m.organizationId AS orgId, o.name AS orgName, m.role AS role
       FROM member m
       INNER JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ? AND m.organizationId = ?
       LIMIT 1`,
		)
		.bind(userId, orgIdFromToken)
		.first<TenantContext>();

	return row ?? null;
}

/**
 * Lists members of a single company. Callers must enforce admin role first.
 */
export async function listCompanyMembers(
	db: D1Database,
	orgId: string,
): Promise<CompanyMemberSummary[]> {
	const result = await db
		.prepare(
			`SELECT m.userId AS userId, u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
       FROM member m
       INNER JOIN user u ON u.id = m.userId
       WHERE m.organizationId = ?
       ORDER BY m.createdAt ASC`,
		)
		.bind(orgId)
		.all<CompanyMemberSummary>();

	return result.results ?? [];
}

export function isAdminRole(role: string): boolean {
	return role === "admin" || role === "owner";
}
