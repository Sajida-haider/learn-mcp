import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	extractErrorMessage,
	extractResultData,
	type ToolResultPayload,
	useStockroomWidget,
	WidgetShell,
} from "./shared";

interface ReportSummary {
	year: number;
	orderLinesCount: number;
	totalRevenue: number;
	byMonth: Array<{ month: string; revenue: number }>;
	topProducts: Array<{ product: string; revenue: number }>;
	topCustomers: Array<{ customer: string; revenue: number }>;
}

interface TaskStatusPayload {
	company: string;
	runId?: string;
	taskId?: string;
	year: number;
	months?: number;
	status: string;
	taskStatus?: string;
	currentStep?: string;
	progressPct?: number;
	refusalReason?: string | null;
	error?: string | null;
	summary?: ReportSummary | null;
}

function TaskStatusApp() {
	const { app, error, data, setData, toolError, setToolError } =
		useStockroomWidget<TaskStatusPayload>("StockroomTaskStatus");
	const [loading, setLoading] = useState(false);

	const id = data?.taskId ?? data?.runId;
	const progress = data?.progressPct ?? (data?.status === "published" ? 100 : data?.status === "awaiting_approval" ? 90 : 15);
	const displayStatus = data?.taskStatus ?? data?.status ?? "working";

	async function refreshStatus() {
		if (!app || !id) return;
		setLoading(true);
		setToolError(null);
		try {
			const res = (await app.callServerTool({
				name: "get_report_status",
				arguments: { runId: id },
			})) as ToolResultPayload;
			const err = extractErrorMessage(res);
			if (err) {
				setToolError(err);
				return;
			}
			const next = extractResultData<TaskStatusPayload>(res);
			if (next) setData(next);
		} catch (err) {
			setToolError(err instanceof Error ? err.message : "Could not refresh task status.");
		} finally {
			setLoading(false);
		}
	}

	if (error) {
		return (
			<WidgetShell title="Sales Report Task">
				<div className="sr-error">{error.message}</div>
			</WidgetShell>
		);
	}

	if (!data) {
		return (
			<WidgetShell title="Sales Report Task" subtitle="Waiting for task status...">
				<div className="sr-empty">No task loaded yet.</div>
			</WidgetShell>
		);
	}

	return (
		<WidgetShell
			title={`${data.company} — Report Task`}
			subtitle={`Task ${id ?? "pending"} · Step: ${data.currentStep ?? displayStatus}`}
			badge={`${displayStatus} · ${progress}%`}
		>
			{toolError ? <div className="sr-error">{toolError}</div> : null}
			{data.error ? <div className="sr-error">{data.error}</div> : null}
			{data.refusalReason ? <div className="sr-error">{data.refusalReason}</div> : null}

			<div style={{ display: "grid", gap: "8px", marginBottom: "12px" }}>
				<div style={{ display: "flex", justifyContent: "space-between", fontSize: "12px" }}>
					<span>Progress</span>
					<strong>{progress}%</strong>
				</div>
				<div
					style={{
						height: "10px",
						borderRadius: "999px",
						background: "var(--sr-bg-subtle)",
						overflow: "hidden",
					}}
				>
					<div
						style={{
							width: `${Math.max(4, Math.min(100, progress))}%`,
							height: "100%",
							background: "var(--sr-accent)",
							borderRadius: "999px",
							transition: "width 0.25s ease",
						}}
					/>
				</div>
			</div>

			{data.summary ? (
				<div style={{ display: "grid", gap: "8px" }}>
					<div style={{ fontSize: "12px", color: "var(--sr-muted)" }}>
						Year {data.summary.year} · {data.summary.orderLinesCount} order lines ·{" "}
						<strong>PKR {data.summary.totalRevenue.toLocaleString()}</strong>
					</div>
					<div className="sr-table-wrap">
						<table className="sr-table">
							<thead>
								<tr>
									<th>Top Product</th>
									<th className="sr-num">Revenue (PKR)</th>
								</tr>
							</thead>
							<tbody>
								{data.summary.topProducts.slice(0, 5).map((p) => (
									<tr key={p.product}>
										<td>{p.product}</td>
										<td className="sr-num">{p.revenue.toLocaleString()}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</div>
			) : (
				<div className="sr-empty">
					{displayStatus === "input_required"
						? "Waiting for user confirmation before running this large report."
						: "Report is still running in the background."}
				</div>
			)}

			<div className="sr-footer">
				<span>Backed by Cloudflare Workflows</span>
				<button
					type="button"
					className="sr-btn sr-btn-primary"
					disabled={loading || !id}
					onClick={refreshStatus}
				>
					{loading ? "Refreshing..." : "Refresh Status"}
				</button>
			</div>
		</WidgetShell>
	);
}

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<TaskStatusApp />
	</StrictMode>,
);
