# Production Release Checklist (`learn-mcp-step-19`)

## 1. Pre-Release Gate
- [ ] All checks pass in CI (`npm run build:widgets`, `npm run typecheck`, `npm run check:queries`, `bash scripts/check-architecture.sh`, `npx vp test test/tenancy/unit.test.ts`).
- [ ] Backward-compatible Neon migrations applied first (`npm run migrate:all`) before deploying Worker code (expand -> deploy -> contract).
- [ ] Staging deploy (`npm run deploy:staging`) and cross-tenant/eval checks pass.
- [ ] Secrets (`BETTER_AUTH_SECRET`, `DATABASE_URL`, `PROD_DATABASE_URL`, `TEST_DATABASE_URL`) are set per environment via `cf workers secrets update`, never committed.

## 2. Release & Gradual Rollout
- [ ] Build once in CI (`npm run build`) and deploy that artifact (`npx cf deploy --prebuilt --mode production`).
- [ ] Record the new Cloudflare Version ID and update changelog / `NOTES.md`.
- [ ] Run production smoke test on `/mcp` (`/.well-known/oauth-protected-resource` returns `200`, `tools/list` + one read call).

## 3. Post-Release Monitoring (First 60 Minutes)
- [ ] Stream live structured logs: `npx cf observability tail` (check for `outcome: "error"` or unexpected `401`/`403` spikes).
- [ ] Query telemetry & traces: `npx cf o11y telemetry query` (check `db.transaction` span latency and `5xx` rate).
- [ ] Check DLQ depth (`learn-mcp-step-19-order-imports-dlq`, `learn-mcp-step-19-events-dlq`).

## 4. Rollback Procedure
- [ ] If error rate rises or a critical tool breaks, immediately roll back to the previous known-good version:
  ```bash
  npx cf workers deployments list
  npx cf rollback --version-id <previous-version-id>
  ```
- [ ] Verify `/mcp` smoke test passes on the rolled-back version before investigating the fix on a branch.
