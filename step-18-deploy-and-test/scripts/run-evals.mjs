import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, "..");

async function loadDotDevVars() {
	try {
		const raw = await readFile(join(rootDir, ".dev.vars"), "utf8");
		for (const line of raw.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;
			const eq = trimmed.indexOf("=");
			if (eq > 0) {
				const key = trimmed.slice(0, eq).trim();
				const val = trimmed.slice(eq + 1).trim();
				if (!process.env[key]) process.env[key] = val;
			}
		}
	} catch {
		// .dev.vars optional
	}
}

async function main() {
	await loadDotDevVars();
	const apiKey = process.env.ANTHROPIC_API_KEY;
	const mcpUrl =
		process.env.MCP_EVAL_URL || "https://learn-mcp-step-17.sajidahaider889.workers.dev/mcp";
	const bearerToken = process.env.MCP_EVAL_TOKEN;

	const prompts = JSON.parse(await readFile(join(rootDir, "evals", "prompts.json"), "utf8"));
	console.log(`Loaded ${prompts.length} eval prompts.`);

	if (!apiKey) {
		console.log(
			"ANTHROPIC_API_KEY is not set in environment or .dev.vars. Skipping automated Claude API evals (use the manual pass in evals/results.md per the Quratulain Zero-Cost AI Workflow).",
		);
		return;
	}

	// Part 1: Fetch tools/list from staging server if token is provided, then run choice-only evals.
	let tools = [];
	if (bearerToken) {
		const listRes = await fetch(mcpUrl, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${bearerToken}`,
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				"MCP-Protocol-Version": "2026-07-28",
				"Mcp-Method": "tools/list",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
		});
		const listJson = await listRes.json();
		tools = (listJson?.result?.tools || []).map((t) => ({
			name: t.name,
			description: t.description || "",
			input_schema: t.inputSchema || { type: "object", properties: {} },
		}));
	}

	if (tools.length === 0) {
		console.log("No MCP_EVAL_TOKEN provided to fetch tools/list; set MCP_EVAL_TOKEN to run Part 1.");
		return;
	}

	let passed = 0;
	for (const item of prompts) {
		const res = await fetch("https://api.anthropic.com/v1/messages", {
			method: "POST",
			headers: {
				"x-api-key": apiKey,
				"anthropic-version": "2023-06-01",
				"content-type": "application/json",
			},
			body: JSON.stringify({
				model: "claude-sonnet-4-5",
				max_tokens: 512,
				tools,
				messages: [{ role: "user", content: item.prompt }],
			}),
		});
		const data = await res.json();
		const toolUse = (data.content || []).find((b) => b.type === "tool_use");
		const ok = toolUse?.name === item.expectedTool;
		if (ok) passed += 1;
		console.log(
			`[${ok ? "PASS" : "FAIL"}] #${item.id} expected=${item.expectedTool} got=${toolUse?.name ?? "none"}`,
		);
	}
	console.log(`Part 1 choice-only score: ${passed}/${prompts.length}`);

	// Part 2: Read-only live MCP connector pass (first 5 read-only prompts)
	const readOnly = prompts.filter((p) => p.mode === "read").slice(0, 5);
	for (const item of readOnly) {
		const res = await fetch("https://api.anthropic.com/v1/messages", {
			method: "POST",
			headers: {
				"x-api-key": apiKey,
				"anthropic-version": "2023-06-01",
				"anthropic-beta": "mcp-client-2025-11-20",
				"content-type": "application/json",
			},
			body: JSON.stringify({
				model: "claude-sonnet-4-5",
				max_tokens: 1024,
				mcp_servers: [
					{
						type: "url",
						url: mcpUrl,
						name: "stockroom",
						authorization_token: bearerToken,
					},
				],
				messages: [{ role: "user", content: item.prompt }],
			}),
		});
		const data = await res.json();
		const used = (data.content || []).find((b) => b.type === "mcp_tool_use");
		console.log(`[MCP-CONNECTOR] #${item.id} expected=${item.expectedTool} got=${used?.name ?? "none"}`);
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
