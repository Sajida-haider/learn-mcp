import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-14",
		entrypoint,
		env: {
			NOTES: bindings.kv({
				id: "91686f1ba1714f95b10d7fd95cf3e043",
			}),
			AUTH_DB: bindings.d1({
				id: "bf0c5078-fe83-4b0e-ac09-42e397437b0e",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-04.sajidahaider889.workers.dev"),
		},
	},
});
