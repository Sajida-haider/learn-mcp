import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflare()],
	resolve: {
		// Prevent bundling two copies of Zod (zod vs zod/v4), which triggers ZodLazy runtime errors.
		alias: {
			"zod/v4": "zod",
		},
	},
	fmt: { useTabs: true, ignorePatterns: ["README.md", "NOTES.md"] },
	lint: {
		options: { typeAware: true, typeCheck: true },
	},
});
