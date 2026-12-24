import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-06",
		compatibilityDate: "2026-12-19",
		entrypoint,
		env: {
			AUTH_DB: bindings.d1({
				id: "5ef661f3-812c-4fac-9c80-d2df1eb67fc3",
			}),
			BETTER_AUTH_SECRET: bindings.secret(),
			HYPERDRIVE: bindings.hyperdrive({ id: "cc8953ed76804560b3851246619cc061" }),
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-06.sajidahaider889.workers.dev"),
		},
	},
});
