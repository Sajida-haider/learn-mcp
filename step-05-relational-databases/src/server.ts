import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { withReadOnlyDb } from "./db.ts";
import { COMPARISON_NAMES, COMPARISONS, QUESTION_NAMES, QUESTIONS } from "./questions.ts";
import type { TenantContext } from "./tenant.ts";

const READ_ONLY = {
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
} as const;

const Rows = z.array(z.record(z.string(), z.unknown()));

const TABLES = ["customers", "categories", "products", "orders", "order_items"];

function reply<T extends Record<string, unknown>>(data: T) {
	return {
		content: [{ type: "text" as const, text: JSON.stringify(data) }],
		structuredContent: data,
	};
}

function failure(error: unknown) {
	console.error("Sales query failed:", error);
	return {
		isError: true,
		content: [
			{ type: "text" as const, text: "The sales database could not be read. Please try again." },
		],
	};
}

/** Builds a fresh server per request, scoped to the company in the verified token. */
export function createServer({ tenant }: { tenant: TenantContext }): McpServer {
	const server = new McpServer({ name: "learn-mcp-step-05", version: "1.0.0" });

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
					await withReadOnlyDb(env.DATABASE_URL, async (query) => ({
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
					})),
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
				const rows = await withReadOnlyDb(env.DATABASE_URL, (query) =>
					query(QUESTIONS[question].sql, [tenant.orgId]),
				);
				return reply({ company: tenant.orgName, question, rows });
			} catch (error) {
				return failure(error);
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
					await withReadOnlyDb(env.DATABASE_URL, async (query) => ({
						explanation,
						flat: await query(flat, [tenant.orgId]),
						normalized: await query(normalized, [tenant.orgId]),
					})),
				);
			} catch (error) {
				return failure(error);
			}
		},
	);

	return server;
}
