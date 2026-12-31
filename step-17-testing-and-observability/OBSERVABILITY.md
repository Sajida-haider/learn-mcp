# Observability Guide (`learn-mcp-step-17`)

## Where to look when something breaks

1. **Live Workers Logs (`npx cf observability tail`)**
   - Stream structured JSON logs (`type: "tool_call"`, `type: "span"`, `type: "audit"`) for `learn-mcp-step-17`.
   - Filter by `orgId`, `userId`, `traceId`, `tool`, or `outcome: "error"` — never contains secrets, tokens, or customer PII.

2. **Workers Telemetry & Traces (`npx cf o11y telemetry query`)**
   - `cloudflare.config.ts` enables `observability.logs` and `observability.traces` with `headSamplingRate: 1`.
   - Use `traceId` to correlate an `/mcp` request with its Neon (`db.*`), Queue (`queue.*`), and Workflow (`workflow.*`) spans.

3. **Cloudflare Dashboard Metrics**
   - **Workers & Pages -> `learn-mcp-step-17` -> Metrics**: request count, error rate (`5xx` / uncaught exceptions), CPU time, and duration percentiles (`p50`, `p99`).
   - **Queues**: check `learn-mcp-step-17-order-imports-dlq` and `learn-mcp-step-17-events-dlq` depth if background jobs or event deliveries stop progressing.
   - **Workflows**: inspect `learn-mcp-step-17-sales-report` instances for stuck `waitForEvent` or errored steps.

4. **Database Audit Trail (`list_audit_logs`)**
   - Company admins can call `list_audit_logs` over MCP to inspect recent tool outcomes (`ok`, `denied`, `error`) and durations from `public.audit_logs`.
