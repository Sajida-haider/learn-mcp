-- 3NF: no column may depend on another non-key column.
-- In nf2.orders, customer_name and customer_city depend on customer_email, so customers get a table.
-- Categories get their own table so each category name is stored once.
-- order_items.unit_price is a copy KEPT ON PURPOSE: it is the price at the time of the sale
-- and must not change when products.list_price changes.

CREATE TABLE public.customers (
	org_id      text NOT NULL,
	customer_id integer NOT NULL,
	name        text NOT NULL,
	email       text NOT NULL,
	city        text NOT NULL,
	PRIMARY KEY (org_id, customer_id),
	UNIQUE (org_id, email)
);

CREATE TABLE public.categories (
	org_id      text NOT NULL,
	category_id integer NOT NULL,
	name        text NOT NULL,
	PRIMARY KEY (org_id, category_id),
	UNIQUE (org_id, name)
);

CREATE TABLE public.products (
	org_id      text NOT NULL,
	product_id  integer NOT NULL,
	category_id integer NOT NULL,
	name        text NOT NULL,
	list_price  numeric(10,2) NOT NULL CHECK (list_price >= 0),
	PRIMARY KEY (org_id, product_id),
	UNIQUE (org_id, name),
	FOREIGN KEY (org_id, category_id) REFERENCES public.categories (org_id, category_id)
);

CREATE TABLE public.orders (
	org_id      text NOT NULL,
	order_id    integer NOT NULL,
	customer_id integer NOT NULL,
	order_date  date NOT NULL,
	PRIMARY KEY (org_id, order_id),
	FOREIGN KEY (org_id, customer_id) REFERENCES public.customers (org_id, customer_id)
);

CREATE TABLE public.order_items (
	org_id     text NOT NULL,
	order_id   integer NOT NULL,
	product_id integer NOT NULL,
	quantity   integer NOT NULL CHECK (quantity > 0),
	unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),
	PRIMARY KEY (org_id, order_id, product_id),
	FOREIGN KEY (org_id, order_id) REFERENCES public.orders (org_id, order_id),
	FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, product_id)
);

-- A customer who appears with two cities keeps the city from their latest order.
INSERT INTO public.customers
SELECT org_id, row_number() OVER (PARTITION BY org_id ORDER BY customer_email), customer_name, customer_email, customer_city
FROM (
	SELECT DISTINCT ON (org_id, customer_email) org_id, customer_email, customer_name, customer_city
	FROM nf2.orders
	ORDER BY org_id, customer_email, order_date DESC, order_no DESC
) AS latest;

INSERT INTO public.categories
SELECT org_id, row_number() OVER (PARTITION BY org_id ORDER BY category), category
FROM (SELECT DISTINCT org_id, category FROM nf2.products) AS c;

INSERT INTO public.products
SELECT p.org_id, row_number() OVER (PARTITION BY p.org_id ORDER BY p.product_name), c.category_id, p.product_name, p.list_price
FROM nf2.products AS p
JOIN public.categories AS c ON c.org_id = p.org_id AND c.name = p.category;

INSERT INTO public.orders
SELECT o.org_id, o.order_no, c.customer_id, o.order_date
FROM nf2.orders AS o
JOIN public.customers AS c ON c.org_id = o.org_id AND c.email = o.customer_email;

INSERT INTO public.order_items
SELECT i.org_id, i.order_no, p.product_id, i.quantity, i.unit_price
FROM nf2.order_items AS i
JOIN public.products AS p ON p.org_id = i.org_id AND p.name = i.product_name;

CREATE INDEX orders_customer_idx ON public.orders (org_id, customer_id);
CREATE INDEX order_items_product_idx ON public.order_items (org_id, product_id);
