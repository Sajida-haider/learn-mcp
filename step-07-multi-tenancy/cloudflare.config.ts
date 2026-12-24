import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Step 7 gets its own resources (see AGENTS.md, "Copying a step"). Paste each ID once you have created it:
//   AUTH_DB_ID        npx cf d1 create learn-mcp-step-07-auth
//   HYPERDRIVE_ID     a Hyperdrive config for the Neon branch `step-07` (see README.md of this step)
//   SETTINGS_KV_ID    npx cf kv namespaces create learn-mcp-step-07-settings   (optional: the settings cache)
//   ENTERPRISE_HD_ID  a Hyperdrive config for a dedicated company database       (optional: enterprise tier)
const AUTH_DB_ID = "30515a27-fed4-4a09-8cb8-875427bea29d";
const HYPERDRIVE_ID = "b864a09cb13c458284e6c0e97bdf65c7";
const SETTINGS_KV_ID = "6517a1b6825d4f38b6082417df564e28";
const ENTERPRISE_HD_ID = "";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-07",
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1({ id: AUTH_DB_ID }),
			BETTER_AUTH_SECRET: bindings.secret(),
			HYPERDRIVE: bindings.hyperdrive({ id: HYPERDRIVE_ID }),
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-07.sajidahaider889.workers.dev"),
			...(SETTINGS_KV_ID ? { SETTINGS_KV: bindings.kv({ id: SETTINGS_KV_ID }) } : {}),
			// The tenants table names this binding for the company that has its own database.
			...(ENTERPRISE_HD_ID
				? { HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: ENTERPRISE_HD_ID }) }
				: {}),
		},
	},
});
