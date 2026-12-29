import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	extractErrorMessage,
	extractResultData,
	type ToolResultPayload,
	useStockroomWidget,
	WidgetShell,
} from "./shared";

interface OrderRow {
	orderId: number;
	orderDate: string;
	customer: string;
	product: string;
	quantity: number;
	unitPrice: number;
	lineTotal: number;
}

interface OrdersPayload {
	company: string;
	filters: {
		fromDate: string | null;
		toDate: string | null;
		customer: string | null;
		product: string | null;
	};
	rows: OrderRow[];
	hasMore: boolean;
	nextCursor: string | null;
}

function OrdersTableApp() {
	const { app, error, data, setData, toolError, setToolError } =
		useStockroomWidget<OrdersPayload>("StockroomOrdersTable");
	const [customer, setCustomer] = useState("");
	const [product, setProduct] = useState("");
	const [loading, setLoading] = useState(false);

	useEffect(() => {
		if (data?.filters) {
			setCustomer(data.filters.customer ?? "");
			setProduct(data.filters.product ?? "");
		}
	}, [data?.filters]);

	async function runQuery(cursor?: string | null) {
		if (!app) return;
		setLoading(true);
		setToolError(null);
		try {
			const args: Record<string, unknown> = { limit: 20 };
			if (customer.trim()) args.customer = customer.trim();
			if (product.trim()) args.product = product.trim();
			if (data?.filters.fromDate) args.fromDate = data.filters.fromDate;
			if (data?.filters.toDate) args.toDate = data.filters.toDate;
			if (cursor) args.cursor = cursor;

			const res = (await app.callServerTool({
				name: "list_orders",
				arguments: args,
			})) as ToolResultPayload;
			const err = extractErrorMessage(res);
			if (err) {
				setToolError(err);
				return;
			}
			const next = extractResultData<OrdersPayload>(res);
			if (next) setData(next);
		} catch (err) {
			setToolError(err instanceof Error ? err.message : "Could not load orders.");
		} finally {
			setLoading(false);
		}
	}

	if (error) {
		return (
			<WidgetShell title="Company Orders">
				<div className="sr-error">{error.message}</div>
			</WidgetShell>
		);
	}

	if (!data) {
		return (
			<WidgetShell title="Company Orders" subtitle="Loading orders...">
				<div className="sr-empty">Waiting for order data...</div>
			</WidgetShell>
		);
	}

	const pageTotal = data.rows.reduce((sum, row) => sum + row.lineTotal, 0);

	return (
		<WidgetShell
			title={`${data.company} — Orders`}
			subtitle={`${data.rows.length} order line(s) shown${data.hasMore ? " · more pages available" : ""}`}
			badge={`PKR ${pageTotal.toLocaleString()}`}
		>
			{toolError ? <div className="sr-error">{toolError}</div> : null}
			<div className="sr-toolbar">
				<input
					className="sr-input"
					placeholder="Filter customer..."
					value={customer}
					onChange={(e) => setCustomer(e.target.value)}
				/>
				<input
					className="sr-input"
					placeholder="Filter product..."
					value={product}
					onChange={(e) => setProduct(e.target.value)}
				/>
				<button
					type="button"
					className="sr-btn sr-btn-primary"
					disabled={loading}
					onClick={() => runQuery(null)}
				>
					{loading ? "Loading..." : "Apply Filters"}
				</button>
			</div>
			<div className="sr-table-wrap">
				<table className="sr-table">
					<thead>
						<tr>
							<th>Order</th>
							<th>Date</th>
							<th>Customer</th>
							<th>Product</th>
							<th className="sr-num">Qty</th>
							<th className="sr-num">Price</th>
							<th className="sr-num">Total</th>
						</tr>
					</thead>
					<tbody>
						{data.rows.length === 0 ? (
							<tr>
								<td colSpan={7} className="sr-empty">
									No matching order lines found.
								</td>
							</tr>
						) : (
							data.rows.map((row) => (
								<tr key={`${row.orderId}-${row.product}-${row.orderDate}`}>
									<td>#{row.orderId}</td>
									<td>{row.orderDate}</td>
									<td>{row.customer}</td>
									<td>{row.product}</td>
									<td className="sr-num">{row.quantity}</td>
									<td className="sr-num">{row.unitPrice.toLocaleString()}</td>
									<td className="sr-num">{row.lineTotal.toLocaleString()}</td>
								</tr>
							))
						)}
					</tbody>
				</table>
			</div>
			<div className="sr-footer">
				<span>Newest orders first</span>
				<button
					type="button"
					className="sr-btn sr-btn-primary"
					disabled={!data.hasMore || !data.nextCursor || loading}
					onClick={() => runQuery(data.nextCursor)}
				>
					Next Page →
				</button>
			</div>
		</WidgetShell>
	);
}

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<OrdersTableApp />
	</StrictMode>,
);
