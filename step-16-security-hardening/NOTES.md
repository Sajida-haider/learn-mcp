# Step 16 Notes

Live URL: https://learn-mcp-step-16.sajidahaider889.workers.dev/mcp

## What is in place

- **Threat Model ([SECURITY.md](SECURITY.md))**:
  - Documents assets, attackers, entry points, top 7 ranked risks, cross-tenant attack mitigations, stale-authority checks in background work, secret rotation procedures, and the proving test for each risk.
- **Token Hardening ([src/security.ts](src/security.ts), [src/index.ts](src/index.ts))**:
  - `validateTokenClaims` enforces `sub`, `org_id`, `exp`, `iss`, and `aud` matching this server's `/mcp` resource URL on top of `requireMcpAuth`, rejecting tokens minted for another audience or issuer with HTTP `401`. User tokens are never passed downstream.
- **Sealed Confirmation State & Destructive Tool (`cancel_order`) ([src/security.ts](src/security.ts), [src/server.ts](src/server.ts))**:
  - `cancel_order` (`destructiveHint: true`) uses an `input_required` two-call confirmation flow with `sealConfirmationState` / `verifyConfirmationState` (HMAC-SHA256 bound to `orgId`, `userId`, `tool`, `argsHash`, and a 5-minute expiry) plus typed `confirmText` (`"CANCEL #<orderId>"`). Missing, tampered, expired, wrong-argument, or cross-user/cross-company tokens are refused.
- **Untrusted Data & Audit Log ([src/security.ts](src/security.ts), [db/migrations/013_audit_log.sql](db/migrations/013_audit_log.sql), [src/server.ts](src/server.ts))**:
  - `UNTRUSTED_DATA_NOTICE` marks outsider-written data fields as untrusted; `escapeHtml` escapes HTML in non-JSX contexts while React widgets auto-escape JSX.
  - `recordAuditLog` persists audit entries to `public.audit_logs` (with forced RLS) and emits structured JSON logs without secrets or PII; `list_audit_logs` (admin-only) exposes recent audit entries.
- **Tests & Validation ([test/tenancy/tenancy.test.ts](test/tenancy/tenancy.test.ts))**:
  - `npm run build:widgets`, `npm run typecheck`, `npm run check:queries`, `npm run migrate:all` (`013_audit_log.sql` applied to `PROD_DATABASE_URL`), and `npx vp test test/tenancy/tenancy.test.ts -t "security:"` (**3/3** passed; 33 earlier tests skipped by `-t`) all passed.
- **Deployment**: Deployed `learn-mcp-step-16` to `https://learn-mcp-step-16.sajidahaider889.workers.dev` (Version ID `a0d598ab-a1ed-4eb5-9a22-78c52fe91326`) with `learn-mcp-step-16-order-imports`, `learn-mcp-step-16-events`, their DLQs, and `learn-mcp-step-16-sales-report`.

## Client Verification

- **Claude (`claude.png`)**: Connected to `Sajidahaider889 step16 MCP` (`https://learn-mcp-step-16.sajidahaider889.workers.dev/mcp`) as **Sajida Alpha**:
  - `create_order` saved Order `#1133` (`PKR 2,000`).
  - `cancel_order` without a token returned `input_required` (`CANCEL #1133` challenge); retrying with wrong text `CANCEL #9999` was refused (`confirmation text mismatch`, audited as `denied`); retrying with the valid sealed `confirmationToken` and `CANCEL #1133` succeeded (`cancelled: order removed`, audited as `ok`).
  - `find_products` for `"Oil"` returned `Cooking Oil 5L` (`PKR 2,810`) and `Ghee 1kg` (`PKR 840`), and `list_audit_logs` returned the audit trail (`cancel_order:challenge` `ok`, `cancel_order` `denied`, `cancel_order` `ok`) with no secrets or PII.
- **ChatGPT (`chatgpt.png`)**: Connected to `https://learn-mcp-step-16.sajidahaider889.workers.dev/mcp` as **Sajida Alpha**:
  - `create_order` saved Order `#1132` (`PKR 2,000`), and `cancel_order` generated the `cancel_order:challenge` (`aud_baf79d147ecf4fc9`, `outcome: ok`).
  - `find_products` for `"Oil"` returned `Cooking Oil 5L` and `Ghee 1kg` with `public.products` row citations, and `list_audit_logs` returned the audit entry (`2026-12-31 08:36:59 UTC`) with no secrets or PII.

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** I learned how to combine a formal MCP threat model (`SECURITY.md`) with concrete server controls: audience/issuer checks on tokens, HMAC-sealed `requestState` confirmations bound to `(orgId, userId, tool, argsHash, exp)`, untrusted-data notices, and a tenant-isolated audit log.
- **What was hard and how I got past it:** Aligning `validateTokenClaims` with Better Auth's local test issuer while still rejecting foreign audiences/issuers required normalizing `/api/auth` issuer suffixes and verifying both in unit/integration tests.
- **What I will learn next on my own:** Next, I will verify the hardened server and `cancel_order` confirmation flow in Claude and ChatGPT, then move on to Step 17 (`Testing, Evals and Observability`).
