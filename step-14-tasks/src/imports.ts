import { env } from "cloudflare:workers";
import { forTenant } from "./db.ts";
import {
	createEnvelope,
	parseEnvelope,
	resolveTenantContext,
	type TenantContext,
	type TenantEnvelope,
} from "./tenant.ts";

export const IMPORT_BATCH_SIZE = 50;
export const MAX_CSV_CHARS = 100_000;
export const MAX_CSV_ROWS = 1000;
const ALLOWED_IMPORT_ROLES = new Set(["member", "admin", "owner"]);
const EXPECTED_HEADER = ["customerid", "orderdate", "productid", "quantity"];

export interface ImportCsvRow {
	rowNumber: number;
	rawLine: string;
}

export interface ImportQueueMessage {
	envelope: TenantEnvelope;
	importId: string;
	rows: ImportCsvRow[];
}

export interface ImportErrorSummary {
	rowNumber: number;
	reason: string;
}

export interface ImportStatusResult {
	company: string;
	importId: string;
	status: "queued" | "processing" | "completed" | "refused";
	totalRows: number;
	rowsDone: number;
	rowsFailed: number;
	finished: boolean;
	refusalReason: string | null;
	errors: ImportErrorSummary[];
	hasMoreErrors: boolean;
}

export class ImportValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ImportValidationError";
	}
}

export function parseCsvForImport(csv: string): ImportCsvRow[] {
	if (csv.length > MAX_CSV_CHARS) {
		throw new ImportValidationError(
			`CSV is too large (${csv.length} chars; max ${MAX_CSV_CHARS}). Split the file or wait for direct uploads.`,
		);
	}
	const lines = csv
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	if (lines.length < 2) {
		throw new ImportValidationError(
			"CSV must include a header row (customerId,orderDate,productId,quantity) and at least one data row.",
		);
	}
	const header = lines[0]!.split(",").map((col) => col.trim().toLowerCase());
	if (
		header.length !== EXPECTED_HEADER.length ||
		EXPECTED_HEADER.some((expected, i) => header[i] !== expected)
	) {
		throw new ImportValidationError(
			"Invalid CSV header. Expected: customerId,orderDate,productId,quantity",
		);
	}
	const dataLines = lines.slice(1);
	if (dataLines.length > MAX_CSV_ROWS) {
		throw new ImportValidationError(
			`CSV has ${dataLines.length} rows (max ${MAX_CSV_ROWS} per call).`,
		);
	}
	return dataLines.map((rawLine, index) => ({
		rowNumber: index + 1,
		rawLine,
	}));
}

function validateCsvRow(rawLine: string):
	| {
			ok: true;
			customerId: number;
			orderDate: string;
			productId: number;
			quantity: number;
	  }
	| { ok: false; reason: string } {
	const parts = rawLine.split(",").map((p) => p.trim());
	if (parts.length !== 4) {
		return { ok: false, reason: "Expected 4 columns: customerId,orderDate,productId,quantity." };
	}
	const [custRaw, dateRaw, prodRaw, qtyRaw] = parts as [string, string, string, string];
	const customerId = Number(custRaw);
	if (!Number.isInteger(customerId) || customerId <= 0 || customerId > 1_000_000) {
		return { ok: false, reason: `Invalid customerId "${custRaw}".` };
	}
	if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw) || Number.isNaN(Date.parse(dateRaw))) {
		return { ok: false, reason: `Invalid orderDate "${dateRaw}" (expected YYYY-MM-DD).` };
	}
	const productId = Number(prodRaw);
	if (!Number.isInteger(productId) || productId <= 0 || productId > 1_000_000) {
		return { ok: false, reason: `Invalid productId "${prodRaw}".` };
	}
	const quantity = Number(qtyRaw);
	if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
		return { ok: false, reason: `Invalid quantity "${qtyRaw}" (must be 1–1000).` };
	}
	return { ok: true, customerId, orderDate: dateRaw, productId, quantity };
}

export async function startBulkImport(
	tenant: TenantContext,
	csv: string,
): Promise<{
	company: string;
	importId: string;
	status: "queued";
	totalRows: number;
	batchCount: number;
}> {
	const rows = parseCsvForImport(csv);
	const importId = `imp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

	await forTenant(tenant, async (query) => {
		await query(
			`INSERT INTO public.imports (org_id, import_id, user_id, status, total_rows)
			 VALUES ($1, $2, $3, 'queued', $4)`,
			[tenant.orgId, importId, tenant.userId, rows.length],
		);
	});

	const queue = (env as unknown as { ORDER_IMPORTS_QUEUE: Queue<ImportQueueMessage> })
		.ORDER_IMPORTS_QUEUE;
	const batches: ImportCsvRow[][] = [];
	for (let i = 0; i < rows.length; i += IMPORT_BATCH_SIZE) {
		batches.push(rows.slice(i, i + IMPORT_BATCH_SIZE));
	}

	const envelope = createEnvelope(tenant, importId);
	await Promise.all(
		batches.map((batchRows) =>
			queue.send({
				envelope,
				importId,
				rows: batchRows,
			}),
		),
	);

	return {
		company: tenant.orgName,
		importId,
		status: "queued",
		totalRows: rows.length,
		batchCount: batches.length,
	};
}

export async function getImportStatus(
	tenant: TenantContext,
	importId: string,
): Promise<ImportStatusResult | null> {
	return forTenant(
		tenant,
		async (query) => {
			const headerRows = await query<{
				import_id: string;
				status: "queued" | "processing" | "completed" | "refused";
				total_rows: number;
				rows_done: number;
				rows_failed: number;
				refusal_reason: string | null;
			}>(
				`SELECT import_id, status, total_rows, rows_done, rows_failed, refusal_reason
				 FROM public.imports
				 WHERE org_id = $1 AND import_id = $2 AND user_id = $3`,
				[tenant.orgId, importId, tenant.userId],
			);
			const row = headerRows[0];
			if (!row) return null;

			const errorRows = await query<{ row_number: number; reason: string }>(
				`SELECT row_number, reason
				 FROM public.import_errors
				 WHERE org_id = $1 AND import_id = $2
				 ORDER BY row_number ASC
				 LIMIT 21`,
				[tenant.orgId, importId],
			);

			return {
				company: tenant.orgName,
				importId: row.import_id,
				status: row.status,
				totalRows: row.total_rows,
				rowsDone: row.rows_done,
				rowsFailed: row.rows_failed,
				finished: row.status === "completed" || row.status === "refused",
				refusalReason: row.refusal_reason,
				errors: errorRows.slice(0, 20).map((e) => ({
					rowNumber: e.row_number,
					reason: e.reason,
				})),
				hasMoreErrors: errorRows.length > 20,
			};
		},
		{ readOnly: true },
	);
}

async function refreshImportCounters(
	query: <Row = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<Row[]>,
	orgId: string,
	importId: string,
): Promise<void> {
	await query(
		`UPDATE public.imports
		 SET rows_done = (SELECT count(*)::int FROM public.imported_order_rows WHERE org_id = $1 AND import_id = $2),
		     rows_failed = (SELECT count(*)::int FROM public.import_errors WHERE org_id = $1 AND import_id = $2),
		     status = CASE
		       WHEN status = 'refused' THEN 'refused'
		       WHEN (
		         (SELECT count(*)::int FROM public.imported_order_rows WHERE org_id = $1 AND import_id = $2) +
		         (SELECT count(*)::int FROM public.import_errors WHERE org_id = $1 AND import_id = $2)
		       ) >= total_rows THEN 'completed'
		       ELSE 'processing'
		     END,
		     updated_at = now()
		 WHERE org_id = $1 AND import_id = $2`,
		[orgId, importId],
	);
}

async function markImportRefused(
	orgId: string,
	userId: string,
	importId: string,
	reason: string,
	db: D1Database,
): Promise<void> {
	// Resolve org routing from D1 tenants table even if the user's membership was removed.
	const orgRow = await db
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
	const orgContext: TenantContext = {
		userId,
		orgId: orgRow.orgId,
		orgName: orgRow.orgName,
		role: "member",
		tier: orgRow.tier,
		dbBinding: orgRow.dbBinding,
	};
	await forTenant(orgContext, async (query) => {
		await query(
			`UPDATE public.imports
			 SET status = 'refused', refusal_reason = $3, updated_at = now()
			 WHERE org_id = $1 AND import_id = $2`,
			[orgId, importId, reason],
		);
	});
}

export async function processImportMessage(
	body: ImportQueueMessage,
	authDb: D1Database,
): Promise<void> {
	const envelope = parseEnvelope(body.envelope);
	const tenant = await resolveTenantContext(authDb, envelope.userId, envelope.orgId);
	if (!tenant || !ALLOWED_IMPORT_ROLES.has(tenant.role)) {
		await markImportRefused(
			envelope.orgId,
			envelope.userId,
			body.importId,
			"Import refused: the user who started this import is no longer an active member of the company.",
			authDb,
		);
		return;
	}

	await forTenant(tenant, async (query) => {
		const header = await query<{ status: string }>(
			`SELECT status FROM public.imports WHERE org_id = $1 AND import_id = $2`,
			[tenant.orgId, body.importId],
		);
		if (header.length === 0 || header[0]!.status === "refused") {
			return;
		}

		await query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [tenant.orgId]);

		for (const row of body.rows) {
			const alreadyDone = await query<{ row_number: number }>(
				`SELECT row_number FROM public.imported_order_rows WHERE org_id = $1 AND import_id = $2 AND row_number = $3`,
				[tenant.orgId, body.importId, row.rowNumber],
			);
			if (alreadyDone.length > 0) continue;

			const alreadyFailed = await query<{ row_number: number }>(
				`SELECT row_number FROM public.import_errors WHERE org_id = $1 AND import_id = $2 AND row_number = $3`,
				[tenant.orgId, body.importId, row.rowNumber],
			);
			if (alreadyFailed.length > 0) continue;

			const parsed = validateCsvRow(row.rawLine);
			if (!parsed.ok) {
				await query(
					`INSERT INTO public.import_errors (org_id, import_id, row_number, reason)
					 VALUES ($1, $2, $3, $4)
					 ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
					[tenant.orgId, body.importId, row.rowNumber, parsed.reason],
				);
				continue;
			}

			const cust = await query(
				`SELECT 1 FROM public.customers WHERE org_id = $1 AND customer_id = $2`,
				[tenant.orgId, parsed.customerId],
			);
			if (cust.length === 0) {
				await query(
					`INSERT INTO public.import_errors (org_id, import_id, row_number, reason)
					 VALUES ($1, $2, $3, $4)
					 ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
					[tenant.orgId, body.importId, row.rowNumber, `Customer ${parsed.customerId} not found.`],
				);
				continue;
			}

			const prod = await query<{ list_price: number }>(
				`SELECT list_price::float8 AS list_price FROM public.products WHERE org_id = $1 AND product_id = $2`,
				[tenant.orgId, parsed.productId],
			);
			if (prod.length === 0) {
				await query(
					`INSERT INTO public.import_errors (org_id, import_id, row_number, reason)
					 VALUES ($1, $2, $3, $4)
					 ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
					[tenant.orgId, body.importId, row.rowNumber, `Product ${parsed.productId} not found.`],
				);
				continue;
			}

			const next = await query<{ order_id: number }>(
				`SELECT coalesce(max(order_id), 0) + 1 AS order_id FROM public.orders WHERE org_id = $1`,
				[tenant.orgId],
			);
			const orderId = next[0]!.order_id;
			const unitPrice = prod[0]!.list_price;

			await query(
				`INSERT INTO public.orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, $4)`,
				[tenant.orgId, orderId, parsed.customerId, parsed.orderDate],
			);
			await query(
				`INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)`,
				[tenant.orgId, orderId, parsed.productId, parsed.quantity, unitPrice],
			);
			await query(
				`INSERT INTO public.imported_order_rows (org_id, import_id, row_number, order_id)
				 VALUES ($1, $2, $3, $4)
				 ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
				[tenant.orgId, body.importId, row.rowNumber, orderId],
			);
		}

		await refreshImportCounters(query, tenant.orgId, body.importId);
	});
}

export async function processImportDlqMessage(
	body: ImportQueueMessage,
	authDb: D1Database,
): Promise<void> {
	const envelope = parseEnvelope(body.envelope);
	const tenant = await resolveTenantContext(authDb, envelope.userId, envelope.orgId);
	if (!tenant) {
		await markImportRefused(
			envelope.orgId,
			envelope.userId,
			body.importId,
			"Import refused before DLQ processing: user is no longer an active member of the company.",
			authDb,
		);
		return;
	}

	await forTenant(tenant, async (query) => {
		const header = await query<{ status: string }>(
			`SELECT status FROM public.imports WHERE org_id = $1 AND import_id = $2`,
			[tenant.orgId, body.importId],
		);
		if (header.length === 0 || header[0]!.status === "refused") {
			return;
		}
		for (const row of body.rows) {
			const done = await query<{ row_number: number }>(
				`SELECT row_number FROM public.imported_order_rows WHERE org_id = $1 AND import_id = $2 AND row_number = $3`,
				[tenant.orgId, body.importId, row.rowNumber],
			);
			if (done.length > 0) continue;

			await query(
				`INSERT INTO public.import_errors (org_id, import_id, row_number, reason)
				 VALUES ($1, $2, $3, $4)
				 ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
				[
					tenant.orgId,
					body.importId,
					row.rowNumber,
					"Moved to dead-letter queue after exhausting retries.",
				],
			);
		}
		await refreshImportCounters(query, tenant.orgId, body.importId);
	});
}

export async function handleImportQueueBatch(
	batch: MessageBatch<ImportQueueMessage>,
	authDb: D1Database,
): Promise<void> {
	const isDlq = batch.queue.endsWith("-dlq");
	for (const message of batch.messages) {
		try {
			if (isDlq) {
				await processImportDlqMessage(message.body, authDb);
			} else {
				await processImportMessage(message.body, authDb);
			}
			message.ack();
		} catch (error) {
			// Invalid envelope/schema cannot succeed on retry; ack it rather than looping.
			if (error instanceof Error && /envelope|Invalid company|Invalid user/i.test(error.message)) {
				message.ack();
			} else {
				console.error("Queue batch message failed; retrying.");
				message.retry();
			}
		}
	}
}
