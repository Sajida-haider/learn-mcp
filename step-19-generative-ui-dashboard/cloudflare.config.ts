import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const AUTH_DB_ID = "30515a27-fed4-4a09-8cb8-875427bea29d";
const HYPERDRIVE_ID = "b864a09cb13c458284e6c0e97bdf65c7";
const SETTINGS_KV_ID = "6517a1b6825d4f38b6082417df564e28";
const ENTERPRISE_HD_ID = "";

export default defineConfig(({ mode }) => {
	const isStaging = mode === "staging";
	const workerName = isStaging ? "learn-mcp-step-19-staging" : "learn-mcp-step-19";
	const orderImportsQueue = `${workerName}-order-imports`;
	const orderImportsDlq = `${workerName}-order-imports-dlq`;
	const eventsQueue = `${workerName}-events`;
	const eventsDlq = `${workerName}-events-dlq`;
	const salesReportWorkflow = `${workerName}-sales-report`;
	const baseUrl = `https://${workerName}.sajidahaider889.workers.dev`;

	return {
		worker: {
			name: workerName,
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
				SalesReportWorkflow: exports.workflow({ name: salesReportWorkflow }),
			},
			triggers: [
				triggers.queue({
					name: orderImportsQueue,
					deadLetterQueue: orderImportsDlq,
					maxBatchSize: 10,
					maxBatchTimeout: 5,
					maxRetries: 3,
				}),
				triggers.queue({
					name: orderImportsDlq,
					maxBatchSize: 10,
					maxBatchTimeout: 5,
				}),
				triggers.queue({
					name: eventsQueue,
					deadLetterQueue: eventsDlq,
					maxBatchSize: 10,
					maxBatchTimeout: 5,
					maxRetries: 3,
				}),
				triggers.queue({
					name: eventsDlq,
					maxBatchSize: 10,
					maxBatchTimeout: 5,
				}),
			],
			env: {
				AUTH_DB: bindings.d1({ id: AUTH_DB_ID }),
				BETTER_AUTH_SECRET: bindings.secret(),
				HYPERDRIVE: bindings.hyperdrive({ id: HYPERDRIVE_ID }),
				BETTER_AUTH_URL: bindings.text(baseUrl),
				USER_STATE: bindings.durableObject({
					worker: workerName,
					exportName: "UserState",
				}),
				ORDER_IMPORTS_QUEUE: bindings.queue({ name: orderImportsQueue }),
				EVENTS_QUEUE: bindings.queue({ name: eventsQueue }),
				SALES_REPORT_WORKFLOW: bindings.workflow({
					name: salesReportWorkflow,
					worker: workerName,
					exportName: "SalesReportWorkflow",
				}),
				...(SETTINGS_KV_ID ? { SETTINGS_KV: bindings.kv({ id: SETTINGS_KV_ID }) } : {}),
				...(ENTERPRISE_HD_ID
					? { HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: ENTERPRISE_HD_ID }) }
					: {}),
				AI: bindings.ai(),
			},
		},
	};
});
