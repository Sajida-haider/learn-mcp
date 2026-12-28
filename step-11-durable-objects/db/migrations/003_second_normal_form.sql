-- 2NF: every column must depend on the WHOLE key (org_id, order_no, product_name).
-- order_date and customer_* depend only on the order; category depends only on the product.
CREATE SCHEMA nf2;

CREATE TABLE nf2.orders (
	org_id         text NOT NULL,
	order_no       integer NOT NULL,
	order_date     date NOT NULL,
	customer_name  text NOT NULL,
	customer_email text NOT NULL,
	customer_city  text NOT NULL,
	PRIMARY KEY (org_id, order_no)
);

CREATE TABLE nf2.products (
	org_id       text NOT NULL,
	product_name text NOT NULL,
	category     text NOT NULL,
	list_price   numeric(10,2) NOT NULL CHECK (list_price >= 0),
	PRIMARY KEY (org_id, product_name)
);

CREATE TABLE nf2.order_items (
	org_id       text NOT NULL,
	order_no     integer NOT NULL,
	product_name text NOT NULL,
	quantity     integer NOT NULL CHECK (quantity > 0),
	unit_price   numeric(10,2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_no, product_name),
	FOREIGN KEY (org_id, order_no) REFERENCES nf2.orders (org_id, order_no),
	FOREIGN KEY (org_id, product_name) REFERENCES nf2.products (org_id, product_name)
);

DO $normalize$
DECLARE
	company record;
BEGIN
	FOR company IN SELECT DISTINCT org_id FROM nf1.order_lines LOOP
		PERFORM set_config('app.tenant_id', company.org_id, true);

		INSERT INTO nf2.orders
		SELECT DISTINCT org_id, order_no, order_date, customer_name, customer_email, customer_city
		FROM nf1.order_lines WHERE org_id = company.org_id;

		-- The catalog price is the most recent price each product was sold at.
		INSERT INTO nf2.products
		SELECT DISTINCT ON (org_id, product_name) org_id, product_name, category, unit_price
		FROM nf1.order_lines WHERE org_id = company.org_id
		ORDER BY org_id, product_name, order_date DESC, order_no DESC;

		INSERT INTO nf2.order_items
		SELECT org_id, order_no, product_name, quantity, unit_price
		FROM nf1.order_lines WHERE org_id = company.org_id;
	END LOOP;
END
$normalize$;
