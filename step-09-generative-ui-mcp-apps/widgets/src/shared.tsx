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
`;
