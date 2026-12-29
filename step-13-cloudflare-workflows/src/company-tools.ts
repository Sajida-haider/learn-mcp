import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
	CompanyError,
	getSettings,
	inviteMember,
	MEMBER_ROLES,
	removeMember,
	updatePlaybook,
	updateSettings,
} from "./company.ts";
import { getUserOrganizations, type TenantContext } from "./tenant.ts";
import { enforceWriteRateLimit, RateLimitError } from "./user-state.ts";

const READ_ONLY = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
} as const;
const WRITE = {
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
} as const;
const DESTRUCTIVE = {
	readOnlyHint: false,
	destructiveHint: true,
	idempotentHint: true,
	openWorldHint: false,
} as const;

const SettingsShape = z.object({
	currency: z.string().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code such as PKR."),
	fiscalYearStartMonth: z.number().int().min(1).max(12),
	salesThreshold: z.number().min(0).max(1_000_000_000_000),
});

const PlaybookShape = z.object({
	salesTarget: z.string().trim().min(1).max(240),
	productTerms: z.string().trim().min(1).max(240),
	signOffRules: z.string().trim().min(1).max(240),
});

function reply<T extends Record<string, unknown>>(data: T) {
	return {
		content: [{ type: "text" as const, text: JSON.stringify(data) }],
		structuredContent: data,
	};
}

function refusal(error: unknown) {
	if (error instanceof CompanyError || error instanceof RateLimitError) {
		return { isError: true as const, content: [{ type: "text" as const, text: error.message }] };
	}
	console.error("Company tool failed.");
	return {
		isError: true as const,
		content: [
			{ type: "text" as const, text: "That request could not be completed. Please try again." },
		],
	};
}

/**
 * Company tools. None takes a company or user ID: the company and caller come from
 * the verified tenant context, and people are identified by email.
 */
export function registerCompanyTools(server: McpServer, tenant: TenantContext): void {
	server.registerTool(
		"list_my_companies",
		{
			title: "List My Companies",
			description:
				"List the companies you belong to and your role in each. A connection speaks for one company; to work in another, reconnect the connector and pick that company. No tool switches company.",
			inputSchema: z.object({}),
			outputSchema: z.object({
				current: z.string(),
				companies: z.array(
					z.object({ name: z.string(), role: z.string(), isCurrent: z.boolean() }),
				),
				howToSwitch: z.string(),
			}),
			annotations: READ_ONLY,
		},
		async () => {
			try {
				const orgs = await getUserOrganizations(env.AUTH_DB, tenant.userId);
				return reply({
					current: tenant.orgName,
					companies: orgs.map((o) => ({
						name: o.name,
						role: o.role,
						isCurrent: o.organizationId === tenant.orgId,
					})),
					howToSwitch: "Disconnect and reconnect this connector, then choose the other company.",
				});
			} catch (error) {
				return refusal(error);
			}
		},
	);

	server.registerTool(
		"get_company_settings",
		{
			title: "Get Company Settings",
			description:
				"Show your company's settings: currency, fiscal year start month and sales threshold. Any member can read them. Do not pass a company ID.",
			inputSchema: z.object({}),
			outputSchema: z.object({ company: z.string(), settings: SettingsShape }),
			annotations: READ_ONLY,
		},
		async () => {
			try {
				return reply({ company: tenant.orgName, settings: await getSettings(tenant) });
			} catch (error) {
				return refusal(error);
			}
		},
	);

	server.registerTool(
		"update_company_settings",
		{
			title: "Update Company Settings",
			description:
				"Admin only. Change your company's currency (3-letter code), fiscal year start month (1-12) and sales threshold. Members get a 403-style refusal. Do not pass a company ID.",
			inputSchema: SettingsShape,
			outputSchema: z.object({ company: z.string(), settings: SettingsShape }),
			annotations: WRITE,
		},
		async (input) => {
			try {
				await enforceWriteRateLimit(tenant);
				return reply({ company: tenant.orgName, settings: await updateSettings(tenant, input) });
			} catch (error) {
				return refusal(error);
			}
		},
	);

	server.registerTool(
		"update_company_playbook",
		{
			title: "Update Company Playbook",
			description:
				"Admin only. Set your company's salesTarget, productTerms and signOffRules (each 1-240 chars, stored as plain data for the company-playbook skill). Members get a 403-style refusal. Do not pass a company ID.",
			inputSchema: PlaybookShape,
			outputSchema: z.object({ company: z.string(), playbook: PlaybookShape }),
			annotations: WRITE,
		},
		async (input) => {
			try {
				await enforceWriteRateLimit(tenant);
				return reply({ company: tenant.orgName, playbook: await updatePlaybook(tenant, input) });
			} catch (error) {
				return refusal(error);
			}
		},
	);

	server.registerTool(
		"invite_member",
		{
			title: "Invite Member",
			description:
				"Admin only. Invite a person to your company by email, as a member or an admin. The server sends no email: share the returned link with them. They must sign in with that same email and open the link to accept. Do not pass a company or user ID.",
			inputSchema: z.object({
				email: z.string().trim().email().max(254),
				role: z.enum(MEMBER_ROLES).default("member"),
			}),
			outputSchema: z.object({
				company: z.string(),
				email: z.string(),
				role: z.string(),
				expiresAt: z.string(),
				acceptLink: z.string(),
			}),
			annotations: WRITE,
		},
		async ({ email, role }) => {
			try {
				await enforceWriteRateLimit(tenant);
				const invite = await inviteMember(env.AUTH_DB, tenant, { email, role });
				const link = new URL("/accept-invitation", env.BETTER_AUTH_URL);
				link.searchParams.set("id", invite.invitationId);
				return reply({
					company: tenant.orgName,
					email: invite.email,
					role: invite.role,
					expiresAt: invite.expiresAt,
					acceptLink: link.toString(),
				});
			} catch (error) {
				return refusal(error);
			}
		},
	);

	server.registerTool(
		"remove_member",
		{
			title: "Remove Member",
			description:
				"Admin only. Remove a person from your company by email. They lose access on their next call. You cannot remove yourself or the last admin. Do not pass a company or user ID.",
			inputSchema: z.object({ email: z.string().trim().email().max(254) }),
			outputSchema: z.object({ company: z.string(), removed: z.string() }),
			annotations: DESTRUCTIVE,
		},
		async ({ email }) => {
			try {
				await enforceWriteRateLimit(tenant);
				await removeMember(env.AUTH_DB, tenant, email);
				return reply({ company: tenant.orgName, removed: email.trim().toLowerCase() });
			} catch (error) {
				return refusal(error);
			}
		},
	);
}
