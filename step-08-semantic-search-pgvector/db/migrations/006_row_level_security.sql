-- Every table that carries company data gets the same lock: the owner is held to
-- the policies too, and one public policy applies to every role.
DO $rls$
DECLARE
	t text;
BEGIN
	FOREACH t IN ARRAY ARRAY[
		'staging.flat_sales',
		'nf1.order_lines',
		'nf2.orders',
		'nf2.products',
		'nf2.order_items',
		'public.customers',
		'public.categories',
		'public.products',
		'public.orders',
		'public.order_items'
	] LOOP
		EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
		EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
		EXECUTE format(
			'CREATE POLICY tenant_isolation ON %s FOR ALL TO PUBLIC '
			'USING (org_id = current_setting(''app.tenant_id'', true)) '
			'WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
			t
		);
		EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, learn_mcp_step06_connector', t);
	END LOOP;
END
$rls$;
