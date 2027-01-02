import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const widgets = ["kpi-card", "orders-table", "sales-chart", "order-form", "task-status"];

for (const name of widgets) {
	await build({
		configFile: false,
		root: resolve("widgets"),
		plugins: [react(), viteSingleFile()],
		build: {
			outDir: resolve("dist/widgets"),
			emptyOutDir: name === widgets[0],
			rollupOptions: {
				input: resolve(`widgets/${name}.html`),
			},
		},
	});
}
