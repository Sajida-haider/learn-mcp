import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	DataTable,
	extractErrorMessage,
	extractResultData,
	reportModelContext,
	type TableColumn,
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

const ORDER_COLUMNS: TableColumn<OrderRow>[] = [
	{ key: "orderId", header: "Order", render: (r) => `#${r.orderId}` },
	{ key: "orderDate", header: "Date", render: (r) => r.orderDate },
	{ key: "customer", header: "Customer", render: (r) => r.customer },
	{ key: "product", header: "Product", render: (r) => r.product },
	{ key: "quantity", header: "Qty", align: "right", render: (r) => r.quantity },
	{
		key: "unitPrice",
		header: "Price",
		align: "right",
		render: (r) => r.unitPrice.toLocaleString(),
	},
	{
		key: "lineTotal",
		header: "Total",
		align: "right",
		render: (r) => r.lineTotal.toLocaleString(),
	},
];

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
			if (next) {
				setData(next);
				await reportModelContext(
					app,
					`Orders table updated (${next.rows.length} rows, customer=${next.filters.customer ?? "all"}, product=${next.filters.product ?? "all"}).`,
				);
			}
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
			<DataTable
				columns={ORDER_COLUMNS}
				rows={data.rows}
				getRowKey={(row, idx) => `${row.orderId}-${row.product}-${row.orderDate}-${idx}`}
				emptyMessage="No matching order lines found."
			/>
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
