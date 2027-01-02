import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	extractErrorMessage,
	extractResultData,
	KpiTile,
	reportModelContext,
	StatusBadge,
	type ToolResultPayload,
	useStockroomWidget,
	WidgetShell,
} from "./shared";

type KpiPeriod = "this_month" | "last_month" | "this_quarter" | "last_quarter" | "ytd";

interface KpiPayload {
	company: string;
	currency: string;
	period: KpiPeriod;
	periodLabel: string;
	fromDate: string;
	toDate: string;
	revenue: number;
	previousRevenue: number;
	growthPct: number | null;
	forecastRevenue: number;
	orderCount: number;
	averageOrderValue: number;
	monthlyThreshold: number | null;
	thresholdPct: number | null;
	topProduct: { name: string; revenue: number } | null;
	topCustomer: { name: string; revenue: number } | null;
	operations: {
		draftItemsCount: number;
		draftCustomerId: number | null;
		latestImport: {
			importId: string;
			status: string;
			rowsDone: number;
			totalRows: number;
		} | null;
		latestReport: {
			runId: string;
			year: number;
			status: string;
		} | null;
	};
}

const PERIOD_LABELS: Array<{ id: KpiPeriod; label: string }> = [
	{ id: "this_month", label: "This Month" },
	{ id: "last_month", label: "Last Month" },
	{ id: "this_quarter", label: "This Quarter" },
	{ id: "last_quarter", label: "Last Quarter" },
	{ id: "ytd", label: "YTD" },
];

function KpiCardApp() {
	const { app, error, data, setData, toolError, setToolError } =
		useStockroomWidget<KpiPayload>("StockroomKpiCard");
	const [loading, setLoading] = useState(false);

	async function switchPeriod(period: KpiPeriod) {
		if (!app) return;
		setLoading(true);
		setToolError(null);
		try {
			const res = (await app.callServerTool({
				name: "get_sales_kpis",
				arguments: { period },
			})) as ToolResultPayload;
			const err = extractErrorMessage(res);
			if (err) {
				setToolError(err);
				return;
			}
			const next = extractResultData<KpiPayload>(res);
			if (next) {
				setData(next);
				await reportModelContext(
					app,
					`User switched the KPI dashboard to ${next.periodLabel} (${next.fromDate} to ${next.toDate}): revenue ${next.currency} ${next.revenue.toLocaleString()}, orders ${next.orderCount}.`,
				);
			}
		} catch (err) {
			setToolError(err instanceof Error ? err.message : "Could not load KPIs.");
		} finally {
			setLoading(false);
		}
	}

	if (error) {
		return (
			<WidgetShell title="Sales KPIs">
				<div className="sr-error">{error.message}</div>
			</WidgetShell>
		);
	}

	if (!data) {
		return (
			<WidgetShell title="Sales KPIs" subtitle="Loading dashboard metrics...">
				<div className="sr-empty">Waiting for KPI data...</div>
			</WidgetShell>
		);
	}

	const cur = data.currency || "PKR";
	const growthHint =
		data.growthPct === null
			? "No prior period data"
			: `${data.growthPct >= 0 ? "+" : ""}${data.growthPct.toFixed(1)}% vs prior period`;
	const growthTone =
		data.growthPct === null ? "neutral" : data.growthPct >= 0 ? "success" : "warn";

	return (
		<WidgetShell
			title={`${data.company} — ${data.periodLabel}`}
			subtitle={`${data.fromDate} to ${data.toDate}`}
			badge={`${cur} ${data.revenue.toLocaleString()}`}
		>
			{toolError ? <div className="sr-error">{toolError}</div> : null}
			<div className="sr-toolbar">
				{PERIOD_LABELS.map((p) => (
					<button
						key={p.id}
						type="button"
						disabled={loading}
						className={`sr-btn ${data.period === p.id ? "sr-btn-primary" : ""}`}
						onClick={() => switchPeriod(p.id)}
					>
						{p.label}
					</button>
				))}
			</div>

			<div className="sr-kpi-grid">
				<KpiTile
					label="Revenue"
					value={`${cur} ${data.revenue.toLocaleString()}`}
					hint={growthHint}
					tone={growthTone}
				/>
				<KpiTile
					label="Forecast (Next)"
					value={`${cur} ${data.forecastRevenue.toLocaleString()}`}
					hint="Run-rate projection"
					tone="accent"
				/>
				<KpiTile
					label="Orders"
					value={data.orderCount.toLocaleString()}
					hint={`Avg ${cur} ${data.averageOrderValue.toLocaleString()}`}
				/>
				{data.monthlyThreshold !== null ? (
					<KpiTile
						label="Monthly Target"
						value={`${data.thresholdPct ?? 0}%`}
						hint={`Goal: ${cur} ${data.monthlyThreshold.toLocaleString()}`}
						tone={(data.thresholdPct ?? 0) >= 100 ? "success" : "neutral"}
					/>
				) : null}
			</div>

			<div className="sr-section">
				<div style={{ display: "flex", flexWrap: "wrap", gap: "12px", fontSize: "12px" }}>
					{data.topProduct ? (
						<div>
							<span style={{ color: "var(--sr-muted)" }}>Top product: </span>
							<strong>{data.topProduct.name}</strong> ({cur}{" "}
							{data.topProduct.revenue.toLocaleString()})
						</div>
					) : null}
					{data.topCustomer ? (
						<div>
							<span style={{ color: "var(--sr-muted)" }}>Top customer: </span>
							<strong>{data.topCustomer.name}</strong> ({cur}{" "}
							{data.topCustomer.revenue.toLocaleString()})
						</div>
					) : null}
				</div>

				<div style={{ display: "flex", flexWrap: "wrap", gap: "6px", alignItems: "center" }}>
					<StatusBadge
						label={
							data.operations.draftItemsCount > 0
								? `Draft: ${data.operations.draftItemsCount} item(s)`
								: "Draft: empty"
						}
						tone={data.operations.draftItemsCount > 0 ? "accent" : "neutral"}
					/>
					{data.operations.latestImport ? (
						<StatusBadge
							label={`Import ${data.operations.latestImport.importId}: ${data.operations.latestImport.status} (${data.operations.latestImport.rowsDone}/${data.operations.latestImport.totalRows})`}
							tone={data.operations.latestImport.status === "completed" ? "success" : "warn"}
						/>
					) : null}
					{data.operations.latestReport ? (
						<StatusBadge
							label={`Report ${data.operations.latestReport.year}: ${data.operations.latestReport.status}`}
							tone={data.operations.latestReport.status === "published" ? "success" : "accent"}
						/>
					) : null}
				</div>
			</div>
		</WidgetShell>
	);
}

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<KpiCardApp />
	</StrictMode>,
);
