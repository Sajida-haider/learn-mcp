// Copies the demo sales data into your company.
// Usage: npm run seed -- org_xxxxxxxx [PROD_DATABASE_URL]
import { connect, withOrg } from "./lib.mjs";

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
	const source = await withOrg(client, "demo", async () => {
		const data = [];
		for (const [table, columns] of tables) {
			const result = await client.query(`SELECT ${columns} FROM ${table} WHERE org_id = 'demo'`);
			data.push([table, columns, result.rows]);
		}
		return data;
	});

	const existing = await withOrg(client, orgId, async () =>
		client.query("SELECT 1 FROM public.orders WHERE org_id = $1 LIMIT 1", [orgId]),
	);
	if (existing.rowCount) {
		console.log("This company already has sales data. Nothing changed.");
	} else {
		await withOrg(client, orgId, async () => {
			for (const [table, columns, rows] of source) {
				const names = columns.split(", ");
				const placeholders = names.map((_, index) => `$${index + 2}`).join(", ");
				for (const row of rows) {
					await client.query(
						`INSERT INTO ${table} (org_id, ${columns}) VALUES ($1, ${placeholders})`,
						[orgId, ...names.map((name) => row[name])],
					);
				}
				console.log(`${table}: ${rows.length} rows`);
			}
		});
	}
} finally {
	await client.end();
}
