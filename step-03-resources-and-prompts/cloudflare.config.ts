import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		compatibilityDate: "2026-12-11",
		entrypoint,
		env: {
			NOTES: bindings.kv({
				id: "49d240f381a840858aaa0163e7c0b141",
			}),
		},
	},
});
