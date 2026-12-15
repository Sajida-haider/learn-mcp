import { cimd } from "@better-auth/cimd";
import { isLoopbackHost } from "@better-auth/core/utils/host";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch.ts";
import {
	ensurePersonalOrganization,
	getUserOrganizations,
	resolveTenantContext,
	setSessionActiveOrganization,
} from "./tenant.ts";

export const MCP_SCOPES = [
	"openid",
	"profile",
	"email",
	"offline_access",
	"notes:read",
	"notes:write",
] as const;

/**
 * Resolves the canonical origin for Better Auth issuer, resource identifier,
 * and OAuth discovery metadata. Loopback requests (local dev and Vitest) use
 * the request's origin so local testing works without production URL overrides.
 */
export function resolveOrigin(request: Request, configuredUrl?: string): string {
	const reqUrl = new URL(request.url);
	if (isLoopbackHost(reqUrl.hostname)) {
		return reqUrl.origin;
	}
	return configuredUrl?.replace(/\/+$/, "") || reqUrl.origin;
}

export function getMcpResourceUrl(origin: string): string {
	return `${origin}/mcp`;
}

async function resolveSessionActiveOrgId(
	db: D1Database,
	sessionId: string,
	user: { id: string; name: string; email: string },
): Promise<string> {
	const sessionRow = await db
		.prepare(`SELECT activeOrganizationId FROM session WHERE id = ? AND userId = ? LIMIT 1`)
		.bind(sessionId, user.id)
		.first<{ activeOrganizationId: string | null }>();

	if (sessionRow?.activeOrganizationId) {
		const valid = await resolveTenantContext(db, user.id, sessionRow.activeOrganizationId);
		if (valid) {
			return valid.orgId;
		}
	}

	const orgId = await ensurePersonalOrganization(db, user);
	await setSessionActiveOrganization(db, sessionId, user.id, orgId);
	return orgId;
}

/**
 * Shared Better Auth plugin list, also imported by the schema generator so D1
 * migrations match the exact runtime configuration.
 */
export function createAuthPlugins(options: { origin: string; db?: D1Database }) {
	const resource = getMcpResourceUrl(options.origin);

	return [
		// Issues asymmetric JWTs and exposes /api/auth/jwks for token verification.
		jwt(),
		// Models companies (tenants), memberships, and roles ('admin' / 'member').
		organization({
			creatorRole: "admin",
		}),
		// Acts as the OAuth 2.1 authorization server + RFC 9728 protected resource metadata.
		mcp({
			loginPage: "/login",
			consentPage: "/consent",
			resource,
			scopes: [...MCP_SCOPES],
			// Keep DCR enabled as the spec-allowed fallback for clients without CIMD (e.g. older hosts).
			allowDynamicClientRegistration: true,
			allowUnauthenticatedClientRegistration: true,
			postLogin: {
				page: "/select-company",
				shouldRedirect: async ({ user, session, isContinuation }) => {
					if (!options.db) {
						return false;
					}
					const sessionRow = await options.db
						.prepare(`SELECT activeOrganizationId FROM session WHERE id = ? AND userId = ? LIMIT 1`)
						.bind(session.id, user.id)
						.first<{ activeOrganizationId: string | null }>();

					if (sessionRow?.activeOrganizationId) {
						const valid = await resolveTenantContext(
							options.db,
							user.id,
							sessionRow.activeOrganizationId,
						);
						if (valid) {
							return false;
						}
					}

					const orgs = await getUserOrganizations(options.db, user.id);
					if (orgs.length <= 1) {
						const orgId =
							orgs[0]?.organizationId ??
							(await ensurePersonalOrganization(options.db, {
								id: user.id,
								name: user.name,
								email: user.email,
							}));
						await setSessionActiveOrganization(options.db, session.id, user.id, orgId);
						return false;
					}

					return !isContinuation ? true : true;
				},
				consentReferenceId: async ({ user, session }) => {
					if (!options.db) {
						return undefined;
					}
					return resolveSessionActiveOrgId(options.db, session.id, {
						id: user.id,
						name: user.name,
						email: user.email,
					});
				},
			},
			customAccessTokenClaims: async ({ user, referenceId }) => {
				if (!options.db || !user?.id) {
					return {};
				}
				if (referenceId) {
					const membership = await resolveTenantContext(options.db, user.id, referenceId);
					if (membership) {
						return { org_id: membership.orgId };
					}
				}
				const orgId = await ensurePersonalOrganization(options.db, {
					id: user.id,
					name: String(user.name ?? ""),
					email: String(user.email ?? ""),
				});
				return { org_id: orgId };
			},
		}),
		// Preferred MCP 2026-07-28 client identification via HTTPS Client ID Metadata Documents.
		cimd({
			fetchClientMetadataResource,
			metadataProfile: "mcp-2026-07-28",
		}),
	];
}

/**
 * Instantiates Better Auth per request using Cloudflare D1 (`env.AUTH_DB`).
 */
export function createAuth(env: Env, origin: string) {
	if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 16) {
		throw new Error(
			"BETTER_AUTH_SECRET is missing or too short. Set it in .dev.vars locally or with `npx cf workers secrets update BETTER_AUTH_SECRET` before deploying.",
		);
	}

	return betterAuth({
		database: env.AUTH_DB,
		secret: env.BETTER_AUTH_SECRET,
		baseURL: origin,
		trustedOrigins: [origin],
		emailAndPassword: {
			enabled: true,
		},
		advanced: {
			ipAddress: {
				ipAddressHeaders: ["cf-connecting-ip"],
			},
		},
		databaseHooks: {
			user: {
				create: {
					after: async (user) => {
						await ensurePersonalOrganization(env.AUTH_DB, {
							id: user.id,
							name: user.name,
							email: user.email,
						});
					},
				},
			},
			session: {
				create: {
					before: async (session) => {
						if ((session as Record<string, unknown>).activeOrganizationId) {
							return;
						}
						const orgs = await getUserOrganizations(env.AUTH_DB, session.userId);
						if (orgs[0]?.organizationId) {
							return {
								data: {
									...session,
									activeOrganizationId: orgs[0].organizationId,
								},
							};
						}
					},
				},
			},
		},
		plugins: createAuthPlugins({
			origin,
			db: env.AUTH_DB,
		}),
	});
}

export type AppAuth = ReturnType<typeof createAuth>;
