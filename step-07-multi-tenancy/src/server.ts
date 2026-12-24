import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db.ts";
import { decodeCursor, encodeCursor, type CursorFilters } from "./pagination.ts";
import {
	COMPARISON_NAMES,
	COMPARISONS,
	LIST_ORDERS_SQL,
	QUESTION_NAMES,
	QUESTIONS,
	SUMMARY_GROUPS,
	SUMMARY_SQL,
	type SummaryGroup,
} from "./questions.ts";
import { registerCompanyTools } from "./company-tools.ts";
import type { TenantContext } from "./tenant.ts";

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
	customer: "SELECT 1 FROM public.customers WHERE org_id = $1 AND customer_id = $2",
	prices: `SELECT product_id, list_price::float8 AS list_price
		FROM public.products WHERE org_id = $1 AND product_id = ANY($2) FOR SHARE`,
	nextId: "SELECT coalesce(max(order_id), 0) + 1 AS order_id FROM public.orders WHERE org_id = $1",
	header: `INSERT INTO public.orders (org_id, order_id, customer_id, order_date)
		VALUES ($1, $2, $3, $4)`,
	line: `INSERT INTO public.order_items (org_id, order_id, product_id, quantity, unit_price)
		VALUES ($1, $2, $3, $4, $5)`,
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
	if (error instanceof RecoverableError) {
		return {
			isError: true as const,
			content: [{ type: "text" as const, text: error.message }],
		};
	}
	return failure(error, "The order could not be saved. Please try again.");
}

export function createServer({ tenant }: { tenant: TenantContext }): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-07", version: "1.0.0" });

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

	server.registerTool(
		"list_orders",
		{
			title: "List Orders",
			description:
				"Page through your company's order lines, newest first. fromDate and toDate are inclusive YYYY-MM-DD dates; customer and product are case-insensitive text filters. Returns at most 200 rows and an opaque nextCursor when more remain. Pass that cursor back unchanged with the same filters. Do not pass a company or user ID.",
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
		"get_sales_summary",
		{
			title: "Get Sales Summary",
			description:
				"Get your company's sales totals grouped by month, product or customer. It reuses the named sales questions and returns at most 24 months or 10 ranked rows, so the answer stays small. Amounts are in PKR. Do not pass a company or user ID.",
			inputSchema: z.object({ groupBy: z.enum(SUMMARY_GROUPS) }),
			outputSchema: z.object({
				company: z.string(),
				groupBy: z.enum(SUMMARY_GROUPS),
				rows: Rows,
			}),
			annotations: READ_ONLY,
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

	server.registerTool(
		"create_order",
		{
			title: "Create Order",
			description:
				"Record a new order for your company. Pass a customer ID, an order date and 1 to 20 product lines with quantities; never pass a company ID or a price. Prices are copied from the current product list_price inside one transaction. The same not-found error is returned whether a row is missing or belongs to another company.",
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
		},
		async ({ customerId, orderDate, items }) => {
			try {
				return await forTenant(tenant, async (query) => {
					await query(ORDER_SQL.lock, [tenant.orgId]);
					const customer = await query(ORDER_SQL.customer, [tenant.orgId, customerId]);
					if (customer.length === 0) {
						throw new RecoverableError("Customer not found.");
					}

					const priceRows = await query<{ product_id: number; list_price: number }>(
						ORDER_SQL.prices,
						[tenant.orgId, items.map((item) => item.productId)],
					);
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

					return reply({
						company: tenant.orgName,
						orderId,
						orderDate,
						customerId,
						items: saved,
						total: saved.reduce((sum, item) => sum + item.lineTotal, 0),
					});
				});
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

	registerCompanyTools(server, tenant);

	return server;
}
