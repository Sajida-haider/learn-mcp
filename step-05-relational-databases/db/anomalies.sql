-- Run on your dev branch (Neon SQL Editor), one block at a time. Each ends with ROLLBACK, so nothing is saved.

-- 1) Update anomaly: move one row only, and the customer now has several cities.
BEGIN;
UPDATE staging.flat_sales SET customer_city = 'Multan'
WHERE ctid = (SELECT ctid FROM staging.flat_sales WHERE customer_email = 'orders@lahoremart.pk' LIMIT 1);
SELECT DISTINCT customer_city FROM staging.flat_sales WHERE customer_email = 'orders@lahoremart.pk';
ROLLBACK;

-- 2) Insert anomaly: a new product cannot be added until someone orders it (this fails with NOT NULL).
BEGIN;
INSERT INTO staging.flat_sales (org_id, product_name, category, unit_price, quantity)
VALUES ('demo', 'Rock Salt 1kg', 'Spices', '150', '0');
ROLLBACK;

-- 3) Delete anomaly: deleting Gwadar Imports' orders also erases that the customer ever existed.
BEGIN;
DELETE FROM staging.flat_sales WHERE customer_email = 'contact@gwadarimports.pk';
SELECT count(*) AS rows_left_for_gwadar FROM staging.flat_sales WHERE customer_email = 'contact@gwadarimports.pk';
ROLLBACK;
