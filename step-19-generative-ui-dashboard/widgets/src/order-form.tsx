import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	extractErrorMessage,
	extractResultData,
	type ToolResultPayload,
	useStockroomWidget,
	WidgetShell,
} from "./shared";

interface OrderFormPayload {
	mode?: "form" | "saved";
	company: string;
	customerId?: number;
	orderDate?: string;
	orderId?: number;
	items?: Array<{ productId: number; quantity: number; unitPrice?: number; lineTotal?: number }>;
	total?: number;
}

function todayIso(): string {
	return new Date().toISOString().slice(0, 10);
}

function OrderFormApp() {
	const { app, error, data, setData, toolError, setToolError } =
		useStockroomWidget<OrderFormPayload>("StockroomOrderForm");
	const [customerId, setCustomerId] = useState("1");
	const [orderDate, setOrderDate] = useState(todayIso());
	const [productId, setProductId] = useState("1");
	const [quantity, setQuantity] = useState("1");
	const [submitting, setSubmitting] = useState(false);

	useEffect(() => {
		if (data?.customerId) setCustomerId(String(data.customerId));
		if (data?.orderDate) setOrderDate(data.orderDate);
	}, [data?.customerId, data?.orderDate]);

	async function handleSubmit(e: React.FormEvent) {
		e.preventDefault();
		if (!app) return;
		setSubmitting(true);
		setToolError(null);
		try {
			const res = (await app.callServerTool({
				name: "create_order",
				arguments: {
					customerId: Number(customerId),
					orderDate,
					items: [{ productId: Number(productId), quantity: Number(quantity) }],
				},
			})) as ToolResultPayload;
			const err = extractErrorMessage(res);
			if (err) {
				setToolError(err);
				return;
			}
			const saved = extractResultData<OrderFormPayload>(res);
			if (saved) setData({ ...saved, mode: "saved" });
		} catch (err) {
			setToolError(err instanceof Error ? err.message : "Could not save order.");
		} finally {
			setSubmitting(false);
		}
	}

	if (error) {
		return (
			<WidgetShell title="Create Order">
				<div className="sr-error">{error.message}</div>
			</WidgetShell>
		);
	}

	return (
		<WidgetShell
			title={data?.company ? `${data.company} — Order Entry` : "Stockroom Order Entry"}
			subtitle="Prices are verified from your company catalog on save"
			badge={data?.orderId ? `Saved #${data.orderId}` : "New Order"}
		>
			{toolError ? <div className="sr-error">{toolError}</div> : null}
			{data?.orderId ? (
				<div style={{ display: "grid", gap: "8px" }}>
					<div>
						Order <strong>#{data.orderId}</strong> saved for customer{" "}
						<strong>#{data.customerId}</strong> on <strong>{data.orderDate}</strong>.
					</div>
					<div>
						Total: <strong>PKR {(data.total ?? 0).toLocaleString()}</strong>
					</div>
					<button
						type="button"
						className="sr-btn"
						onClick={() => setData({ company: data.company, mode: "form" })}
					>
						Create Another Order
					</button>
				</div>
			) : (
				<form onSubmit={handleSubmit} style={{ display: "grid", gap: "10px" }}>
					<div className="sr-toolbar" style={{ marginBottom: 0 }}>
						<label style={{ display: "grid", gap: "4px", fontSize: "12px" }}>
							<span>Customer ID</span>
							<input
								className="sr-input"
								type="number"
								min={1}
								required
								value={customerId}
								onChange={(e) => setCustomerId(e.target.value)}
							/>
						</label>
						<label style={{ display: "grid", gap: "4px", fontSize: "12px" }}>
							<span>Order Date</span>
							<input
								className="sr-input"
								type="date"
								required
								value={orderDate}
								onChange={(e) => setOrderDate(e.target.value)}
							/>
						</label>
					</div>
					<div className="sr-toolbar" style={{ marginBottom: 0 }}>
						<label style={{ display: "grid", gap: "4px", fontSize: "12px" }}>
							<span>Product ID</span>
							<input
								className="sr-input"
								type="number"
								min={1}
								required
								value={productId}
								onChange={(e) => setProductId(e.target.value)}
							/>
						</label>
						<label style={{ display: "grid", gap: "4px", fontSize: "12px" }}>
							<span>Quantity</span>
							<input
								className="sr-input"
								type="number"
								min={1}
								max={1000}
								required
								value={quantity}
								onChange={(e) => setQuantity(e.target.value)}
							/>
						</label>
					</div>
					<div className="sr-footer" style={{ marginTop: "4px" }}>
						<span>Calls create_order via MCP host</span>
						<button type="submit" className="sr-btn sr-btn-primary" disabled={submitting}>
							{submitting ? "Saving..." : "Submit Order"}
						</button>
					</div>
				</form>
			)}
		</WidgetShell>
	);
}

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<OrderFormApp />
	</StrictMode>,
);
