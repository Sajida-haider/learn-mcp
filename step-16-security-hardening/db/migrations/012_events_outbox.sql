-- Transactional outbox for MCP Events (step 15).
CREATE TABLE IF NOT EXISTS public.event_outbox (
	org_id text NOT NULL,
	event_id text NOT NULL,
	event_type text NOT NULL,
	payload_json jsonb NOT NULL,
	status text NOT NULL DEFAULT 'pending',
	created_at timestamptz NOT NULL DEFAULT now(),
	dispatched_at timestamptz,
	PRIMARY KEY (org_id, event_id)
);

ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_outbox FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.event_outbox;
CREATE POLICY tenant_isolation ON public.event_outbox
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_outbox TO learn_mcp_step06_connector;
