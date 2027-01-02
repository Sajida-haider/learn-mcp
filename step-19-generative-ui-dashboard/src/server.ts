import {
	RESOURCE_MIME_TYPE,
	registerAppResource,
	registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import kpiCardHtml from "../dist/widgets/kpi-card.html?raw";
import orderFormHtml from "../dist/widgets/order-form.html?raw";
import ordersTableHtml from "../dist/widgets/orders-table.html?raw";
import salesChartHtml from "../dist/widgets/sales-chart.html?raw";
import taskStatusHtml from "../dist/widgets/task-status.html?raw";
import { forTenant } from "./db.ts";
import { decodeCursor, encodeCursor, type CursorFilters } from "./pagination.ts";
import {
	COMPARISON_NAMES,
	COMPARISONS,
	KPI_PERIODS,
	KPI_SQL,
	type KpiPeriod,
	LIST_ORDERS_SQL,
	QUESTION_NAMES,
	QUESTIONS,
	SUMMARY_GROUPS,
	SUMMARY_SQL,
	type SummaryGroup,
} from "./questions.ts";
import { CompanyError, getSettings, requireAdmin } from "./company.ts";
import { registerCompanyTools } from "./company-tools.ts";
import {
	EVENT_TYPES,
	enqueueOutboxEvents,
	getMonthlySalesThreshold,
	listRecentEvents,
	type OutboxEventRecord,
	registerEventHandlers,
	setMonthlySalesThreshold,
	subscribeUserToEvents,
} from "./events.ts";
import {
	recordAuditLog,
	sealConfirmationState,
	UNTRUSTED_DATA_NOTICE,
	verifyConfirmationState,
} from "./security.ts";
import { getImportStatus, ImportValidationError, startBulkImport } from "./imports.ts";
import { approveSalesReportRun, getSalesReportStatus, startSalesReportRun } from "./reports.ts";
import { createSkillsExtension } from "./skills.ts";
import { registerTaskHandlers } from "./tasks.ts";
import type { TenantContext } from "./tenant.ts";
import { enforceWriteRateLimit, getUserStateStub, RateLimitError } from "./user-state.ts";

const READ_ONLY = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
} as const;

const Rows = z.array(z.record(z.string(), z.unknown()));
const TABLES = ["customers", "categories", "products", "orders", "order_items"];

export const ORDER_SQL = {
	lock: "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)",
	customer: "SELECT name FROM public.customers WHERE org_id = $1 AND customer_id = $2",
	prices: `SELECT product_id, list_price::float8 AS list_price
		FROM public.products WHERE org_id = $1 AND product_id = ANY($2) FOR SHARE`,
	nextId: "SELECT coalesce(max(order_id), 0) + 1 AS order_id FROM public.orders WHERE org_id = $1",
	header: `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
		VALUES ($1, $2, $3, $4)`,
	line: `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
		VALUES ($1, $2, $3, $4, $5)`,
	monthTotal: `SELECT coalesce(sum(oi.quantity * oi.unit_price), 0)::float8 AS month_total
		FROM public.orders AS o
		JOIN public.order_items AS oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		WHERE o.org_id = $1 AND to_char(o.order_date, 'YYYY-MM') = $2`,
	outboxInsert: `INSERT INTO public.event_outbox (org_id, event_id, event_type, payload_json, status)
		VALUES ($1, $2, $3, $4::jsonb, 'pending')`,
};

const DateString = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.")
	.refine((value) => !Number.isNaN(Date.parse(value)), "Use a real date.");

const FilterText = z.string().trim().min(1).max(80);

const ListOrdersInput = z
	.object({
		fromDate: DateString.optional(),
		toDate: DateString.optional(),
		customer: FilterText.optional(),
		product: FilterText.optional(),
		limit: z.number().int().min(1).max(200).default(50),
		cursor: z.string().max(2000).optional(),
	})
	.refine((input) => !input.fromDate || !input.toDate || input.fromDate <= input.toDate, {
		message: "fromDate must be on or before toDate.",
	});

const OrderItemInput = z.object({
	productId: z.number().int().positive().max(1_000_000),
	quantity: z.number().int().min(1).max(1000),
});

const CreateOrderInput = z
	.object({
		customerId: z.number().int().positive().max(1_000_000),
		orderDate: DateString,
		items: z.array(OrderItemInput).min(1).max(20),
	})
	.refine(
		(input) => new Set(input.items.map((item) => item.productId)).size === input.items.length,
		{
			message: "Each product may appear only once in an order.",
			path: ["items"],
		},
	);

const FindProductsInput = z.object({
	query: z.string().trim().min(1, "Enter a search query.").max(200),
	limit: z.number().int().min(1).max(20).default(5),
});

const ProductCitation = z.object({
	table: z.literal("public.products"),
	orgId: z.string(),
	productId: z.number().int(),
	fields: z.array(z.string()),
});

const ProductMatch = z.object({
	productId: z.number().int(),
	name: z.string(),
	description: z.string(),
	category: z.string(),
	listPrice: z.number(),
	citation: ProductCitation,
});

interface DbProductRow {
	org_id: string;
	product_id: number;
	name: string;
	description: string | null;
	category: string;
	list_price: number;
}

const SEARCH_STOPWORDS = new Set([
	"a",
	"an",
	"and",
	"any",
	"anything",
	"are",
	"be",
	"for",
	"from",
	"in",
	"into",
	"is",
	"item",
	"items",
	"keep",
	"keeping",
	"of",
	"on",
	"or",
	"product",
	"products",
	"something",
	"that",
	"the",
	"things",
	"this",
	"to",
	"use",
	"used",
	"with",
]);

function buildProductSearchPatterns(rawQuery: string): string[] {
	const tokens = rawQuery.toLowerCase().match(/[a-z0-9]+/g) ?? [];
	const meaningful = tokens.filter((token) => token.length >= 2 && !SEARCH_STOPWORDS.has(token));
	const selected = meaningful.length > 0 ? meaningful : tokens;
	const unique = Array.from(new Set(selected)).slice(0, 10);
	if (unique.length === 0) {
		return [`%${rawQuery.trim()}%`];
	}
	return unique.map((token) => `%${token}%`);
}

class RecoverableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "RecoverableError";
	}
}

const WRITE = {
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: false,
	openWorldHint: false,
} as const;

const OrderRow = z.object({
	orderId: z.number().int(),
	orderDate: z.string(),
	customer: z.string(),
	product: z.string(),
	quantity: z.number().int(),
	unitPrice: z.number(),
	lineTotal: z.number(),
});

interface DbOrderRow {
	order_id: number;
	order_date: string;
	customer: string;
	product: string;
	product_id: number;
	quantity: number;
	unit_price: number;
	line_total: number;
}

const SavedItem = z.object({
	productId: z.number().int(),
	quantity: z.number().int(),
	unitPrice: z.number(),
	lineTotal: z.number(),
});

function reply<T extends Record<string, unknown>>(data: T) {
	return {
		content: [{ type: "text" as const, text: JSON.stringify(data) }],
		structuredContent: data,
	};
}

function failure(
	_error: unknown,
	message = "The sales database could not be read. Please try again.",
) {
	console.error("Sales query failed.");
	return {
		isError: true as const,
		content: [{ type: "text" as const, text: message }],
	};
}

function saveFailure(error: unknown) {
	if (error instanceof RecoverableError || error instanceof RateLimitError) {
		return {
			isError: true as const,
			content: [{ type: "text" as const, text: error.message }],
		};
	}
	return failure(error, "The order could not be saved. Please try again.");
}

async function createOrderInNeon(
	tenant: TenantContext,
	{
		customerId,
		orderDate,
		items,
	}: {
		customerId: number;
		orderDate: string;
		items: Array<{ productId: number; quantity: number }>;
	},
) {
	const monthlyThreshold = await getMonthlySalesThreshold(tenant);
	const outboxEvents: OutboxEventRecord[] = [];

	const created = await forTenant(tenant, async (query) => {
		await query(ORDER_SQL.lock, [tenant.orgId]);
		const customer = await query<{ name: string }>(ORDER_SQL.customer, [
			tenant.orgId,
			customerId,
		]);
		if (customer.length === 0) {
			throw new RecoverableError("Customer not found.");
		}
		const customerName = customer[0]!.name;

		const priceRows = await query<{ product_id: number; list_price: number }>(ORDER_SQL.prices, [
			tenant.orgId,
			items.map((item) => item.productId),
		]);
		const prices = new Map(priceRows.map((row) => [row.product_id, row.list_price]));
		if (prices.size !== new Set(items.map((item) => item.productId)).size) {
			throw new RecoverableError("One or more products were not found.");
		}

		const next = await query<{ order_id: number }>(ORDER_SQL.nextId, [tenant.orgId]);
		const orderId = next[0]!.order_id;
		await query(ORDER_SQL.header, [tenant.orgId, orderId, customerId, orderDate]);

		const saved = [];
		for (const item of items) {
			const unitPrice = prices.get(item.productId)!;
			await query(ORDER_SQL.line, [
				tenant.orgId,
				orderId,
				item.productId,
				item.quantity,
				unitPrice,
			]);
			saved.push({
				productId: item.productId,
				quantity: item.quantity,
				unitPrice,
				lineTotal: item.quantity * unitPrice,
			});
		}

		const total = saved.reduce((sum, item) => sum + item.lineTotal, 0);
		const nowIso = new Date().toISOString();

		const orderEvent: OutboxEventRecord = {
			eventId: `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
			eventType: "order.created",
			payload: {
				orderId,
				orderDate,
				total,
				customerName,
				itemCount: saved.length,
			},
			createdAt: nowIso,
		};
		await query(ORDER_SQL.outboxInsert, [
			tenant.orgId,
			orderEvent.eventId,
			orderEvent.eventType,
			JSON.stringify(orderEvent.payload),
		]);
		outboxEvents.push(orderEvent);

		const month = orderDate.slice(0, 7);
		const monthRows = await query<{ month_total: number }>(ORDER_SQL.monthTotal, [
			tenant.orgId,
			month,
		]);
		const monthTotal = monthRows[0]?.month_total ?? total;
		if (monthTotal >= monthlyThreshold) {
			const thresholdEvent: OutboxEventRecord = {
				eventId: `evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
				eventType: "sales.threshold_reached",
				payload: {
					month,
					total: monthTotal,
					threshold: monthlyThreshold,
				},
				createdAt: nowIso,
			};
			await query(ORDER_SQL.outboxInsert, [
				tenant.orgId,
				thresholdEvent.eventId,
				thresholdEvent.eventType,
				JSON.stringify(thresholdEvent.payload),
			]);
			outboxEvents.push(thresholdEvent);
		}

		return {
			company: tenant.orgName,
			orderId,
			orderDate,
			customerId,
			items: saved,
			total,
		};
	});

	// Enqueue only after the Neon transaction commits so rolled-back orders never emit events.
	await enqueueOutboxEvents(tenant, outboxEvents);
	return created;
}

const KPI_CARD_URI = "ui://stockroom/kpi-card.html";
const ORDERS_TABLE_URI = "ui://stockroom/orders-table.html";
const SALES_CHART_URI = "ui://stockroom/sales-chart.html";
const ORDER_FORM_URI = "ui://stockroom/order-form.html";
const TASK_STATUS_URI = "ui://stockroom/task-status.html";

const KPI_PERIOD_LABELS: Record<KpiPeriod, string> = {
	this_month: "This Month",
	last_month: "Last Month",
	this_quarter: "This Quarter",
	last_quarter: "Last Quarter",
	ytd: "Year to Date",
};

export function createServer({ tenant }: { tenant: TenantContext }): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-19", version: "1.0.0" });
	createSkillsExtension(tenant).attach(server);
	registerTaskHandlers(server, tenant);
	registerEventHandlers(server, tenant);

	registerAppResource(
		server,
		"KPI Card Widget",
		KPI_CARD_URI,
		{
			description:
				"Executive KPI and forecast card showing revenue, growth vs prior period, run-rate forecast, monthly target progress, and live draft/import/report status.",
		},
		async () => ({
			contents: [{ uri: KPI_CARD_URI, mimeType: RESOURCE_MIME_TYPE, text: kpiCardHtml }],
		}),
	);

	registerAppResource(
		server,
		"Task Status Widget",
		TASK_STATUS_URI,
		{ description: "Interactive progress and result view for long-running report tasks." },
		async () => ({
			contents: [{ uri: TASK_STATUS_URI, mimeType: RESOURCE_MIME_TYPE, text: taskStatusHtml }],
		}),
	);

	registerAppResource(
		server,
		"Orders Table Widget",
		ORDERS_TABLE_URI,
		{ description: "Interactive table of company order lines with filters and pagination." },
		async () => ({
			contents: [{ uri: ORDERS_TABLE_URI, mimeType: RESOURCE_MIME_TYPE, text: ordersTableHtml }],
		}),
	);

	registerAppResource(
		server,
		"Sales Chart Widget",
		SALES_CHART_URI,
		{
			description: "Interactive bar chart of company sales grouped by month, product, or customer.",
		},
		async () => ({
			contents: [{ uri: SALES_CHART_URI, mimeType: RESOURCE_MIME_TYPE, text: salesChartHtml }],
		}),
	);

	registerAppResource(
		server,
		"Order Entry Form Widget",
		ORDER_FORM_URI,
		{ description: "Interactive order entry form that submits orders via create_order." },
		async () => ({
			contents: [{ uri: ORDER_FORM_URI, mimeType: RESOURCE_MIME_TYPE, text: orderFormHtml }],
		}),
	);

	server.registerTool(
		"describe_schema",
		{
			title: "Describe Sales Schema",
			description:
				"Show the tables, columns, primary keys and foreign keys of the sales database. Use it to explain the design or before interpreting results. Returns no sales rows.",
			inputSchema: z.object({}),
			outputSchema: z.object({ columns: Rows, keys: Rows }),
			annotations: READ_ONLY,
		},
		async () => {
			try {
				return reply(
					await forTenant(
						tenant,
						async (query) => ({
							columns: await query(
								`SELECT table_name, column_name, data_type FROM information_schema.columns
								WHERE table_schema = 'public' AND table_name = ANY($1)
								ORDER BY table_name, ordinal_position`,
								[TABLES],
							),
							keys: await query(
								`SELECT conrelid::regclass::text AS table_name, pg_get_constraintdef(oid) AS definition
								FROM pg_constraint
								WHERE connamespace = 'public'::regnamespace AND contype IN ('p', 'f')
									AND conrelid::regclass::text = ANY($1)
								ORDER BY 1, contype DESC, 2`,
								[TABLES],
							),
						}),
						{ readOnly: true },
					),
				);
			} catch (error) {
				return failure(error);
			}
		},
	);

	server.registerTool(
		"answer_business_question",
		{
			title: "Answer Sales Question",
			description: `Answer a question about your company's sales by choosing one named question:\n${QUESTION_NAMES.map(
				(name) => `- ${name}: ${QUESTIONS[name].description}`,
			).join("\n")}\nAmounts are in PKR. If none fits, say so; you cannot send your own SQL.`,
			inputSchema: z.object({ question: z.enum(QUESTION_NAMES) }),
			outputSchema: z.object({ company: z.string(), question: z.string(), rows: Rows }),
			annotations: READ_ONLY,
		},
		async ({ question }) => {
			try {
				const rows = await forTenant(
					tenant,
					(query) => query(QUESTIONS[question].sql, [tenant.orgId]),
					{ readOnly: true },
				);
				return reply({ company: tenant.orgName, question, rows });
			} catch (error) {
				return failure(error);
			}
		},
	);

	registerAppTool(
		server,
		"list_orders",
		{
			title: "List Orders",
			description:
				"Show an interactive orders table (or page through your company's order lines, newest first). Use this when the user asks to see, list, filter, or browse recent orders. fromDate and toDate are inclusive YYYY-MM-DD dates; customer and product are case-insensitive text filters. Returns at most 200 rows and an opaque nextCursor when more remain. Pass that cursor back unchanged with the same filters. Do not pass a company or user ID.",
			inputSchema: ListOrdersInput,
			outputSchema: z.object({
				company: z.string(),
				filters: z.object({
					fromDate: z.string().nullable(),
					toDate: z.string().nullable(),
					customer: z.string().nullable(),
					product: z.string().nullable(),
				}),
				rows: z.array(OrderRow),
				hasMore: z.boolean(),
				nextCursor: z.string().nullable(),
			}),
			annotations: READ_ONLY,
			_meta: { ui: { resourceUri: ORDERS_TABLE_URI } },
		},
		async ({ fromDate, toDate, customer, product, limit, cursor }) => {
			const filters: CursorFilters = {
				fromDate: fromDate ?? null,
				toDate: toDate ?? null,
				customer: customer ?? null,
				product: product ?? null,
			};
			let after: Awaited<ReturnType<typeof decodeCursor>> | null = null;
			try {
				if (cursor) after = await decodeCursor(cursor, tenant.orgId, filters);
			} catch (error) {
				return failure(
					error,
					"That cursor is not valid for this company and these filters. Start again from the first page.",
				);
			}

			try {
				const rows = await forTenant(
					tenant,
					(query) =>
						query<DbOrderRow>(LIST_ORDERS_SQL, [
							tenant.orgId,
							filters.fromDate,
							filters.toDate,
							filters.customer,
							filters.product,
							after?.orderDate ?? null,
							after?.orderId ?? null,
							after?.productId ?? null,
							limit + 1,
						]),
					{ readOnly: true },
				);
				const hasMore = rows.length > limit;
				const page = rows.slice(0, limit);
				const last = page.at(-1);
				const nextCursor =
					hasMore && last
						? await encodeCursor(tenant.orgId, filters, {
								orderDate: last.order_date,
								orderId: last.order_id,
								productId: last.product_id,
							})
						: null;
				return reply({
					company: tenant.orgName,
					filters,
					rows: page.map((row) => ({
						orderId: row.order_id,
						orderDate: row.order_date,
						customer: row.customer,
						product: row.product,
						quantity: row.quantity,
						unitPrice: row.unit_price,
						lineTotal: row.line_total,
					})),
					hasMore,
					nextCursor,
				});
			} catch (error) {
				return failure(error);
			}
		},
	);

	server.registerTool(
		"find_products",
		{
			title: "Find Products",
			description:
				"Search your company's product catalog using a natural-language query via PostgreSQL text search, returning product names, descriptions, and exact row-level citations. Do not pass a company or user ID.",
			inputSchema: FindProductsInput,
			outputSchema: z.object({
				company: z.string(),
				query: z.string(),
				searchMode: z.literal("postgres_text_search"),
				message: z.string().nullable(),
				products: z.array(ProductMatch),
			}),
			annotations: READ_ONLY,
		},
		async ({ query: rawQuery, limit }) => {
			const trimmedQuery = rawQuery.trim();
			const patterns = buildProductSearchPatterns(trimmedQuery);
			const phrasePattern = `%${trimmedQuery}%`;

			try {
				const rows = await forTenant(
					tenant,
					async (query) => {
						const descCols = await query<{ column_name: string }>(
							`SELECT column_name
							FROM information_schema.columns
							WHERE table_schema = 'public' AND table_name = 'products' AND column_name = 'description'`,
						);
						const hasDescription = descCols.length > 0;

						if (hasDescription) {
							return query<DbProductRow>(
								`SELECT p.org_id, p.product_id, p.name, p.description,
									c.name AS category, p.list_price::float8 AS list_price
								FROM public.products AS p
								JOIN public.categories AS c
									ON c.org_id = p.org_id AND c.category_id = p.category_id
								WHERE p.org_id = $1
									AND (
										p.name ILIKE ANY($2::text[])
										OR c.name ILIKE ANY($2::text[])
										OR COALESCE(p.description, '') ILIKE ANY($2::text[])
										OR to_tsvector('english', p.name || ' ' || c.name || ' ' || COALESCE(p.description, ''))
											@@ plainto_tsquery('english', $3)
									)
								ORDER BY
									(p.name ILIKE $4) DESC,
									ts_rank(
										to_tsvector('english', p.name || ' ' || c.name || ' ' || COALESCE(p.description, '')),
										plainto_tsquery('english', $3)
									) DESC,
									p.name ASC
								LIMIT $5`,
								[tenant.orgId, patterns, trimmedQuery, phrasePattern, limit],
							);
						}

						return query<DbProductRow>(
							`SELECT p.org_id, p.product_id, p.name, NULL::text AS description,
								c.name AS category, p.list_price::float8 AS list_price
							FROM public.products AS p
							JOIN public.categories AS c
								ON c.org_id = p.org_id AND c.category_id = p.category_id
							WHERE p.org_id = $1
								AND (
									p.name ILIKE ANY($2::text[])
									OR c.name ILIKE ANY($2::text[])
									OR to_tsvector('english', p.name || ' ' || c.name)
										@@ plainto_tsquery('english', $3)
								)
							ORDER BY
								(p.name ILIKE $4) DESC,
								ts_rank(
									to_tsvector('english', p.name || ' ' || c.name),
									plainto_tsquery('english', $3)
								) DESC,
								p.name ASC
							LIMIT $5`,
							[tenant.orgId, patterns, trimmedQuery, phrasePattern, limit],
						);
					},
					{ readOnly: true },
				);

				if (rows.length === 0) {
					return reply({
						company: tenant.orgName,
						query: trimmedQuery,
						searchMode: "postgres_text_search" as const,
						message: "No matching products found in your company's catalog.",
						products: [],
					});
				}

				return reply({
					company: tenant.orgName,
					query: trimmedQuery,
					searchMode: "postgres_text_search" as const,
					message: null,
					products: rows.map((row) => ({
						productId: row.product_id,
						name: row.name,
						description: row.description ?? `${row.category} (PKR ${row.list_price})`,
						category: row.category,
						listPrice: row.list_price,
						citation: {
							table: "public.products" as const,
							orgId: row.org_id,
							productId: row.product_id,
							fields: row.description
								? ["name", "description", "list_price"]
								: ["name", "category", "list_price"],
						},
					})),
				});
			} catch (error) {
				return failure(error);
			}
		},
	);

	registerAppTool(
		server,
		"get_sales_kpis",
		{
			title: "Get Sales KPIs",
			description:
				"Show the executive KPI & Forecast card widget for a period (this_month, last_month, this_quarter, last_quarter, or ytd). Use this when the user asks how the business did, asks for a sales forecast or executive snapshot, or wants to see KPIs alongside live draft order, import, and report status. Do not pass a company or user ID.",
			inputSchema: z.object({
				period: z.enum(KPI_PERIODS).default("last_quarter"),
			}),
			outputSchema: z.object({
				company: z.string(),
				currency: z.string(),
				period: z.enum(KPI_PERIODS),
				periodLabel: z.string(),
				fromDate: z.string(),
				toDate: z.string(),
				revenue: z.number(),
				previousRevenue: z.number(),
				growthPct: z.number().nullable(),
				forecastRevenue: z.number(),
				orderCount: z.number().int(),
				averageOrderValue: z.number(),
				monthlyThreshold: z.number().nullable(),
				thresholdPct: z.number().nullable(),
				topProduct: z.object({ name: z.string(), revenue: z.number() }).nullable(),
				topCustomer: z.object({ name: z.string(), revenue: z.number() }).nullable(),
				operations: z.object({
					draftItemsCount: z.number().int(),
					draftCustomerId: z.number().int().nullable(),
					latestImport: z
						.object({
							importId: z.string(),
							status: z.string(),
							rowsDone: z.number().int(),
							totalRows: z.number().int(),
						})
						.nullable(),
					latestReport: z
						.object({
							runId: z.string(),
							year: z.number().int(),
							status: z.string(),
						})
						.nullable(),
				}),
			}),
			annotations: READ_ONLY,
			_meta: { ui: { resourceUri: KPI_CARD_URI } },
		},
		async ({ period }: { period: KpiPeriod }) => {
			try {
				const [settings, monthlyThreshold, draft, dbSummary] = await Promise.all([
					getSettings(tenant),
					getMonthlySalesThreshold(tenant),
					getUserStateStub(tenant)
						.viewDraft()
						.catch(() => null),
					forTenant(
						tenant,
						async (query) => {
							const boundsRows = await query<{
								from_date: string;
								to_date: string;
								prev_from_date: string;
								prev_to_date: string;
							}>(KPI_SQL.bounds, [tenant.orgId, period]);
							const bounds = boundsRows[0]!;

							const [currRows, prevRows, topProductRows, topCustomerRows, importRows, reportRows] =
								await Promise.all([
									query<{ revenue: number; order_count: number }>(KPI_SQL.metrics, [
										tenant.orgId,
										bounds.from_date,
										bounds.to_date,
									]),
									query<{ revenue: number; order_count: number }>(KPI_SQL.metrics, [
										tenant.orgId,
										bounds.prev_from_date,
										bounds.prev_to_date,
									]),
									query<{ name: string; revenue: number }>(KPI_SQL.topProduct, [
										tenant.orgId,
										bounds.from_date,
										bounds.to_date,
									]),
									query<{ name: string; revenue: number }>(KPI_SQL.topCustomer, [
										tenant.orgId,
										bounds.from_date,
										bounds.to_date,
									]),
									query<{
										import_id: string;
										status: string;
										rows_done: number;
										total_rows: number;
									}>(KPI_SQL.latestImport, [tenant.orgId]),
									query<{ run_id: string; year: number; status: string }>(
										KPI_SQL.latestReport,
										[tenant.orgId],
									),
								]);

							return {
								bounds,
								curr: currRows[0] ?? { revenue: 0, order_count: 0 },
								prev: prevRows[0] ?? { revenue: 0, order_count: 0 },
								topProduct: topProductRows[0] ?? null,
								topCustomer: topCustomerRows[0] ?? null,
								latestImport: importRows[0] ?? null,
								latestReport: reportRows[0] ?? null,
							};
						},
						{ readOnly: true },
					),
				]);

				const revenue = dbSummary.curr.revenue;
				const previousRevenue = dbSummary.prev.revenue;
				const growthPct =
					previousRevenue > 0
						? Number((((revenue - previousRevenue) / previousRevenue) * 100).toFixed(1))
						: null;
				const forecastRevenue =
					growthPct !== null
						? Math.max(0, Math.round(revenue * (1 + Math.max(-0.5, Math.min(1, growthPct / 100)))))
						: Math.round(revenue);
				const orderCount = dbSummary.curr.order_count;
				const averageOrderValue = orderCount > 0 ? Math.round(revenue / orderCount) : 0;
				const thresholdPct =
					monthlyThreshold && monthlyThreshold > 0
						? Math.round((revenue / monthlyThreshold) * 100)
						: null;

				return reply({
					company: tenant.orgName,
					currency: settings.currency,
					period,
					periodLabel: KPI_PERIOD_LABELS[period],
					fromDate: dbSummary.bounds.from_date,
					toDate: dbSummary.bounds.to_date,
					revenue,
					previousRevenue,
					growthPct,
					forecastRevenue,
					orderCount,
					averageOrderValue,
					monthlyThreshold,
					thresholdPct,
					topProduct: dbSummary.topProduct,
					topCustomer: dbSummary.topCustomer,
					operations: {
						draftItemsCount: draft?.items.length ?? 0,
						draftCustomerId: draft?.customerId ?? null,
						latestImport: dbSummary.latestImport
							? {
									importId: dbSummary.latestImport.import_id,
									status: dbSummary.latestImport.status,
									rowsDone: dbSummary.latestImport.rows_done,
									totalRows: dbSummary.latestImport.total_rows,
								}
							: null,
						latestReport: dbSummary.latestReport
							? {
									runId: dbSummary.latestReport.run_id,
									year: dbSummary.latestReport.year,
									status: dbSummary.latestReport.status,
								}
							: null,
					},
				});
			} catch (error) {
				return failure(error);
			}
		},
	);

	registerAppTool(
		server,
		"get_sales_summary",
		{
			title: "Get Sales Summary",
			description:
				"Show an interactive sales chart and summary grouped by month, product, or customer. Use this when the user asks for a sales chart, graph, breakdown, or top products/customers/months. Amounts are in PKR. Do not pass a company or user ID.",
			inputSchema: z.object({ groupBy: z.enum(SUMMARY_GROUPS) }),
			outputSchema: z.object({
				company: z.string(),
				groupBy: z.enum(SUMMARY_GROUPS),
				rows: Rows,
			}),
			annotations: READ_ONLY,
			_meta: { ui: { resourceUri: SALES_CHART_URI } },
		},
		async ({ groupBy }: { groupBy: SummaryGroup }) => {
			try {
				const rows = await forTenant(
					tenant,
					(query) => query(SUMMARY_SQL[groupBy], [tenant.orgId]),
					{ readOnly: true },
				);
				return reply({ company: tenant.orgName, groupBy, rows });
			} catch (error) {
				return failure(error);
			}
		},
	);

	registerAppTool(
		server,
		"open_order_form",
		{
			title: "Open Order Form",
			description:
				"Open an interactive order-entry form widget so the user can enter a customer ID, order date, product ID, and quantity and submit a new order. Use this when the user asks to open an order form or create an order interactively without giving all line items yet. Do not pass a company or user ID.",
			inputSchema: z.object({
				customerId: z.number().int().positive().max(1_000_000).optional(),
				orderDate: DateString.optional(),
			}),
			outputSchema: z.object({
				mode: z.literal("form"),
				company: z.string(),
				customerId: z.number().int().optional(),
				orderDate: z.string().optional(),
			}),
			annotations: READ_ONLY,
			_meta: { ui: { resourceUri: ORDER_FORM_URI } },
		},
		async ({ customerId, orderDate }) =>
			reply({
				mode: "form" as const,
				company: tenant.orgName,
				...(customerId !== undefined ? { customerId } : {}),
				...(orderDate !== undefined ? { orderDate } : {}),
			}),
	);

	registerAppTool(
		server,
		"create_order",
		{
			title: "Create Order",
			description:
				"Record a new order for your company and show the saved order confirmation widget. Pass a customer ID, an order date and 1 to 20 product lines with quantities; never pass a company ID or a price. Prices are copied from the current product list_price inside one transaction. The same not-found error is returned whether a row is missing or belongs to another company.",
			inputSchema: CreateOrderInput,
			outputSchema: z.object({
				company: z.string(),
				orderId: z.number().int(),
				orderDate: z.string(),
				customerId: z.number().int(),
				items: z.array(SavedItem),
				total: z.number(),
			}),
			annotations: WRITE,
			_meta: { ui: { resourceUri: ORDER_FORM_URI } },
		},
		async ({ customerId, orderDate, items }) => {
			try {
				await enforceWriteRateLimit(tenant);
				return reply(await createOrderInNeon(tenant, { customerId, orderDate, items }));
			} catch (error) {
				return saveFailure(error);
			}
		},
	);

	const DraftStateSchema = z.object({
		company: z.string(),
		draft: z
			.object({
				customerId: z.number().int().nullable(),
				orderDate: z.string().nullable(),
				items: z.array(OrderItemInput),
				updatedAt: z.string(),
			})
			.nullable(),
	});

	server.registerTool(
		"add_to_draft",
		{
			title: "Add to Draft Order",
			description:
				"Add or increment a product line in your personal draft order stored in your UserState Durable Object. Optionally set customerId or orderDate (YYYY-MM-DD). Stale drafts expire after 24 hours. Rate-limited to 20 write calls per minute. Do not pass a company or user ID.",
			inputSchema: z.object({
				customerId: z.number().int().positive().max(1_000_000).optional(),
				orderDate: DateString.optional(),
				productId: z.number().int().positive().max(1_000_000),
				quantity: z.number().int().min(1).max(1000),
			}),
			outputSchema: DraftStateSchema,
			annotations: WRITE,
		},
		async ({ customerId, orderDate, productId, quantity }) => {
			try {
				await enforceWriteRateLimit(tenant);
				const draft = await getUserStateStub(tenant).addToDraft({
					...(customerId !== undefined ? { customerId } : {}),
					...(orderDate !== undefined ? { orderDate } : {}),
					productId,
					quantity,
				});
				return reply({ company: tenant.orgName, draft });
			} catch (error) {
				if (error instanceof RateLimitError) return saveFailure(error);
				return {
					isError: true as const,
					content: [
						{
							type: "text" as const,
							text: error instanceof Error ? error.message : "Could not update draft order.",
						},
					],
				};
			}
		},
	);

	server.registerTool(
		"view_draft",
		{
			title: "View Draft Order",
			description:
				"Inspect your current personal draft order stored in your UserState Durable Object. Do not pass a company or user ID.",
			inputSchema: z.object({}),
			outputSchema: DraftStateSchema,
			annotations: READ_ONLY,
		},
		async () => {
			try {
				const draft = await getUserStateStub(tenant).viewDraft();
				return reply({ company: tenant.orgName, draft });
			} catch (error) {
				return failure(error, "Could not read your draft order.");
			}
		},
	);

	server.registerTool(
		"clear_draft",
		{
			title: "Clear Draft Order",
			description:
				"Discard your current personal draft order in your UserState Durable Object. Rate-limited to 20 write calls per minute. Do not pass a company or user ID.",
			inputSchema: z.object({}),
			outputSchema: z.object({ company: z.string(), cleared: z.literal(true) }),
			annotations: WRITE,
		},
		async () => {
			try {
				await enforceWriteRateLimit(tenant);
				await getUserStateStub(tenant).clearDraft();
				return reply({ company: tenant.orgName, cleared: true as const });
			} catch (error) {
				return saveFailure(error);
			}
		},
	);

	registerAppTool(
		server,
		"submit_draft",
		{
			title: "Submit Draft Order",
			description:
				"Validate your personal draft order, save it to Neon as a real order, and clear the draft only after the order is saved. Optionally provide customerId or orderDate if not yet set on the draft. Rate-limited to 20 write calls per minute. Do not pass a company or user ID.",
			inputSchema: z.object({
				customerId: z.number().int().positive().max(1_000_000).optional(),
				orderDate: DateString.optional(),
			}),
			outputSchema: z.object({
				company: z.string(),
				orderId: z.number().int(),
				orderDate: z.string(),
				customerId: z.number().int(),
				items: z.array(SavedItem),
				total: z.number(),
			}),
			annotations: WRITE,
			_meta: { ui: { resourceUri: ORDER_FORM_URI } },
		},
		async ({ customerId, orderDate }) => {
			try {
				await enforceWriteRateLimit(tenant);
				const stub = getUserStateStub(tenant);
				const draft = await stub.viewDraft();
				if (!draft || draft.items.length === 0) {
					throw new RecoverableError(
						"Your draft order is empty. Add items with add_to_draft first.",
					);
				}
				const resolvedCustomerId = customerId ?? draft.customerId;
				const resolvedOrderDate = orderDate ?? draft.orderDate;
				if (!resolvedCustomerId) {
					throw new RecoverableError(
						"Missing customerId on draft. Pass customerId to add_to_draft or submit_draft.",
					);
				}
				if (!resolvedOrderDate) {
					throw new RecoverableError(
						"Missing orderDate on draft (YYYY-MM-DD). Pass orderDate to add_to_draft or submit_draft.",
					);
				}
				const saved = await createOrderInNeon(tenant, {
					customerId: resolvedCustomerId,
					orderDate: resolvedOrderDate,
					items: draft.items,
				});
				await stub.clearDraft();
				return reply(saved);
			} catch (error) {
				return saveFailure(error);
			}
		},
	);

	server.registerTool(
		"compare_designs",
		{
			title: "Compare Flat and Normalized Designs",
			description:
				"Run the same question against the old flat spreadsheet and the normalized tables to show what the flat design gets wrong. Use customer_cities to explain why one customer had two cities.",
			inputSchema: z.object({ comparison: z.enum(COMPARISON_NAMES) }),
			outputSchema: z.object({ explanation: z.string(), flat: Rows, normalized: Rows }),
			annotations: READ_ONLY,
		},
		async ({ comparison }) => {
			const { explanation, flat, normalized } = COMPARISONS[comparison];
			try {
				return reply(
					await forTenant(
						tenant,
						async (query) => ({
							explanation,
							flat: await query(flat, [tenant.orgId]),
							normalized: await query(normalized, [tenant.orgId]),
						}),
						{ readOnly: true },
					),
				);
			} catch (error) {
				return failure(error);
			}
		},
	);

	server.registerTool(
		"bulk_import_orders",
		{
			title: "Bulk Import Orders",
			description:
				"Queue a CSV bulk order import for your company and return an importId right away. Header must be customerId,orderDate,productId,quantity (YYYY-MM-DD dates, max 1000 rows / 100,000 chars). Rows are processed in the background with retries and per-row error reporting; check progress with get_import_status. Do not pass a company or user ID.",
			inputSchema: z.object({
				csv: z.string().trim().min(1, "Provide CSV data to import.").max(100_000),
			}),
			outputSchema: z.object({
				company: z.string(),
				importId: z.string(),
				status: z.literal("queued"),
				totalRows: z.number().int(),
				batchCount: z.number().int(),
			}),
			annotations: WRITE,
		},
		async ({ csv }) => {
			try {
				await enforceWriteRateLimit(tenant);
				return reply(await startBulkImport(tenant, csv));
			} catch (error) {
				if (error instanceof ImportValidationError || error instanceof RateLimitError) {
					return {
						isError: true as const,
						content: [{ type: "text" as const, text: error.message }],
					};
				}
				return saveFailure(error);
			}
		},
	);

	server.registerTool(
		"get_import_status",
		{
			title: "Get Import Status",
			description:
				"Check the status of one of your company's bulk CSV imports by importId: returns rowsDone, rowsFailed, finished, refusalReason, and up to 20 per-row failure reasons. Do not pass a company or user ID.",
			inputSchema: z.object({
				importId: z.string().trim().min(1).max(64),
			}),
			outputSchema: z.object({
				company: z.string(),
				importId: z.string(),
				status: z.enum(["queued", "processing", "completed", "refused"]),
				totalRows: z.number().int(),
				rowsDone: z.number().int(),
				rowsFailed: z.number().int(),
				finished: z.boolean(),
				refusalReason: z.string().nullable(),
				errors: z.array(
					z.object({
						rowNumber: z.number().int(),
						reason: z.string(),
					}),
				),
				hasMoreErrors: z.boolean(),
			}),
			annotations: READ_ONLY,
		},
		async ({ importId }) => {
			try {
				const status = await getImportStatus(tenant, importId);
				if (!status) {
					return {
						isError: true as const,
						content: [{ type: "text" as const, text: "Import not found." }],
					};
				}
				return reply({ ...status });
			} catch (error) {
				return failure(error, "Could not read import status.");
			}
		},
	);

	registerAppTool(
		server,
		"generate_sales_report",
		{
			title: "Generate Sales Report (Task)",
			description:
				"Start a long-running sales report task backed by Cloudflare Workflows and return a task handle and TaskStatus widget right away. If months > 12, the task enters input_required for user confirmation. Track progress with tasks/get or get_report_status. Do not pass a company or user ID.",
			inputSchema: z.object({
				year: z.number().int().min(2000).max(2100).default(2026),
				months: z.number().int().min(1).max(36).default(12),
			}),
			outputSchema: z.object({
				company: z.string(),
				taskId: z.string(),
				runId: z.string(),
				year: z.number().int(),
				months: z.number().int(),
				status: z.literal("running"),
				taskStatus: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
				progressPct: z.number().int(),
			}),
			annotations: WRITE,
			_meta: { ui: { resourceUri: TASK_STATUS_URI } },
		},
		async ({ year, months }) => {
			try {
				await enforceWriteRateLimit(tenant);
				const started = await startSalesReportRun(tenant, year, months);
				return reply({ ...started, taskId: started.runId });
			} catch (error) {
				return saveFailure(error);
			}
		},
	);

	server.registerTool(
		"start_sales_report",
		{
			title: "Start Year-End Sales Report",
			description:
				"Start a durable Cloudflare Workflow that builds a year-end sales report for your company from Neon and waits for admin approval before publishing. Returns runId right away; check progress with get_report_status. Do not pass a company or user ID.",
			inputSchema: z.object({
				year: z.number().int().min(2000).max(2100).default(2026),
			}),
			outputSchema: z.object({
				company: z.string(),
				runId: z.string(),
				year: z.number().int(),
				status: z.literal("running"),
			}),
			annotations: WRITE,
		},
		async ({ year }) => {
			try {
				await enforceWriteRateLimit(tenant);
				return reply(await startSalesReportRun(tenant, year));
			} catch (error) {
				return saveFailure(error);
			}
		},
	);

	registerAppTool(
		server,
		"get_report_status",
		{
			title: "Get Sales Report Status",
			description:
				"Check the status, progressPct, and current step of a sales report Workflow run by runId, and retrieve the summary once computed or published. Returns only runs belonging to your company. Do not pass a company or user ID.",
			inputSchema: z.object({
				runId: z.string().trim().min(1).max(64),
			}),
			outputSchema: z.object({
				company: z.string(),
				runId: z.string(),
				year: z.number().int(),
				months: z.number().int(),
				status: z.enum(["running", "awaiting_approval", "published", "refused", "failed"]),
				taskStatus: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
				currentStep: z.string(),
				progressPct: z.number().int(),
				approvedBy: z.string().nullable(),
				refusalReason: z.string().nullable(),
				error: z.string().nullable(),
				summary: z
					.object({
						year: z.number().int(),
						orderLinesCount: z.number().int(),
						totalRevenue: z.number(),
						byMonth: z.array(z.object({ month: z.string(), revenue: z.number() })),
						topProducts: z.array(z.object({ product: z.string(), revenue: z.number() })),
						topCustomers: z.array(z.object({ customer: z.string(), revenue: z.number() })),
					})
					.nullable(),
			}),
			annotations: READ_ONLY,
			_meta: { ui: { resourceUri: TASK_STATUS_URI } },
		},
		async ({ runId }) => {
			try {
				const report = await getSalesReportStatus(tenant, runId);
				if (!report) {
					return {
						isError: true as const,
						content: [{ type: "text" as const, text: "Report run not found." }],
					};
				}
				return reply({ ...report });
			} catch (error) {
				return failure(error, "Could not read report status.");
			}
		},
	);

	server.registerTool(
		"approve_report",
		{
			title: "Approve Sales Report",
			description:
				"Admin only. Send the approval event to publish a company sales report Workflow run that is awaiting approval. Members get a 403-style refusal, and the publish step re-checks admin authority before publishing. Do not pass a company or user ID.",
			inputSchema: z.object({
				runId: z.string().trim().min(1).max(64),
			}),
			outputSchema: z.object({
				company: z.string(),
				runId: z.string(),
				approvedBy: z.string(),
				status: z.literal("approval_sent"),
			}),
			annotations: WRITE,
		},
		async ({ runId }) => {
			try {
				await enforceWriteRateLimit(tenant);
				return reply(await approveSalesReportRun(tenant, runId));
			} catch (error) {
				if (error instanceof CompanyError || error instanceof RateLimitError) {
					return {
						isError: true as const,
						content: [{ type: "text" as const, text: error.message }],
					};
				}
				return saveFailure(error);
			}
		},
	);

	server.registerTool(
		"subscribe_events",
		{
			title: "Subscribe to Business Events",
			description:
				"Subscribe to order.created and/or sales.threshold_reached events for your company using poll, push, or HTTPS webhook delivery. Webhook URLs must be HTTPS and cannot target local or private networks. Do not pass a company or user ID.",
			inputSchema: z.object({
				eventTypes: z.array(z.enum(EVENT_TYPES)).min(1),
				mode: z.enum(["poll", "push", "webhook"]).default("poll"),
				webhookUrl: z.string().url().optional(),
				webhookSecret: z.string().min(8).max(128).optional(),
			}),
			outputSchema: z.object({
				company: z.string(),
				subscription: z.object({
					subscriptionId: z.string(),
					eventTypes: z.array(z.enum(EVENT_TYPES)),
					mode: z.enum(["poll", "push", "webhook"]),
					webhookUrl: z.string().optional(),
					webhookSecret: z.string().optional(),
					createdAt: z.string(),
				}),
			}),
			annotations: WRITE,
		},
		async ({ eventTypes, mode, webhookUrl, webhookSecret }) => {
			try {
				await enforceWriteRateLimit(tenant);
				const subscription = await subscribeUserToEvents(tenant, {
					eventTypes,
					mode,
					...(webhookUrl ? { webhookUrl } : {}),
					...(webhookSecret ? { webhookSecret } : {}),
				});
				return reply({ company: tenant.orgName, subscription });
			} catch (error) {
				return saveFailure(error);
			}
		},
	);

	server.registerTool(
		"list_recent_events",
		{
			title: "List Recent Business Events",
			description:
				"Fallback tool for clients without the MCP Events extension. Returns recent order.created and sales.threshold_reached events for your company from the transactional outbox, along with suggested follow-up actions (such as generate_sales_report or get_sales_summary). Do not pass a company or user ID.",
			inputSchema: z.object({
				eventType: z.enum(EVENT_TYPES).optional(),
				limit: z.number().int().min(1).max(50).default(20),
			}),
			outputSchema: z.object({
				company: z.string(),
				events: z.array(
					z.object({
						eventId: z.string(),
						eventType: z.enum(EVENT_TYPES),
						status: z.string(),
						payload: z.record(z.string(), z.unknown()),
						createdAt: z.string(),
						suggestedAction: z.string(),
					}),
				),
				notice: z.string().optional(),
			}),
			annotations: READ_ONLY,
		},
		async ({ eventType, limit }) => {
			try {
				const events = await listRecentEvents(tenant, {
					...(eventType ? { eventType } : {}),
					limit,
				});
				return reply({ company: tenant.orgName, notice: UNTRUSTED_DATA_NOTICE, events });
			} catch (error) {
				return failure(error, "Could not list recent events.");
			}
		},
	);

	server.registerTool(
		"set_sales_threshold",
		{
			title: "Set Monthly Sales Threshold",
			description:
				"Admin only. Set the monthly sales threshold (in PKR) that triggers a sales.threshold_reached event when crossed. Do not pass a company or user ID.",
			inputSchema: z.object({
				threshold: z.number().positive().max(1_000_000_000),
			}),
			outputSchema: z.object({
				company: z.string(),
				threshold: z.number(),
			}),
			annotations: WRITE,
		},
		async ({ threshold }) => {
			try {
				requireAdmin(tenant);
				await enforceWriteRateLimit(tenant);
				const saved = await setMonthlySalesThreshold(tenant, threshold);
				return reply({ company: tenant.orgName, threshold: saved });
			} catch (error) {
				if (error instanceof CompanyError || error instanceof RateLimitError) {
					return {
						isError: true as const,
						content: [{ type: "text" as const, text: error.message }],
					};
				}
				return saveFailure(error);
			}
		},
	);

	server.registerTool(
		"cancel_order",
		{
			title: "Cancel Order (Confirmation Required)",
			description:
				"Irreversibly cancel and delete an order for your company. Calling without confirmationToken returns input_required with a sealed confirmationToken and requiredConfirmText; retry with both to execute. Do not pass a company or user ID.",
			inputSchema: z.object({
				orderId: z.number().int().positive().max(1_000_000_000),
				confirmationToken: z.string().min(10).max(2048).optional(),
				confirmText: z.string().min(1).max(64).optional(),
			}),
			outputSchema: z.object({
				company: z.string(),
				status: z.enum(["input_required", "cancelled"]),
				orderId: z.number().int(),
				message: z.string(),
				confirmationToken: z.string().optional(),
				requestState: z.string().optional(),
				requiredConfirmText: z.string().optional(),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ orderId, confirmationToken, confirmText }) => {
			const startedAt = Date.now();
			try {
				await enforceWriteRateLimit(tenant);
				const requiredConfirmText = `CANCEL #${orderId}`;

				if (!confirmationToken || !confirmText) {
					const existing = await forTenant(
						tenant,
						(query) =>
							query<{ order_id: number; customer_name: string; total: number }>(
								`SELECT o.order_id, c.name AS customer_name,
								        coalesce(sum(oi.quantity * oi.unit_price), 0)::float8 AS total
								 FROM public.orders AS o
								 JOIN public.customers AS c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
								 LEFT JOIN public.order_items AS oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
								 WHERE o.org_id = $1 AND o.order_id = $2
								 GROUP BY o.order_id, c.name`,
								[tenant.orgId, orderId],
							),
						{ readOnly: true },
					);
					if (existing.length === 0) {
						return {
							isError: true as const,
							content: [{ type: "text" as const, text: "Order not found." }],
						};
					}
					const sealed = await sealConfirmationState({
						orgId: tenant.orgId,
						userId: tenant.userId,
						tool: "cancel_order",
						args: { orderId },
					});
					const row = existing[0]!;
					await recordAuditLog(tenant, {
						toolName: "cancel_order:challenge",
						outcome: "ok",
						durationMs: Date.now() - startedAt,
					});
					return reply({
						company: tenant.orgName,
						status: "input_required" as const,
						orderId,
						message: `Confirm cancelling Order #${orderId} (${row.customer_name}, PKR ${row.total}) by passing confirmationToken and confirmText="${requiredConfirmText}".`,
						confirmationToken: sealed,
						requestState: sealed,
						requiredConfirmText,
					});
				}

				const check = await verifyConfirmationState(confirmationToken, {
					orgId: tenant.orgId,
					userId: tenant.userId,
					tool: "cancel_order",
					args: { orderId },
				});
				if (!check.ok) {
					await recordAuditLog(tenant, {
						toolName: "cancel_order",
						outcome: "denied",
						durationMs: Date.now() - startedAt,
					});
					return {
						isError: true as const,
						content: [
							{
								type: "text" as const,
								text: check.reason ?? "Invalid confirmation token.",
							},
						],
					};
				}
				if (confirmText.trim() !== requiredConfirmText) {
					await recordAuditLog(tenant, {
						toolName: "cancel_order",
						outcome: "denied",
						durationMs: Date.now() - startedAt,
					});
					return {
						isError: true as const,
						content: [
							{
								type: "text" as const,
								text: `Confirmation text mismatch. Type "${requiredConfirmText}" to confirm.`,
							},
						],
					};
				}

				const deleted = await forTenant(tenant, async (query) => {
					await query(
						`DELETE FROM public.order_items WHERE org_id = $1 AND order_id = $2`,
						[tenant.orgId, orderId],
					);
					return query<{ order_id: number }>(
						`DELETE FROM public.orders WHERE org_id = $1 AND order_id = $2 RETURNING order_id`,
						[tenant.orgId, orderId],
					);
				});
				if (deleted.length === 0) {
					return {
						isError: true as const,
						content: [{ type: "text" as const, text: "Order not found." }],
					};
				}

				await recordAuditLog(tenant, {
					toolName: "cancel_order",
					outcome: "ok",
					durationMs: Date.now() - startedAt,
				});
				return reply({
					company: tenant.orgName,
					status: "cancelled" as const,
					orderId,
					message: `Order #${orderId} has been cancelled and removed.`,
				});
			} catch (error) {
				await recordAuditLog(tenant, {
					toolName: "cancel_order",
					outcome: "error",
					durationMs: Date.now() - startedAt,
				});
				return saveFailure(error);
			}
		},
	);

	server.registerTool(
		"list_audit_logs",
		{
			title: "List Audit Logs",
			description:
				"Admin only. List recent tool-call audit entries for your company (userId, actorType, toolName, outcome, durationMs, createdAt). Never returns secrets or personal data. Do not pass a company or user ID.",
			inputSchema: z.object({
				limit: z.number().int().min(1).max(50).default(20),
			}),
			outputSchema: z.object({
				company: z.string(),
				entries: z.array(
					z.object({
						auditId: z.string(),
						userId: z.string(),
						actorType: z.string(),
						toolName: z.string(),
						outcome: z.string(),
						durationMs: z.number().int(),
						createdAt: z.string(),
					}),
				),
			}),
			annotations: READ_ONLY,
		},
		async ({ limit }) => {
			try {
				requireAdmin(tenant);
				const rows = await forTenant(
					tenant,
					(query) =>
						query<{
							audit_id: string;
							user_id: string;
							actor_type: string;
							tool_name: string;
							outcome: string;
							duration_ms: number;
							created_at: string;
						}>(
							`SELECT audit_id, user_id, actor_type, tool_name, outcome, duration_ms,
							        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
							 FROM public.audit_logs
							 WHERE org_id = $1
							 ORDER BY created_at DESC
							 LIMIT $2`,
							[tenant.orgId, limit],
						),
					{ readOnly: true },
				);
				return reply({
					company: tenant.orgName,
					entries: rows.map((r) => ({
						auditId: r.audit_id,
						userId: r.user_id,
						actorType: r.actor_type,
						toolName: r.tool_name,
						outcome: r.outcome,
						durationMs: r.duration_ms,
						createdAt: r.created_at,
					})),
				});
			} catch (error) {
				if (error instanceof CompanyError) {
					return {
						isError: true as const,
						content: [{ type: "text" as const, text: error.message }],
					};
				}
				return failure(error, "Could not list audit logs.");
			}
		},
	);

	registerCompanyTools(server, tenant);

	return server;
}
