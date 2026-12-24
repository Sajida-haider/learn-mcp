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

// An enterprise company's own database. Set TEST_ENTERPRISE_DATABASE_URL to a second throwaway
// Neon branch or database to test a physically separate database; without it the "dedicated"
// binding points at the same test database, so row-level security is what keeps companies apart.
let enterpriseUrl = testUrl;
try {
	enterpriseUrl = readSetting("TEST_ENTERPRISE_DATABASE_URL");
} catch {
	// optional
}

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			miniflare: {
				hyperdrives: { HYPERDRIVE: testUrl, HYPERDRIVE_ENTERPRISE: enterpriseUrl },
				kvNamespaces: ["SETTINGS_KV"],
			},
		}),
	],
	ssr: {
		optimizeDeps: {
			rolldownOptions: {
				external: nodeBuiltins,
			},
		},
	},
	test: {
		// Every file rebuilds the same throwaway database, so files must not run at the same time.
		fileParallelism: false,
		testTimeout: 300_000,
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
