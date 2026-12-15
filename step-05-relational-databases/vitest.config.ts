import { builtinModules } from "node:module";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
import { readSetting } from "./scripts/lib.mjs";

const nodeBuiltins = [
	...builtinModules,
	...builtinModules.filter((m) => !m.startsWith("node:")).map((m) => `node:${m}`),
];

// Tests DROP and rebuild the sales tables, so they must use their own Neon branch.
const testUrl = readSetting("TEST_DATABASE_URL");
for (const other of ["DATABASE_URL", "PROD_DATABASE_URL"]) {
	let value: string | undefined;
	try {
		value = readSetting(other);
	} catch {
		continue;
	}
	if (value === testUrl) {
		throw new Error(`TEST_DATABASE_URL must not be the same as ${other}.`);
	}
}

export default defineConfig({
	plugins: [cloudflareTest({ config: true, miniflare: { bindings: { DATABASE_URL: testUrl } } })],
	ssr: {
		resolve: {
			builtins: nodeBuiltins,
		},
		optimizeDeps: {
			rolldownOptions: {
				external: nodeBuiltins,
			},
		},
	},
	test: {
		testTimeout: 180_000,
		deps: {
			optimizer: {
				ssr: {
					enabled: true,
					include: ["pg"],
				},
			},
		},
	},
});
