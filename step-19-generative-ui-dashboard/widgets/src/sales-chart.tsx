import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	BarChartList,
	extractErrorMessage,
	extractResultData,
	reportModelContext,
	type ToolResultPayload,
	useStockroomWidget,
	WidgetShell,
} from "./shared";

type SummaryGroup = "month" | "product" | "customer";

interface SummaryPayload {
	company: string;
	groupBy: SummaryGroup;
	rows: Array<Record<string, unknown>>;
}

function getLabel(row: Record<string, unknown>, groupBy: SummaryGroup): string {
	const candidate = row[groupBy] ?? row.label ?? row.name ?? row.month ?? Object.values(row)[0];
	return String(candidate ?? "Unknown");
}

function getValue(row: Record<string, unknown>): number {
	const candidate =
		row.revenue ??
		row.total ??
		row.sales ??
		row.amount ??
		Object.values(row).find((v) => typeof v === "number");
	const num = Number(candidate ?? 0);
	return Number.isFinite(num) ? num : 0;
}

function SalesChartApp() {
	const { app, error, data, setData, toolError, setToolError } =
		useStockroomWidget<SummaryPayload>("StockroomSalesChart");
	const [loading, setLoading] = useState(false);

	async function switchGroup(groupBy: SummaryGroup) {
		if (!app) return;
		setLoading(true);
		setToolError(null);
		try {
			const res = (await app.callServerTool({
				name: "get_sales_summary",
				arguments: { groupBy },
			})) as ToolResultPayload;
			const err = extractErrorMessage(res);
			if (err) {
				setToolError(err);
				return;
			}
			const next = extractResultData<SummaryPayload>(res);
			if (next) {
				setData(next);
				await reportModelContext(
					app,
					`User switched the Sales Chart to group by ${next.groupBy} (${next.rows.length} groups).`,
				);
			}
		} catch (err) {
			setToolError(err instanceof Error ? err.message : "Could not load summary.");
		} finally {
			setLoading(false);
		}
	}

	if (error) {
		return (
			<WidgetShell title="Sales Summary">
				<div className="sr-error">{error.message}</div>
			</WidgetShell>
		);
	}

	if (!data) {
		return (
			<WidgetShell title="Sales Summary" subtitle="Loading chart...">
				<div className="sr-empty">Waiting for summary data...</div>
			</WidgetShell>
		);
	}

	const items = data.rows.map((row) => ({
		label: getLabel(row, data.groupBy),
		value: getValue(row),
	}));
	const grandTotal = items.reduce((sum, item) => sum + item.value, 0);

	return (
		<WidgetShell
			title={`${data.company} — Sales by ${data.groupBy}`}
			subtitle={`${items.length} group(s) shown`}
			badge={`PKR ${grandTotal.toLocaleString()}`}
		>
			{toolError ? <div className="sr-error">{toolError}</div> : null}
			<div className="sr-toolbar">
				{(["month", "product", "customer"] as const).map((group) => (
					<button
						key={group}
						type="button"
						disabled={loading}
						className={`sr-btn ${data.groupBy === group ? "sr-btn-primary" : ""}`}
						onClick={() => switchGroup(group)}
					>
						By {group[0]!.toUpperCase() + group.slice(1)}
					</button>
				))}
			</div>
			<BarChartList
				items={items}
				emptyMessage="No sales data available for this company."
			/>
		</WidgetShell>
	);
}

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<SalesChartApp />
	</StrictMode>,
);
