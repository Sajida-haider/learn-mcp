import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const AUTH_DB_ID = "30515a27-fed4-4a09-8cb8-875427bea29d";
const HYPERDRIVE_ID = "b864a09cb13c458284e6c0e97bdf65c7";
const SETTINGS_KV_ID = "6517a1b6825d4f38b6082417df564e28";
const ENTERPRISE_HD_ID = "";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-11",
		compatibilityDate: "2026-12-22",
		entrypoint,
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			AUTH_DB: bindings.d1({ id: AUTH_DB_ID }),
			BETTER_AUTH_SECRET: bindings.secret(),
			HYPERDRIVE: bindings.hyperdrive({ id: HYPERDRIVE_ID }),
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-11.sajidahaider889.workers.dev"),
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-11",
				exportName: "UserState",
			}),
			...(SETTINGS_KV_ID ? { SETTINGS_KV: bindings.kv({ id: SETTINGS_KV_ID }) } : {}),
			...(ENTERPRISE_HD_ID
				? { HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: ENTERPRISE_HD_ID }) }
				: {}),
			AI: bindings.ai(),
		},
	},
});
