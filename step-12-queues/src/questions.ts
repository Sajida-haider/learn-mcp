/**
 * The only SQL the model can trigger. It picks a name; it never writes SQL.
 * $1 is always the company ID from the verified token.
 */
const LINE_TOTAL = "i.quantity * i.unit_price";
const ITEMS_WITH_ORDERS = `public.orders o
	JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id`;
const LATEST_MONTH = `(SELECT date_trunc('month', max(order_date)) FROM public.orders WHERE org_id = $1)`;

export const QUESTIONS = {
	monthly_revenue: {
		description: "Revenue for each month.",
		sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month, sum(${LINE_TOTAL})::float8 AS revenue
			FROM ${ITEMS_WITH_ORDERS}
			WHERE o.org_id = $1 GROUP BY 1 ORDER BY 1`,
	},
	top_products: {
		description: "Ten products with the most revenue.",
		sql: `SELECT p.name AS product, sum(i.quantity)::int AS units, sum(${LINE_TOTAL})::float8 AS revenue
			FROM public.order_items i
			JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
			WHERE i.org_id = $1 GROUP BY p.product_id, p.name ORDER BY revenue DESC, product LIMIT 10`,
	},
	best_customers: {
		description: "Customers ranked by total revenue, all time.",
		sql: `SELECT c.name AS customer, c.city, count(DISTINCT o.order_id)::int AS orders, sum(${LINE_TOTAL})::float8 AS revenue
			FROM ${ITEMS_WITH_ORDERS}
			JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
			WHERE o.org_id = $1 GROUP BY c.customer_id, c.name, c.city ORDER BY revenue DESC, customer LIMIT 10`,
	},
	top_customers_latest_month: {
		description: "Who bought the most in the most recent month that has sales ('last month').",
		sql: `SELECT to_char(o.order_date, 'YYYY-MM') AS month, c.name AS customer, sum(${LINE_TOTAL})::float8 AS revenue
			FROM ${ITEMS_WITH_ORDERS}
			JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
			WHERE o.org_id = $1 AND o.order_date >= ${LATEST_MONTH}
			GROUP BY 1, c.customer_id, c.name ORDER BY revenue DESC, customer LIMIT 5`,
	},
	revenue_by_category: {
		description: "Revenue for each product category.",
		sql: `SELECT k.name AS category, sum(${LINE_TOTAL})::float8 AS revenue
			FROM public.order_items i
			JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
			JOIN public.categories k ON k.org_id = p.org_id AND k.category_id = p.category_id
			WHERE i.org_id = $1 GROUP BY k.category_id, k.name ORDER BY revenue DESC`,
	},
	revenue_by_city: {
		description: "Revenue by each customer's current city.",
		sql: `SELECT c.city, sum(${LINE_TOTAL})::float8 AS revenue
			FROM ${ITEMS_WITH_ORDERS}
			JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
			WHERE o.org_id = $1 GROUP BY c.city ORDER BY revenue DESC, c.city`,
	},
	orders_per_month: {
		description: "Number of orders in each month.",
		sql: `SELECT to_char(order_date, 'YYYY-MM') AS month, count(*)::int AS orders
			FROM public.orders WHERE org_id = $1 GROUP BY 1 ORDER BY 1`,
	},
	average_order_value: {
		description: "Average value of one order.",
		sql: `SELECT count(*)::int AS orders, round(avg(total), 2)::float8 AS average_order_value
			FROM (SELECT i.order_id, sum(${LINE_TOTAL}) AS total FROM public.order_items i
				WHERE i.org_id = $1 GROUP BY i.order_id) AS totals
			HAVING count(*) > 0`,
	},
	inactive_customers: {
		description: "Customers with no order in the 90 days before the latest sale.",
		sql: `SELECT c.name AS customer, to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order
			FROM public.customers c
			JOIN public.orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
			WHERE c.org_id = $1 GROUP BY c.customer_id, c.name
			HAVING max(o.order_date) < (SELECT max(order_date) - 90 FROM public.orders WHERE org_id = $1)
			ORDER BY last_order`,
	},
	price_changes: {
		description: "Products that have been sold at more than one price.",
		sql: `SELECT p.name AS product, min(i.unit_price)::float8 AS lowest_sold, max(i.unit_price)::float8 AS highest_sold,
				p.list_price::float8 AS current_price
			FROM public.order_items i
			JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
			WHERE i.org_id = $1 GROUP BY p.product_id, p.name, p.list_price
			HAVING min(i.unit_price) <> max(i.unit_price) ORDER BY product`,
	},
} as const;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

export const SUMMARY_SQL = {
	month: `SELECT * FROM (${QUESTIONS.monthly_revenue.sql}) AS q ORDER BY month LIMIT 24`,
	product: `SELECT * FROM (${QUESTIONS.top_products.sql}) AS q ORDER BY revenue DESC, product LIMIT 10`,
	customer: `SELECT * FROM (${QUESTIONS.best_customers.sql}) AS q ORDER BY revenue DESC, customer LIMIT 10`,
} as const;

export type SummaryGroup = keyof typeof SUMMARY_SQL;
export const SUMMARY_GROUPS = Object.keys(SUMMARY_SQL) as [SummaryGroup, ...SummaryGroup[]];

export const LIST_ORDERS_SQL = `SELECT o.order_id AS order_id,
	to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
	c.name AS customer, p.name AS product, i.product_id AS product_id,
	i.quantity, i.unit_price::float8 AS unit_price,
	(i.quantity * i.unit_price)::float8 AS line_total
FROM public.orders o
JOIN public.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
JOIN public.customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
JOIN public.products p ON p.org_id = o.org_id AND p.product_id = i.product_id
WHERE o.org_id = $1
	AND ($2::date IS NULL OR o.order_date >= $2)
	AND ($3::date IS NULL OR o.order_date <= $3)
	AND ($4::text IS NULL OR strpos(lower(c.name), lower($4)) > 0)
	AND ($5::text IS NULL OR strpos(lower(p.name), lower($5)) > 0)
	AND ($6::date IS NULL OR (o.order_date, o.order_id, i.product_id) < ($6, $7, $8))
ORDER BY o.order_date DESC, o.order_id DESC, i.product_id DESC
LIMIT $9`;

export const COMPARISONS = {
	customer_cities: {
		explanation:
			"The flat table repeats the city on every row, so one customer can show two cities. The customers table stores one city per customer.",
		flat: `SELECT customer_name AS customer, string_agg(DISTINCT customer_city, ' | ' ORDER BY customer_city) AS cities
			FROM staging.flat_sales WHERE org_id = $1
			GROUP BY customer_name HAVING count(DISTINCT customer_city) > 1 ORDER BY 1`,
		normalized: `SELECT c.name AS customer, c.city AS cities FROM public.customers c
			WHERE c.org_id = $1 AND c.email IN (
				SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
				GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1)
			ORDER BY 1`,
	},
	product_revenue: {
		explanation:
			"Flat rows that hold several products in one cell show up as fake products, so real products are under-counted.",
		flat: `SELECT product_name AS product,
				sum(CASE WHEN unit_price NOT LIKE '%,%' THEN unit_price::numeric * quantity::int END)::float8 AS revenue
			FROM staging.flat_sales WHERE org_id = $1 GROUP BY product_name ORDER BY revenue DESC NULLS FIRST, product LIMIT 16`,
		normalized: `SELECT p.name AS product, sum(i.quantity * i.unit_price)::float8 AS revenue
			FROM public.order_items i
			JOIN public.products p ON p.org_id = i.org_id AND p.product_id = i.product_id
			WHERE i.org_id = $1 GROUP BY p.product_id, p.name ORDER BY revenue DESC, product`,
	},
	category_list: {
		explanation: "Lists packed into one cell look like extra categories in the flat table.",
		flat: `SELECT DISTINCT category FROM staging.flat_sales WHERE org_id = $1 ORDER BY 1`,
		normalized: `SELECT name AS category FROM public.categories WHERE org_id = $1 ORDER BY 1`,
	},
} as const;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];
