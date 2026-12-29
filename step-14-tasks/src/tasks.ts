import { env } from "cloudflare:workers";
import { type McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db.ts";
import {
	CONFIRM_EVENT_TYPE,
	type McpTaskStatus,
	type ReportStatus,
	type ReportSummary,
	type SalesReportParams,
} from "./reports.ts";
import { isAdminRole, resolveTenantContext, type TenantContext } from "./tenant.ts";

interface DbTaskRow {
	run_id: string;
	user_id: string;
	report_year: number;
	months_requested: number;
	status: ReportStatus;
	task_status: McpTaskStatus;
	current_step: string;
	progress_pct: number;
	approved_by: string | null;
	refusal_reason: string | null;
	error_message: string | null;
	summary_json: ReportSummary | null;
	created_at: string;
	updated_at: string;
}

const TASK_SELECT = `SELECT run_id, user_id, report_year, months_requested, status, task_status,
	current_step, progress_pct, approved_by, refusal_reason, error_message, summary_json,
	to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
	to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
	FROM public.reports`;

function toMcpTask(row: DbTaskRow) {
	const base = {
		taskId: row.run_id,
		status: row.task_status,
		ttl: 86_400_000,
		createdAt: row.created_at,
		lastUpdatedAt: row.updated_at,
		pollInterval: 2000,
		statusMessage:
			row.refusal_reason ??
			row.error_message ??
			`Step: ${row.current_step} (${row.progress_pct}%)`,
		_meta: {
			progressPct: row.progress_pct,
			currentStep: row.current_step,
			monthsRequested: row.months_requested,
			...(row.task_status === "input_required"
				? {
						inputRequest: {
							message: `This report covers ${row.months_requested} months of orders (more than 1 year). Confirm to proceed.`,
							requestedSchema: {
								type: "object",
								properties: {
									confirm: {
										type: "boolean",
										title: "Run large report?",
									},
								},
								required: ["confirm"],
							},
						},
					}
				: {}),
		},
	};
	return base;
}

async function fetchTaskRow(tenant: TenantContext, taskId: string): Promise<DbTaskRow | null> {
	const rows = await forTenant(
		tenant,
		(query) =>
			query<DbTaskRow>(`${TASK_SELECT} WHERE org_id = $1 AND run_id = $2`, [
				tenant.orgId,
				taskId,
			]),
		{ readOnly: true },
	);
	return rows[0] ?? null;
}

export async function cancelTaskForTenant(
	tenant: TenantContext,
	taskId: string,
): Promise<DbTaskRow> {
	const row = await fetchTaskRow(tenant, taskId);
	if (!row) {
		throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found.");
	}
	if (row.user_id !== tenant.userId && !isAdminRole(tenant.role)) {
		throw new ProtocolError(
			ProtocolErrorCode.InvalidParams,
			"Only the task owner or a company admin may cancel this task.",
		);
	}

	try {
		const wf = (env as unknown as { SALES_REPORT_WORKFLOW: Workflow<SalesReportParams> })
			.SALES_REPORT_WORKFLOW;
		const instance = await wf.get(taskId);
		await instance.terminate();
	} catch {
		// Instance may already be finished or absent in unit-test environments.
	}

	const updated = await forTenant(tenant, (query) =>
		query<DbTaskRow>(
			`UPDATE public.reports
			 SET task_status = 'cancelled',
			     status = 'refused',
			     current_step = 'cancelled',
			     refusal_reason = COALESCE(refusal_reason, 'Cancelled by user.'),
			     cancelled_at = now(),
			     updated_at = now()
			 WHERE org_id = $1 AND run_id = $2
			 RETURNING run_id, user_id, report_year, months_requested, status, task_status,
			   current_step, progress_pct, approved_by, refusal_reason, error_message, summary_json,
			   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
			   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at`,
			[tenant.orgId, taskId],
		),
	);
	return updated[0]!;
}

export async function updateTaskForTenant(
	tenant: TenantContext,
	taskId: string,
	confirmed: boolean,
): Promise<DbTaskRow> {
	const row = await fetchTaskRow(tenant, taskId);
	if (!row) {
		throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found.");
	}
	if (row.user_id !== tenant.userId) {
		throw new ProtocolError(
			ProtocolErrorCode.InvalidParams,
			"Only the user who started this task may respond to its confirmation prompt.",
		);
	}

	// Re-check active membership in D1 right when the answer arrives.
	const active = await resolveTenantContext(env.AUTH_DB, tenant.userId, tenant.orgId);
	if (!active) {
		try {
			const wf = (env as unknown as { SALES_REPORT_WORKFLOW: Workflow<SalesReportParams> })
				.SALES_REPORT_WORKFLOW;
			await (await wf.get(taskId)).terminate();
		} catch {
			// ignore
		}
		const cancelled = await forTenant(tenant, (query) =>
			query<DbTaskRow>(
				`UPDATE public.reports
				 SET task_status = 'cancelled',
				     status = 'refused',
				     current_step = 'cancelled',
				     refusal_reason = 'Cancelled: user is no longer an active member of the company.',
				     cancelled_at = now(),
				     updated_at = now()
				 WHERE org_id = $1 AND run_id = $2
				 RETURNING run_id, user_id, report_year, months_requested, status, task_status,
				   current_step, progress_pct, approved_by, refusal_reason, error_message, summary_json,
				   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
				   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at`,
				[tenant.orgId, taskId],
			),
		);
		return cancelled[0]!;
	}

	if (!confirmed) {
		return cancelTaskForTenant(tenant, taskId);
	}

	try {
		const wf = (env as unknown as { SALES_REPORT_WORKFLOW: Workflow<SalesReportParams> })
			.SALES_REPORT_WORKFLOW;
		const instance = await wf.get(taskId);
		await instance.sendEvent({
			type: CONFIRM_EVENT_TYPE,
			payload: { userId: tenant.userId, confirmed: true },
		});
	} catch {
		// ignore if instance finished
	}

	const updated = await forTenant(tenant, (query) =>
		query<DbTaskRow>(
			`UPDATE public.reports
			 SET task_status = 'working',
			     current_step = 'compute-sales-summary',
			     progress_pct = 25,
			     updated_at = now()
			 WHERE org_id = $1 AND run_id = $2
			 RETURNING run_id, user_id, report_year, months_requested, status, task_status,
			   current_step, progress_pct, approved_by, refusal_reason, error_message, summary_json,
			   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
			   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at`,
			[tenant.orgId, taskId],
		),
	);
	return updated[0]!;
}

export function registerTaskHandlers(server: McpServer, tenant: TenantContext): void {
	const rawServer = server.server;

	rawServer.setRequestHandler(
		"tasks/get",
		{ params: z.object({ taskId: z.string().min(1) }) },
		async ({ taskId }) => {
			const row = await fetchTaskRow(tenant, taskId);
			if (!row) {
				throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found.");
			}
			return toMcpTask(row);
		},
	);

	rawServer.setRequestHandler(
		"tasks/result",
		{ params: z.object({ taskId: z.string().min(1) }) },
		async ({ taskId }) => {
			const row = await fetchTaskRow(tenant, taskId);
			if (!row) {
				throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found.");
			}
			const payload = {
				company: tenant.orgName,
				taskId: row.run_id,
				runId: row.run_id,
				year: row.report_year,
				months: row.months_requested,
				status: row.status,
				taskStatus: row.task_status,
				currentStep: row.current_step,
				progressPct: row.progress_pct,
				refusalReason: row.refusal_reason,
				error: row.error_message,
				summary: row.summary_json,
			};
			return {
				content: [{ type: "text" as const, text: JSON.stringify(payload) }],
				structuredContent: payload,
			};
		},
	);

	rawServer.setRequestHandler(
		"tasks/list",
		{ params: z.object({ cursor: z.string().optional() }).optional() },
		async () => {
			const rows = await forTenant(
				tenant,
				(query) =>
					query<DbTaskRow>(
						`${TASK_SELECT} WHERE org_id = $1 ORDER BY created_at DESC LIMIT 20`,
						[tenant.orgId],
					),
				{ readOnly: true },
			);
			return { tasks: rows.map(toMcpTask) };
		},
	);

	rawServer.setRequestHandler(
		"tasks/cancel",
		{ params: z.object({ taskId: z.string().min(1) }) },
		async ({ taskId }) => {
			const row = await cancelTaskForTenant(tenant, taskId);
			return toMcpTask(row);
		},
	);

	rawServer.setRequestHandler(
		"tasks/update",
		{
			params: z.object({
				taskId: z.string().min(1),
				confirm: z.boolean().optional(),
				action: z.enum(["accept", "decline", "cancel"]).optional(),
				content: z.object({ confirm: z.boolean().optional() }).optional(),
			}),
		},
		async ({ taskId, confirm, action, content }) => {
			const confirmed =
				action === "decline" || action === "cancel"
					? false
					: (confirm ?? content?.confirm ?? action === "accept");
			const row = await updateTaskForTenant(tenant, taskId, confirmed);
			return toMcpTask(row);
		},
	);
}
