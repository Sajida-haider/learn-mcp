// Copies the demo sales data into your company.
// Usage: npm run seed -- org_xxxxxxxx [PROD_DATABASE_URL]
import { connect } from "./lib.mjs";

const orgId = process.argv[2];
if (!orgId?.startsWith("org_")) {
	console.error("Usage: npm run seed -- org_xxxxxxxx [PROD_DATABASE_URL]");
	process.exit(1);
}

// Parents first, so foreign keys are satisfied.
const tables = [
	[
		"staging.flat_sales",
		"order_no, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity",
	],
	["public.customers", "customer_id, name, email, city"],
	["public.categories", "category_id, name"],
	["public.products", "product_id, category_id, name, list_price"],
	["public.orders", "order_id, customer_id, order_date"],
	["public.order_items", "order_id, product_id, quantity, unit_price"],
];

const client = await connect(process.argv[3] ?? "DATABASE_URL");
try {
	await client.query("BEGIN");
	const existing = await client.query("SELECT 1 FROM public.orders WHERE org_id = $1 LIMIT 1", [
		orgId,
	]);
	if (existing.rowCount) {
		console.log("This company already has sales data. Nothing changed.");
	} else {
		for (const [table, columns] of tables) {
			const result = await client.query(
				`INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM ${table} WHERE org_id = 'demo'`,
				[orgId],
			);
			console.log(`${table}: ${result.rowCount} rows`);
		}
	}
	await client.query("COMMIT");
} catch (error) {
	await client.query("ROLLBACK");
	throw error;
} finally {
	await client.end();
}
