DO $role$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'learn_mcp_step06_connector') THEN
		CREATE ROLE learn_mcp_step06_connector
			LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOSUPERUSER NOINHERIT;
	ELSE
		ALTER ROLE learn_mcp_step06_connector
			LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOSUPERUSER NOINHERIT;
	END IF;
END
$role$;

DO $grant$
BEGIN
	EXECUTE format('GRANT CONNECT ON DATABASE %I TO learn_mcp_step06_connector', current_database());
END
$grant$;

REVOKE CREATE ON SCHEMA public, staging, nf1, nf2 FROM learn_mcp_step06_connector;

GRANT USAGE ON SCHEMA public, staging, nf1, nf2 TO learn_mcp_step06_connector;

GRANT SELECT, INSERT, UPDATE, DELETE ON
	public.customers,
	public.categories,
	public.products,
	public.orders,
	public.order_items,
	staging.flat_sales,
	nf1.order_lines,
	nf2.orders,
	nf2.products,
	nf2.order_items
TO learn_mcp_step06_connector;
