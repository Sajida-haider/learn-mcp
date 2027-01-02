import {
	useApp,
	useDocumentTheme,
	useHostFonts,
	useHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/react";
import type { App } from "@modelcontextprotocol/ext-apps";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

export interface ToolResultPayload {
	content?: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
}

export function extractResultData<T>(result: ToolResultPayload | null | undefined): T | null {
	if (!result) return null;
	if (result.structuredContent && typeof result.structuredContent === "object") {
		return result.structuredContent as T;
	}
	const textItem = result.content?.find((item) => item.type === "text" && item.text);
	if (!textItem?.text) return null;
	try {
		return JSON.parse(textItem.text) as T;
	} catch {
		return null;
	}
}

export function extractErrorMessage(result: ToolResultPayload | null | undefined): string | null {
	if (!result?.isError) return null;
	const textItem = result.content?.find((item) => item.type === "text" && item.text);
	return textItem?.text ?? "Request failed.";
}

/**
 * Shares interactive widget filter/view changes back to the host model context
 * so follow-up questions ("why did it drop?") reflect what the user is viewing.
 */
export async function reportModelContext(app: App | null | undefined, summaryText: string) {
	if (!app) return;
	const maybeUpdate = (
		app as unknown as {
			updateModelContext?: (params: {
				content: Array<{ type: "text"; text: string }>;
			}) => Promise<unknown>;
		}
	).updateModelContext;
	if (typeof maybeUpdate !== "function") return;
	try {
		await maybeUpdate.call(app, {
			content: [{ type: "text", text: summaryText }],
		});
	} catch {
		// Best-effort: older hosts may not implement updateModelContext yet.
	}
}

export function useStockroomWidget<T>(widgetName: string) {
	const [data, setData] = useState<T | null>(null);
	const [toolError, setToolError] = useState<string | null>(null);

	const { app, isConnected, error } = useApp({
		appInfo: { name: widgetName, version: "1.0.0" },
		capabilities: {},
		onAppCreated: (createdApp: App) => {
			createdApp.ontoolresult = (result) => {
				const err = extractErrorMessage(result as ToolResultPayload);
				if (err) {
					setToolError(err);
					return;
				}
				const parsed = extractResultData<T>(result as ToolResultPayload);
				if (parsed) {
					setToolError(null);
					setData(parsed);
				}
			};
		},
	});

	useHostStyleVariables(app, app?.getHostContext());
	useHostFonts(app, app?.getHostContext());
	const theme = useDocumentTheme();

	useEffect(() => {
		document.documentElement.dataset.theme = theme;
	}, [theme]);

	return { app, isConnected, error, data, setData, toolError, setToolError, theme };
}

export function WidgetShell({
	title,
	subtitle,
	badge,
	children,
}: {
	title: string;
	subtitle?: string;
	badge?: string;
	children: ReactNode;
}) {
	return (
		<div className="sr-card">
			<style>{WIDGET_CSS}</style>
			<div className="sr-header">
				<div>
					<div className="sr-title">{title}</div>
					{subtitle ? <div className="sr-subtitle">{subtitle}</div> : null}
				</div>
				{badge ? <span className="sr-badge">{badge}</span> : null}
			</div>
			{children}
		</div>
	);
}

export type BadgeTone = "accent" | "success" | "warn" | "danger" | "neutral";

export function StatusBadge({ label, tone = "accent" }: { label: string; tone?: BadgeTone }) {
	return <span className={`sr-pill sr-pill-${tone}`}>{label}</span>;
}

export function KpiTile({
	label,
	value,
	hint,
	tone = "neutral",
}: {
	label: string;
	value: string;
	hint?: string;
	tone?: BadgeTone;
}) {
	return (
		<div className={`sr-kpi sr-kpi-${tone}`}>
			<div className="sr-kpi-label">{label}</div>
			<div className="sr-kpi-value">{value}</div>
			{hint ? <div className="sr-kpi-hint">{hint}</div> : null}
		</div>
	);
}

export interface BarItem {
	label: string;
	value: number;
	hint?: string;
}

export function BarChartList({
	items,
	formatValue = (v) => `PKR ${v.toLocaleString()}`,
	emptyMessage = "No data available.",
}: {
	items: BarItem[];
	formatValue?: (value: number) => string;
	emptyMessage?: string;
}) {
	if (items.length === 0) {
		return <div className="sr-empty">{emptyMessage}</div>;
	}
	const maxValue = Math.max(1, ...items.map((item) => item.value));
	return (
		<div style={{ display: "grid", gap: "8px" }}>
			{items.map((item) => {
				const pct = Math.max(2, Math.round((item.value / maxValue) * 100));
				return (
					<div key={item.label} style={{ display: "grid", gap: "4px" }}>
						<div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px", gap: "8px" }}>
							<span>
								{item.label}
								{item.hint ? <span style={{ color: "var(--sr-muted)" }}> · {item.hint}</span> : null}
							</span>
							<strong style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
								{formatValue(item.value)}
							</strong>
						</div>
						<div className="sr-bar-track">
							<div className="sr-bar-fill" style={{ width: `${pct}%` }} />
						</div>
					</div>
				);
			})}
		</div>
	);
}

export interface TableColumn<Row> {
	key: string;
	header: string;
	align?: "left" | "right";
	render: (row: Row) => ReactNode;
}

export function DataTable<Row>({
	columns,
	rows,
	getRowKey,
	emptyMessage = "No matching rows.",
}: {
	columns: TableColumn<Row>[];
	rows: Row[];
	getRowKey: (row: Row, index: number) => string;
	emptyMessage?: string;
}) {
	if (rows.length === 0) {
		return <div className="sr-empty">{emptyMessage}</div>;
	}
	return (
		<div className="sr-table-wrap">
			<table className="sr-table">
				<thead>
					<tr>
						{columns.map((col) => (
							<th key={col.key} className={col.align === "right" ? "sr-num" : undefined}>
								{col.header}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((row, idx) => (
						<tr key={getRowKey(row, idx)}>
							{columns.map((col) => (
								<td key={col.key} className={col.align === "right" ? "sr-num" : undefined}>
									{col.render(row)}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

const WIDGET_CSS = `
:root {
	color-scheme: light dark;
	--sr-bg: var(--color-background-primary, #ffffff);
	--sr-bg-subtle: var(--color-background-secondary, #f8fafc);
	--sr-text: var(--color-text-primary, #0f172a);
	--sr-muted: var(--color-text-secondary, #64748b);
	--sr-border: var(--color-border-primary, #e2e8f0);
	--sr-accent: #0f766e;
	--sr-accent-fg: #ffffff;
	--sr-accent-soft: rgba(15, 118, 110, 0.12);
	--sr-success: #15803d;
	--sr-success-soft: rgba(21, 128, 61, 0.12);
	--sr-warn: #b45309;
	--sr-warn-soft: rgba(180, 83, 9, 0.12);
	--sr-danger: #dc2626;
	--sr-danger-soft: rgba(220, 38, 38, 0.12);
}
:root[data-theme="dark"] {
	--sr-bg: var(--color-background-primary, #111827);
	--sr-bg-subtle: var(--color-background-secondary, #1f2937);
	--sr-text: var(--color-text-primary, #f8fafc);
	--sr-muted: var(--color-text-secondary, #94a3b8);
	--sr-border: var(--color-border-primary, #334155);
	--sr-accent: #14b8a6;
	--sr-accent-fg: #042f2e;
	--sr-accent-soft: rgba(20, 184, 166, 0.16);
	--sr-success: #4ade80;
	--sr-success-soft: rgba(74, 222, 128, 0.16);
	--sr-warn: #fbbf24;
	--sr-warn-soft: rgba(251, 191, 36, 0.16);
}
* { box-sizing: border-box; }
body {
	margin: 0;
	padding: 8px;
	background: transparent;
	color: var(--sr-text);
	font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
	font-size: 13px;
	line-height: 1.45;
}
.sr-card {
	background: var(--sr-bg);
	border: 1px solid var(--sr-border);
	border-radius: 12px;
	padding: 14px;
	overflow: hidden;
}
.sr-header {
	display: flex;
	justify-content: space-between;
	align-items: flex-start;
	gap: 12px;
	margin-bottom: 12px;
}
.sr-title {
	font-size: 15px;
	font-weight: 700;
}
.sr-subtitle {
	font-size: 12px;
	color: var(--sr-muted);
	margin-top: 2px;
}
.sr-badge {
	background: var(--sr-accent-soft);
	color: var(--sr-accent);
	font-size: 11px;
	font-weight: 600;
	padding: 3px 9px;
	border-radius: 999px;
	white-space: nowrap;
}
.sr-pill {
	display: inline-block;
	font-size: 11px;
	font-weight: 600;
	padding: 2px 8px;
	border-radius: 999px;
	white-space: nowrap;
}
.sr-pill-accent { background: var(--sr-accent-soft); color: var(--sr-accent); }
.sr-pill-success { background: var(--sr-success-soft); color: var(--sr-success); }
.sr-pill-warn { background: var(--sr-warn-soft); color: var(--sr-warn); }
.sr-pill-danger { background: var(--sr-danger-soft); color: var(--sr-danger); }
.sr-pill-neutral { background: var(--sr-bg-subtle); color: var(--sr-muted); border: 1px solid var(--sr-border); }
.sr-kpi-grid {
	display: grid;
	grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
	gap: 8px;
	margin-bottom: 12px;
}
.sr-kpi {
	background: var(--sr-bg-subtle);
	border: 1px solid var(--sr-border);
	border-radius: 10px;
	padding: 10px;
}
.sr-kpi-success { border-color: var(--sr-success); }
.sr-kpi-warn { border-color: var(--sr-warn); }
.sr-kpi-danger { border-color: var(--sr-danger); }
.sr-kpi-label {
	font-size: 11px;
	color: var(--sr-muted);
	text-transform: uppercase;
	letter-spacing: 0.03em;
}
.sr-kpi-value {
	font-size: 16px;
	font-weight: 700;
	font-variant-numeric: tabular-nums;
	margin-top: 2px;
}
.sr-kpi-hint {
	font-size: 11px;
	color: var(--sr-muted);
	margin-top: 2px;
}
.sr-bar-track {
	height: 8px;
	border-radius: 999px;
	background: var(--sr-bg-subtle);
	overflow: hidden;
}
.sr-bar-fill {
	height: 100%;
	background: var(--sr-accent);
	border-radius: 999px;
	transition: width 0.25s ease;
}
.sr-toolbar {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
	margin-bottom: 12px;
	align-items: center;
}
.sr-input {
	background: var(--sr-bg-subtle);
	color: var(--sr-text);
	border: 1px solid var(--sr-border);
	border-radius: 8px;
	padding: 6px 10px;
	font-size: 12px;
	min-width: 120px;
}
.sr-btn {
	background: var(--sr-bg-subtle);
	color: var(--sr-text);
	border: 1px solid var(--sr-border);
	border-radius: 8px;
	padding: 6px 12px;
	font-size: 12px;
	font-weight: 600;
	cursor: pointer;
}
.sr-btn:hover:not(:disabled) {
	border-color: var(--sr-accent);
}
.sr-btn:disabled {
	opacity: 0.5;
	cursor: not-allowed;
}
.sr-btn-primary {
	background: var(--sr-accent);
	color: var(--sr-accent-fg);
	border-color: var(--sr-accent);
}
.sr-table-wrap {
	overflow-x: auto;
	border: 1px solid var(--sr-border);
	border-radius: 8px;
}
.sr-table {
	width: 100%;
	border-collapse: collapse;
	font-size: 12px;
}
.sr-table th, .sr-table td {
	text-align: left;
	padding: 8px 10px;
	border-bottom: 1px solid var(--sr-border);
	white-space: nowrap;
}
.sr-table th {
	background: var(--sr-bg-subtle);
	color: var(--sr-muted);
	font-weight: 600;
	font-size: 11px;
	text-transform: uppercase;
	letter-spacing: 0.03em;
}
.sr-table tr:last-child td {
	border-bottom: none;
}
.sr-num {
	text-align: right !important;
	font-variant-numeric: tabular-nums;
}
.sr-footer {
	display: flex;
	justify-content: space-between;
	align-items: center;
	margin-top: 10px;
	gap: 8px;
	font-size: 12px;
	color: var(--sr-muted);
}
.sr-error {
	background: var(--sr-danger-soft);
	color: var(--sr-danger);
	padding: 8px 10px;
	border-radius: 8px;
	font-size: 12px;
	margin-bottom: 10px;
}
.sr-empty {
	padding: 20px;
	text-align: center;
	color: var(--sr-muted);
}
.sr-section {
	border-top: 1px solid var(--sr-border);
	padding-top: 10px;
	margin-top: 10px;
	display: grid;
	gap: 6px;
}
`;
