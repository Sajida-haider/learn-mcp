import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { CompanyError, requireAdmin } from "./company.ts";
import { forTenant } from "./db.ts";
import {
	createEnvelope,
	isAdminRole,
	parseEnvelope,
	resolveTenantContext,
	type TenantContext,
	type TenantEnvelope,
} from "./tenant.ts";

export interface SalesReportParams {
	envelope: TenantEnvelope;
	year: number;
	months?: number;
}

export interface LargeReportConfirmPayload {
	userId: string;
	confirmed: boolean;
}

export interface ApprovalEventPayload {
	approverUserId: string;
}

export interface ReportSummary {
	year: number;
	orderLinesCount: number;
	totalRevenue: number;
	byMonth: Array<{ month: string; revenue: number }>;
	topProducts: Array<{ product: string; revenue: number }>;
	topCustomers: Array<{ customer: string; revenue: number }>;
}

export type ReportStatus = "running" | "awaiting_approval" | "published" | "refused" | "failed";
export type McpTaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

export interface ReportStatusResult {
	company: string;
	runId: string;
	year: number;
	months: number;
	status: ReportStatus;
	taskStatus: McpTaskStatus;
	currentStep: string;
	progressPct: number;
	approvedBy: string | null;
	refusalReason: string | null;
	error: string | null;
	summary: ReportSummary | null;
}

interface OrderPageRow {
	order_date: string;
	customer: string;
	product: string;
	line_total: number;
}

const APPROVAL_EVENT_TYPE = "report-approval";
export const CONFIRM_EVENT_TYPE = "large-report-confirm";
const PAGE_SIZE = 200;

async function resolveWorkflowTenant(
	authDb: D1Database,
	userId: string,
	orgId: string,
): Promise<TenantContext | null> {
	return resolveTenantContext(authDb, userId, orgId);
}

/**
 * Loads one year of order lines from Neon in pages and computes monthly,
 * product, and customer totals. Safe to retry because it is a read-only query.
 */
export async function computeYearSalesSummary(
	tenant: TenantContext,
	year: number,
): Promise<ReportSummary> {
	const start = `${year}-01-01`;
	const end = `${year}-12-31`;
	const byMonthMap = new Map<string, number>();
	const byProductMap = new Map<string, number>();
	const byCustomerMap = new Map<string, number>();
	let orderLinesCount = 0;
	let totalRevenue = 0;
	let offset = 0;

	while (true) {
		const page = await forTenant(
			tenant,
			(query) =>
				query<OrderPageRow>(
					`SELECT to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
						c.name AS customer,
						p.name AS product,
						(oi.quantity * oi.unit_price)::float8 AS line_total
					 FROM public.orders AS o
					 JOIN public.order_items AS oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
					 JOIN public.customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
					 JOIN public.products AS p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
					 WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
					 ORDER BY o.order_date ASC, o.order_id ASC, oi.product_id ASC
					 LIMIT $4 OFFSET $5`,
					[tenant.orgId, start, end, PAGE_SIZE, offset],
				),
			{ readOnly: true },
		);

		for (const row of page) {
			orderLinesCount += 1;
			totalRevenue += row.line_total;
			const month = row.order_date.slice(0, 7);
			byMonthMap.set(month, (byMonthMap.get(month) ?? 0) + row.line_total);
			byProductMap.set(row.product, (byProductMap.get(row.product) ?? 0) + row.line_total);
			byCustomerMap.set(row.customer, (byCustomerMap.get(row.customer) ?? 0) + row.line_total);
		}

		if (page.length < PAGE_SIZE) break;
		offset += PAGE_SIZE;
	}

	const byMonth = Array.from(byMonthMap.entries())
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([month, revenue]) => ({ month, revenue }));
	const topProducts = Array.from(byProductMap.entries())
		.sort(([, a], [, b]) => b - a)
		.slice(0, 10)
		.map(([product, revenue]) => ({ product, revenue }));
	const topCustomers = Array.from(byCustomerMap.entries())
		.sort(([, a], [, b]) => b - a)
		.slice(0, 10)
		.map(([customer, revenue]) => ({ customer, revenue }));

	return {
		year,
		orderLinesCount,
		totalRevenue,
		byMonth,
		topProducts,
		topCustomers,
	};
}

/**
 * Idempotent publish-step authority check: re-checks in D1 that both the
 * approver is still an admin of the company and the starter is still a member
 * right before publishing. If either lost authority, marks the report refused.
 */
export async function finalizeReportPublication(
	authDb: D1Database,
	envelope: TenantEnvelope,
	runId: string,
	approverUserId: string,
): Promise<{ published: boolean; reason?: string }> {
	const starter = await resolveTenantContext(authDb, envelope.userId, envelope.orgId);
	if (!starter) {
		await markReportOutcome(authDb, envelope.orgId, runId, {
			status: "refused",
			currentStep: "publish-refused",
			refusalReason: "Refused: the user who started this report is no longer a company member.",
		});
		return {
			published: false,
			reason: "Refused: the user who started this report is no longer a company member.",
		};
	}

	const approver = await resolveTenantContext(authDb, approverUserId, envelope.orgId);
	if (!approver || !isAdminRole(approver.role)) {
		await forTenant(starter, async (query) => {
			await query(
				`UPDATE public.reports
				 SET status = 'refused',
				     current_step = 'publish-refused',
				     refusal_reason = $3,
				     updated_at = now()
				 WHERE org_id = $1 AND run_id = $2`,
				[starter.orgId, runId, "Refused: the approver is no longer an admin of this company."],
			);
		});
		return {
			published: false,
			reason: "Refused: the approver is no longer an admin of this company.",
		};
	}

	await forTenant(approver, async (query) => {
		await query(
			`UPDATE public.reports
			 SET status = 'published',
			     task_status = 'completed',
			     current_step = 'published',
			     progress_pct = 100,
			     approved_by = $3,
			     refusal_reason = NULL,
			     updated_at = now()
			 WHERE org_id = $1 AND run_id = $2`,
			[approver.orgId, runId, approverUserId],
		);
	});
	return { published: true };
}

async function markReportOutcome(
	authDb: D1Database,
	orgId: string,
	runId: string,
	update: {
		status: ReportStatus;
		taskStatus?: McpTaskStatus;
		currentStep: string;
		progressPct?: number;
		refusalReason?: string;
		errorMessage?: string;
	},
): Promise<void> {
	const orgRow = await authDb
		.prepare(
			`SELECT o.id AS orgId, o.name AS orgName, COALESCE(t.tier, 'shared') AS tier, t.db_binding AS dbBinding
			 FROM organization o
			 LEFT JOIN tenants t ON t.org_id = o.id
			 WHERE o.id = ?
			 LIMIT 1`,
		)
		.bind(orgId)
		.first<{
			orgId: string;
			orgName: string;
			tier: "shared" | "enterprise";
			dbBinding: string | null;
		}>();
	if (!orgRow) return;
	const orgCtx: TenantContext = {
		userId: "system",
		orgId: orgRow.orgId,
		orgName: orgRow.orgName,
		role: "admin",
		tier: orgRow.tier,
		dbBinding: orgRow.dbBinding,
	};
	await forTenant(orgCtx, async (query) => {
		await query(
			`UPDATE public.reports
			 SET status = $3,
			     task_status = COALESCE($4, task_status),
			     current_step = $5,
			     progress_pct = COALESCE($6, progress_pct),
			     refusal_reason = COALESCE($7, refusal_reason),
			     error_message = COALESCE($8, error_message),
			     updated_at = now()
			 WHERE org_id = $1 AND run_id = $2`,
			[
				orgId,
				runId,
				update.status,
				update.taskStatus ?? null,
				update.currentStep,
				update.progressPct ?? null,
				update.refusalReason ?? null,
				update.errorMessage ?? null,
			],
		);
	});
}

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, SalesReportParams> {
	async run(event: WorkflowEvent<SalesReportParams>, step: WorkflowStep): Promise<void> {
		const envelope = parseEnvelope(event.payload.envelope);
		const year = event.payload.year;
		const months = event.payload.months ?? 12;
		const runId = event.instanceId;

		if (months > 12) {
			await step.do("request-large-report-confirmation", async () => {
				await markReportOutcome(this.env.AUTH_DB, envelope.orgId, runId, {
					status: "running",
					taskStatus: "input_required",
					currentStep: "awaiting-confirmation",
					progressPct: 10,
				});
			});

			let confirmation: { payload: LargeReportConfirmPayload } | null = null;
			try {
				confirmation = await step.waitForEvent<LargeReportConfirmPayload>(
					"wait-for-large-report-confirm",
					{ type: CONFIRM_EVENT_TYPE, timeout: "7 days" },
				);
			} catch {
				await step.do("mark-confirmation-expired", async () => {
					await markReportOutcome(this.env.AUTH_DB, envelope.orgId, runId, {
						status: "failed",
						taskStatus: "failed",
						currentStep: "confirmation-expired",
						errorMessage: "Large-report confirmation timed out after 7 days.",
					});
				});
				return;
			}

			if (!confirmation.payload.confirmed) {
				await step.do("mark-confirmation-declined", async () => {
					await markReportOutcome(this.env.AUTH_DB, envelope.orgId, runId, {
						status: "refused",
						taskStatus: "cancelled",
						currentStep: "cancelled",
						refusalReason: "Cancelled by user during confirmation.",
					});
				});
				return;
			}

			await step.do("mark-confirmed-working", async () => {
				await markReportOutcome(this.env.AUTH_DB, envelope.orgId, runId, {
					status: "running",
					taskStatus: "working",
					currentStep: "compute-sales-summary",
					progressPct: 25,
				});
			});
		}

		const summary = await step.do("compute-sales-summary", async () => {
			const tenant = await resolveWorkflowTenant(this.env.AUTH_DB, envelope.userId, envelope.orgId);
			if (!tenant) {
				await markReportOutcome(this.env.AUTH_DB, envelope.orgId, runId, {
					status: "refused",
					taskStatus: "cancelled",
					currentStep: "compute-sales-summary",
					refusalReason: "Refused: user is no longer an active member of the company.",
				});
				return null;
			}
			await markReportOutcome(this.env.AUTH_DB, envelope.orgId, runId, {
				status: "running",
				taskStatus: "working",
				currentStep: "compute-sales-summary",
				progressPct: 50,
			});
			return computeYearSalesSummary(tenant, year);
		});

		if (!summary) return;

		await step.do("save-draft-report", async () => {
			const tenant = await resolveWorkflowTenant(this.env.AUTH_DB, envelope.userId, envelope.orgId);
			if (!tenant) return;
			await forTenant(tenant, async (query) => {
				await query(
					`INSERT INTO public.reports (org_id, run_id, user_id, report_year, months_requested, status, task_status, current_step, progress_pct, summary_json)
					 VALUES ($1, $2, $3, $4, $5, 'awaiting_approval', 'working', 'awaiting_approval', 85, $6::jsonb)
					 ON CONFLICT (org_id, run_id) DO UPDATE SET
					   status = CASE WHEN public.reports.status IN ('published', 'refused') THEN public.reports.status ELSE 'awaiting_approval' END,
					   task_status = CASE WHEN public.reports.task_status IN ('completed', 'cancelled', 'failed') THEN public.reports.task_status ELSE 'working' END,
					   current_step = CASE WHEN public.reports.status IN ('published', 'refused') THEN public.reports.current_step ELSE 'awaiting_approval' END,
					   progress_pct = CASE WHEN public.reports.status IN ('published', 'refused') THEN public.reports.progress_pct ELSE 85 END,
					   summary_json = EXCLUDED.summary_json,
					   updated_at = now()`,
					[tenant.orgId, runId, tenant.userId, year, months, JSON.stringify(summary)],
				);
			});
		});

		let approvalEvent: { payload: ApprovalEventPayload } | null = null;
		try {
			approvalEvent = await step.waitForEvent<ApprovalEventPayload>("wait-for-approval", {
				type: APPROVAL_EVENT_TYPE,
				timeout: "7 days",
			});
		} catch {
			await step.do("mark-approval-expired", async () => {
				await markReportOutcome(this.env.AUTH_DB, envelope.orgId, runId, {
					status: "failed",
					taskStatus: "failed",
					currentStep: "approval-expired",
					errorMessage: "Approval timed out after 7 days.",
				});
			});
			return;
		}

		await step.do("publish-report", async () => {
			await finalizeReportPublication(
				this.env.AUTH_DB,
				envelope,
				runId,
				approvalEvent.payload.approverUserId,
			);
		});
	}
}

export async function startSalesReportRun(
	tenant: TenantContext,
	year: number,
	months: number = 12,
): Promise<{
	company: string;
	runId: string;
	year: number;
	months: number;
	status: "running";
	taskStatus: McpTaskStatus;
	progressPct: number;
}> {
	const runId = `rep_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
	const envelope = createEnvelope(tenant, runId);
	const initialTaskStatus: McpTaskStatus = months > 12 ? "input_required" : "working";
	const initialStep = months > 12 ? "awaiting-confirmation" : "queued";
	const initialPct = months > 12 ? 10 : 5;

	await forTenant(tenant, async (query) => {
		await query(
			`INSERT INTO public.reports (org_id, run_id, user_id, report_year, months_requested, status, task_status, current_step, progress_pct)
			 VALUES ($1, $2, $3, $4, $5, 'running', $6, $7, $8)`,
			[tenant.orgId, runId, tenant.userId, year, months, initialTaskStatus, initialStep, initialPct],
		);
	});

	const workflow = (await import("cloudflare:workers")).env as unknown as {
		SALES_REPORT_WORKFLOW: Workflow<SalesReportParams>;
	};
	await workflow.SALES_REPORT_WORKFLOW.create({
		id: runId,
		params: { envelope, year, months },
	});

	return {
		company: tenant.orgName,
		runId,
		year,
		months,
		status: "running",
		taskStatus: initialTaskStatus,
		progressPct: initialPct,
	};
}

export async function getSalesReportStatus(
	tenant: TenantContext,
	runId: string,
): Promise<ReportStatusResult | null> {
	return forTenant(
		tenant,
		async (query) => {
			const rows = await query<{
				run_id: string;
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
			}>(
				`SELECT run_id, report_year, months_requested, status, task_status,
				        current_step, progress_pct, approved_by,
				        refusal_reason, error_message, summary_json
				 FROM public.reports
				 WHERE org_id = $1 AND run_id = $2`,
				[tenant.orgId, runId],
			);
			const row = rows[0];
			if (!row) return null;
			return {
				company: tenant.orgName,
				runId: row.run_id,
				year: row.report_year,
				months: row.months_requested,
				status: row.status,
				taskStatus: row.task_status,
				currentStep: row.current_step,
				progressPct: row.progress_pct,
				approvedBy: row.approved_by,
				refusalReason: row.refusal_reason,
				error: row.error_message,
				summary: row.summary_json,
			};
		},
		{ readOnly: true },
	);
}

export async function approveSalesReportRun(
	tenant: TenantContext,
	runId: string,
): Promise<{ company: string; runId: string; approvedBy: string; status: "approval_sent" }> {
	requireAdmin(tenant);

	const existing = await getSalesReportStatus(tenant, runId);
	if (!existing) {
		throw new CompanyError("Report run not found.", 404);
	}
	if (existing.status === "published") {
		throw new CompanyError("This report is already published.", 409);
	}
	if (existing.status === "refused" || existing.status === "failed") {
		throw new CompanyError(`Cannot approve a report with status "${existing.status}".`, 409);
	}

	const workflow = (await import("cloudflare:workers")).env as unknown as {
		SALES_REPORT_WORKFLOW: Workflow<SalesReportParams>;
	};
	const instance = await workflow.SALES_REPORT_WORKFLOW.get(runId);
	await instance.sendEvent({
		type: APPROVAL_EVENT_TYPE,
		payload: { approverUserId: tenant.userId },
	});

	return {
		company: tenant.orgName,
		runId,
		approvedBy: tenant.userId,
		status: "approval_sent",
	};
}
