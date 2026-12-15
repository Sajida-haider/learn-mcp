import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-14",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1({
				id: "1ed439cb-a9ff-418e-bc96-9a054e6f62db",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			DATABASE_URL: bindings.secret(),
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-05.sajidahaider889.workers.dev"),
		},
	},
});
