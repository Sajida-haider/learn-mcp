-- 1NF: one value per cell. product_name, category, unit_price and quantity
-- held comma-separated lists on some rows, so each item becomes its own row.
CREATE SCHEMA nf1;

CREATE TABLE nf1.order_lines (
	org_id         text NOT NULL,
	order_no       integer NOT NULL,
	order_date     date NOT NULL,
	customer_name  text NOT NULL,
	customer_email text NOT NULL,
	customer_city  text NOT NULL,
	product_name   text NOT NULL,
	category       text NOT NULL,
	unit_price     numeric(10,2) NOT NULL CHECK (unit_price >= 0),
	quantity       integer NOT NULL CHECK (quantity > 0),
	PRIMARY KEY (org_id, order_no, product_name)
);

DO $normalize$
DECLARE
	company record;
BEGIN
	FOR company IN SELECT DISTINCT org_id FROM staging.flat_sales LOOP
		PERFORM set_config('app.tenant_id', company.org_id, true);
		INSERT INTO nf1.order_lines
		SELECT f.org_id, f.order_no, f.order_date, f.customer_name, f.customer_email, f.customer_city,
		       item.product_name, item.category, item.unit_price::numeric, item.quantity::integer
		FROM staging.flat_sales AS f
		CROSS JOIN LATERAL unnest(
			string_to_array(f.product_name, ', '),
			string_to_array(f.category, ', '),
			string_to_array(f.unit_price, ', '),
			string_to_array(f.quantity, ', ')
		) AS item(product_name, category, unit_price, quantity)
		WHERE f.org_id = company.org_id;
	END LOOP;
END
$normalize$;
