import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const AUTH_DB_ID = "30515a27-fed4-4a09-8cb8-875427bea29d";
const HYPERDRIVE_ID = "b864a09cb13c458284e6c0e97bdf65c7";
const SETTINGS_KV_ID = "6517a1b6825d4f38b6082417df564e28";
const ENTERPRISE_HD_ID = "";

export const ORDER_IMPORTS_QUEUE = "learn-mcp-step-17-order-imports";
export const ORDER_IMPORTS_DLQ = "learn-mcp-step-17-order-imports-dlq";
export const EVENTS_QUEUE = "learn-mcp-step-17-events";
export const EVENTS_DLQ = "learn-mcp-step-17-events-dlq";
export const SALES_REPORT_WORKFLOW = "learn-mcp-step-17-sales-report";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-17",
		compatibilityDate: "2026-12-22",
		entrypoint,
		observability: {
			enabled: true,
			logs: {
				enabled: true,
				invocationLogs: true,
				headSamplingRate: 1,
			},
			traces: {
				enabled: true,
				headSamplingRate: 1,
			},
		},
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
			SalesReportWorkflow: exports.workflow({ name: SALES_REPORT_WORKFLOW }),
		},
		triggers: [
			triggers.queue({
				name: ORDER_IMPORTS_QUEUE,
				deadLetterQueue: ORDER_IMPORTS_DLQ,
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 3,
			}),
			triggers.queue({
				name: ORDER_IMPORTS_DLQ,
				maxBatchSize: 10,
				maxBatchTimeout: 5,
			}),
			triggers.queue({
				name: EVENTS_QUEUE,
				deadLetterQueue: EVENTS_DLQ,
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 3,
			}),
			triggers.queue({
				name: EVENTS_DLQ,
				maxBatchSize: 10,
				maxBatchTimeout: 5,
			}),
		],
		env: {
			AUTH_DB: bindings.d1({ id: AUTH_DB_ID }),
			BETTER_AUTH_SECRET: bindings.secret(),
			HYPERDRIVE: bindings.hyperdrive({ id: HYPERDRIVE_ID }),
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-17.sajidahaider889.workers.dev"),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-17",
				exportName: "UserState",
			}),
			ORDER_IMPORTS_QUEUE: bindings.queue({ name: ORDER_IMPORTS_QUEUE }),
			EVENTS_QUEUE: bindings.queue({ name: EVENTS_QUEUE }),
			SALES_REPORT_WORKFLOW: bindings.workflow({
				name: SALES_REPORT_WORKFLOW,
				worker: "learn-mcp-step-17",
				exportName: "SalesReportWorkflow",
			}),
			...(SETTINGS_KV_ID ? { SETTINGS_KV: bindings.kv({ id: SETTINGS_KV_ID }) } : {}),
			...(ENTERPRISE_HD_ID
				? { HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: ENTERPRISE_HD_ID }) }
				: {}),
			AI: bindings.ai(),
		},
	},
});
