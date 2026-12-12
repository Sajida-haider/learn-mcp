import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		compatibilityDate: "2026-12-11",
		entrypoint,
		env: {
			NOTES: bindings.kv({
				id: "86d108d6215f4d139c97ba5eb8b53917",
			}),
		},
	},
});
