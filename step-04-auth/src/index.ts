import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { createAuth, getMcpResourceUrl, resolveOrigin } from "./auth.ts";
import { renderConsentPage, renderLoginPage, renderSelectCompanyPage } from "./pages.ts";
import { createServer } from "./server.ts";
import { getUserOrganizations, resolveTenantContext, type TenantContext } from "./tenant.ts";

const PUBLIC_OAUTH_CORS_HEADERS: Record<string, string> = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
	"Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version, DPoP",
	"Access-Control-Max-Age": "86400",
};

function isPublicOAuthEndpoint(pathname: string): boolean {
	return (
		pathname.startsWith("/.well-known/") ||
		pathname === "/api/auth/oauth2/register" ||
		pathname === "/api/auth/oauth2/token" ||
		pathname === "/api/auth/oauth2/revoke" ||
		pathname === "/api/auth/oauth2/introspect" ||
		pathname === "/api/auth/jwks"
	);
}

function withPublicOAuthCors(response: Response): Response {
	const headers = new Headers(response.headers);
	for (const [key, value] of Object.entries(PUBLIC_OAUTH_CORS_HEADERS)) {
		if (!headers.has(key)) {
			headers.set(key, value);
		}
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

function jsonRpcError(status: number, code: number, message: string): Response {
	return Response.json(
		{
			jsonrpc: "2.0",
			error: { code, message },
			id: null,
		},
		{ status },
	);
}

// Created once at module scope; reads the verified per-request tenant context from AsyncLocalStorage.
export const handler = createMcpHandler(
	() => {
		const authCtx = getMcpAuthContext();
		const tenant = authCtx?.props?.tenant as TenantContext | undefined;
		if (!tenant) {
			throw new Error("Missing verified tenant context on /mcp request");
		}
		return createServer({
			tenant,
			onNotesChanged: () => {
				handler.notify.resourcesChanged();
			},
		});
	},
	{
		// /mcp enforces bearer JWT verification on every request, so browser clients (claude.ai, ChatGPT, MCP Inspector) may send Origin headers.
		allowedOriginHostnames: "*",
	},
);

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);
		const origin = resolveOrigin(request, env.BETTER_AUTH_URL);

		if (isPublicOAuthEndpoint(url.pathname) && request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: PUBLIC_OAUTH_CORS_HEADERS });
		}

		if (url.pathname === "/mcp") {
			if (request.method === "OPTIONS") {
				return handler(request, env, ctx);
			}

			const auth = createAuth(env, origin);
			const resource = getMcpResourceUrl(origin);
			const protectedHandler = requireMcpAuth(
				auth,
				async (authedRequest, claims) => {
					const userId = typeof claims.sub === "string" ? claims.sub : null;
					const orgId = typeof claims.org_id === "string" ? claims.org_id : null;
					if (!userId || !orgId) {
						return jsonRpcError(
							403,
							-32001,
							"Access token is missing verified user or company claims.",
						);
					}

					// Look up active membership and role in D1 on every request (never trust stale roles).
					const tenant = await resolveTenantContext(env.AUTH_DB, userId, orgId);
					if (!tenant) {
						return jsonRpcError(
							403,
							-32001,
							"Access revoked: you are not a current member of the company bound to this token.",
						);
					}

					const workerCtx = Object.assign(Object.create(ctx) as ExecutionContext, {
						props: { tenant },
					});
					return handler(authedRequest, env, workerCtx);
				},
				{ resource },
			);

			return protectedHandler(request);
		}

		if (url.pathname.startsWith("/.well-known/") || url.pathname.startsWith("/api/auth/")) {
			const auth = createAuth(env, origin);
			const response = await auth.handler(request);
			return isPublicOAuthEndpoint(url.pathname) ? withPublicOAuthCors(response) : response;
		}

		if (url.pathname === "/login" && request.method === "GET") {
			return renderLoginPage();
		}

		if (url.pathname === "/select-company" && request.method === "GET") {
			const auth = createAuth(env, origin);
			const session = await auth.api.getSession({ headers: request.headers });
			if (!session?.user) {
				return Response.redirect(`${origin}/login${url.search}`, 302);
			}
			const orgs = await getUserOrganizations(env.AUTH_DB, session.user.id);
			return renderSelectCompanyPage(orgs);
		}

		if (url.pathname === "/consent" && request.method === "GET") {
			const auth = createAuth(env, origin);
			const session = await auth.api.getSession({ headers: request.headers });
			if (!session?.user) {
				return Response.redirect(`${origin}/login${url.search}`, 302);
			}
			const orgs = await getUserOrganizations(env.AUTH_DB, session.user.id);
			const activeOrgId = (session.session as Record<string, unknown>).activeOrganizationId as
				| string
				| undefined;
			const activeOrg = orgs.find((o) => o.organizationId === activeOrgId) ?? orgs[0];
			const clientId = url.searchParams.get("client_id") ?? "";
			const scopes = (url.searchParams.get("scope") ?? "")
				.split(/\s+/)
				.map((s) => s.trim())
				.filter(Boolean);

			return renderConsentPage({
				clientId,
				scopes,
				userEmail: session.user.email,
				companyName: activeOrg?.name,
			});
		}

		return new Response("Not Found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
