import { env } from "cloudflare:workers";
import { type McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db.ts";
import {
	createEnvelope,
	parseEnvelope,
	resolveTenantContext,
	tenantKey,
	type TenantContext,
	type TenantEnvelope,
} from "./tenant.ts";
import {
	getUserStateStub,
	type EventDeliveryMode,
	type EventTypeName,
	type UserEventSubscription,
} from "./user-state.ts";

export const EVENT_TYPES = ["order.created", "sales.threshold_reached"] as const;
export const DEFAULT_MONTHLY_THRESHOLD_PKR = 500_000;

/**
 * `order.created`: small, actionable payload emitted after an order commits.
 * Carries IDs, total, and customer name — never full customer PII.
 */
export interface OrderCreatedPayload {
	orderId: number;
	orderDate: string;
	total: number;
	customerName: string;
	itemCount: number;
}

/**
 * `sales.threshold_reached`: emitted when a company's monthly sales cross the
 * configured threshold. Deduplicated per month in each subscriber's UserState DO.
 */
export interface SalesThresholdReachedPayload {
	month: string;
	total: number;
	threshold: number;
}

export interface OutboxEventRecord {
	eventId: string;
	eventType: EventTypeName;
	payload: Record<string, unknown>;
	createdAt: string;
}

export interface EventQueueMessage {
	envelope: TenantEnvelope;
	eventId: string;
	eventType: EventTypeName;
	payload: Record<string, unknown>;
	createdAt: string;
}

const SUBSCRIBERS_KV_SUFFIX = "event_subscribers";
const THRESHOLD_KV_SUFFIX = "monthly_sales_threshold";

function isPrivateOrLocalHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (
		host === "localhost" ||
		host === "0.0.0.0" ||
		host === "::" ||
		host === "::1" ||
		host.endsWith(".localhost") ||
		host.endsWith(".local") ||
		host.endsWith(".internal")
	) {
		return true;
	}
	// IPv4 private / loopback / link-local ranges
	const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (ipv4) {
		const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
		if (
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168)
		) {
			return true;
		}
	}
	// IPv6 ULA (fc00::/7) and link-local (fe80::/10)
	if (/^(fc|fd|fe[89ab])[0-9a-f]{0,2}:/i.test(host)) {
		return true;
	}
	return false;
}

/**
 * Validates a webhook URL before saving or calling it: HTTPS only, no credentials
 * in the URL, and no loopback/private/local hostnames (SSRF defense).
 */
export function validateWebhookUrl(rawUrl: string): URL {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error("Invalid webhook URL.");
	}
	if (parsed.protocol !== "https:") {
		throw new Error("Webhook URL must use HTTPS.");
	}
	if (parsed.username || parsed.password) {
		throw new Error("Webhook URL must not include credentials.");
	}
	if (!parsed.hostname || isPrivateOrLocalHost(parsed.hostname)) {
		throw new Error("Webhook URL cannot target localhost or private/internal networks.");
	}
	return parsed;
}

async function signWebhookPayload(secret: string, body: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
	return Array.from(new Uint8Array(sig))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("");
}

export async function getMonthlySalesThreshold(tenant: TenantContext): Promise<number> {
	const kv = (env as unknown as { SETTINGS_KV?: KVNamespace }).SETTINGS_KV;
	if (!kv) return DEFAULT_MONTHLY_THRESHOLD_PKR;
	const raw = await kv.get(tenantKey(tenant, THRESHOLD_KV_SUFFIX));
	const parsed = raw ? Number(raw) : NaN;
	return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MONTHLY_THRESHOLD_PKR;
}

export async function setMonthlySalesThreshold(
	tenant: TenantContext,
	threshold: number,
): Promise<number> {
	const kv = (env as unknown as { SETTINGS_KV?: KVNamespace }).SETTINGS_KV;
	if (kv) {
		await kv.put(tenantKey(tenant, THRESHOLD_KV_SUFFIX), String(threshold));
	}
	return threshold;
}

async function addCompanySubscriber(tenant: TenantContext): Promise<void> {
	const kv = (env as unknown as { SETTINGS_KV?: KVNamespace }).SETTINGS_KV;
	if (!kv) return;
	const key = tenantKey(tenant, SUBSCRIBERS_KV_SUFFIX);
	const existing = (await kv.get<string[]>(key, "json")) ?? [];
	if (!existing.includes(tenant.userId)) {
		await kv.put(key, JSON.stringify([...existing, tenant.userId]));
	}
}

export async function subscribeUserToEvents(
	tenant: TenantContext,
	input: {
		eventTypes: EventTypeName[];
		mode: EventDeliveryMode;
		webhookUrl?: string;
		webhookSecret?: string;
	},
): Promise<UserEventSubscription> {
	let validatedUrl: string | undefined;
	if (input.mode === "webhook") {
		if (!input.webhookUrl) {
			throw new Error("webhookUrl is required when mode is 'webhook'.");
		}
		validatedUrl = validateWebhookUrl(input.webhookUrl).toString();
	}

	const sub: UserEventSubscription = {
		subscriptionId: `sub_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`,
		eventTypes: Array.from(new Set(input.eventTypes)),
		mode: input.mode,
		...(validatedUrl ? { webhookUrl: validatedUrl } : {}),
		...(input.webhookSecret ? { webhookSecret: input.webhookSecret } : {}),
		createdAt: new Date().toISOString(),
	};

	const stub = getUserStateStub(tenant);
	await stub.addEventSubscription(sub);
	await addCompanySubscriber(tenant);
	return {
		...sub,
		...(sub.webhookSecret ? { webhookSecret: "[redacted]" } : {}),
	};
}

export async function enqueueOutboxEvents(
	tenant: TenantContext,
	events: OutboxEventRecord[],
): Promise<void> {
	if (events.length === 0) return;
	const queue = (env as unknown as { EVENTS_QUEUE?: Queue<EventQueueMessage> }).EVENTS_QUEUE;
	if (!queue) return;

	for (const ev of events) {
		await queue.send({
			envelope: createEnvelope(tenant, ev.eventId),
			eventId: ev.eventId,
			eventType: ev.eventType,
			payload: ev.payload,
			createdAt: ev.createdAt,
		});
	}
}

async function resolveOrgAdminContext(
	authDb: D1Database,
	orgId: string,
): Promise<TenantContext | null> {
	const row = await authDb
		.prepare(
			`SELECT o.id AS orgId, o.name AS orgName, COALESCE(t.tier, 'shared') AS tier, t.db_binding AS dbBinding
			 FROM organization o
			 LEFT JOIN tenants t ON t.org_id = o.id
			 WHERE o.id = ?
			 LIMIT 1`,
		)
		.bind(orgId)
		.first<{
			orgId: string;
			orgName: string;
			tier: "shared" | "enterprise";
			dbBinding: string | null;
		}>();
	if (!row) return null;
	return {
		userId: "system",
		orgId: row.orgId,
		orgName: row.orgName,
		role: "admin",
		tier: row.tier,
		dbBinding: row.dbBinding,
	};
}

export async function handleEventsQueueBatch(
	batch: MessageBatch<EventQueueMessage>,
	authDb: D1Database,
	settingsKv?: KVNamespace,
): Promise<void> {
	const isDlq = batch.queue.endsWith("-dlq");

	for (const message of batch.messages) {
		const envelope = parseEnvelope(message.body.envelope);
		const orgCtx = await resolveOrgAdminContext(authDb, envelope.orgId);
		if (!orgCtx) {
			message.ack();
			continue;
		}

		if (isDlq) {
			await forTenant(orgCtx, async (query) => {
				await query(
					`UPDATE public.event_outbox
					 SET status = 'failed'
					 WHERE org_id = $1 AND event_id = $2`,
					[envelope.orgId, message.body.eventId],
				);
			});
			message.ack();
			continue;
		}

		const kv = settingsKv ?? (env as unknown as { SETTINGS_KV?: KVNamespace }).SETTINGS_KV;
		const subKey = tenantKey(orgCtx, SUBSCRIBERS_KV_SUFFIX);
		const subscriberIds = kv ? ((await kv.get<string[]>(subKey, "json")) ?? []) : [];
		const activeSubscribers: string[] = [];

		for (const userId of subscriberIds) {
			// Re-check membership in D1 at delivery time; drop removed members.
			const memberCtx = await resolveTenantContext(authDb, userId, envelope.orgId);
			const stub = getUserStateStub({ orgId: envelope.orgId, userId });
			if (!memberCtx) {
				await stub.clearEventSubscriptions();
				continue;
			}
			activeSubscribers.push(userId);

			const subs = await stub.listEventSubscriptions();
			const matching = subs.filter((s) => s.eventTypes.includes(message.body.eventType));
			if (matching.length === 0) continue;

			if (message.body.eventType === "sales.threshold_reached") {
				const month = String(message.body.payload.month ?? "");
				if (month && !(await stub.claimThresholdMonth(month))) {
					continue;
				}
			}

			const delivered = await stub.recordEventDelivery({
				eventId: message.body.eventId,
				eventType: message.body.eventType,
				orgId: envelope.orgId,
				payload: message.body.payload,
				createdAt: message.body.createdAt,
				deliveredAt: new Date().toISOString(),
			});
			if (!delivered) {
				// Duplicate queue delivery ignored.
				continue;
			}

			for (const sub of matching) {
				if (sub.mode === "webhook" && sub.webhookUrl) {
					const targetUrl = validateWebhookUrl(sub.webhookUrl).toString();
					const body = JSON.stringify({
						eventId: message.body.eventId,
						eventType: message.body.eventType,
						orgId: envelope.orgId,
						createdAt: message.body.createdAt,
						payload: message.body.payload,
					});
					const headers: Record<string, string> = {
						"Content-Type": "application/json",
					};
					if (sub.webhookSecret) {
						headers["X-Stockroom-Signature"] = await signWebhookPayload(
							sub.webhookSecret,
							body,
						);
					}
					await fetch(targetUrl, {
						method: "POST",
						headers,
						body,
						redirect: "manual",
					});
				}
			}
		}

		if (kv && activeSubscribers.length !== subscriberIds.length) {
			await kv.put(subKey, JSON.stringify(activeSubscribers));
		}

		await forTenant(orgCtx, async (query) => {
			await query(
				`UPDATE public.event_outbox
				 SET status = 'dispatched',
				     dispatched_at = now()
				 WHERE org_id = $1 AND event_id = $2`,
				[envelope.orgId, message.body.eventId],
			);
		});

		message.ack();
	}
}

export interface RecentEventItem {
	eventId: string;
	eventType: EventTypeName;
	status: string;
	payload: Record<string, unknown>;
	createdAt: string;
	suggestedAction: string;
}

export async function listRecentEvents(
	tenant: TenantContext,
	opts: { eventType?: EventTypeName; limit?: number } = {},
): Promise<RecentEventItem[]> {
	const limit = Math.max(1, Math.min(50, opts.limit ?? 20));
	const rows = await forTenant(
		tenant,
		(query) =>
			opts.eventType
				? query<{
						event_id: string;
						event_type: EventTypeName;
						status: string;
						payload_json: Record<string, unknown>;
						created_at: string;
					}>(
						`SELECT event_id, event_type, status, payload_json,
						        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
						 FROM public.event_outbox
						 WHERE org_id = $1 AND event_type = $2
						 ORDER BY created_at DESC
						 LIMIT $3`,
						[tenant.orgId, opts.eventType, limit],
					)
				: query<{
						event_id: string;
						event_type: EventTypeName;
						status: string;
						payload_json: Record<string, unknown>;
						created_at: string;
					}>(
						`SELECT event_id, event_type, status, payload_json,
						        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
						 FROM public.event_outbox
						 WHERE org_id = $1
						 ORDER BY created_at DESC
						 LIMIT $2`,
						[tenant.orgId, limit],
					),
		{ readOnly: true },
	);

	return rows.map((row) => ({
		eventId: row.event_id,
		eventType: row.event_type,
		status: row.status,
		payload: row.payload_json,
		createdAt: row.created_at,
		suggestedAction:
			row.event_type === "sales.threshold_reached"
				? "Call generate_sales_report to build a full report task or get_sales_summary to inspect the monthly chart."
				: "Call list_orders or get_sales_summary to review updated order activity.",
	}));
}

export function registerEventHandlers(server: McpServer, tenant: TenantContext): void {
	const rawServer = server.server;

	rawServer.setRequestHandler(
		"events/subscribe",
		{
			params: z.object({
				eventTypes: z.array(z.enum(EVENT_TYPES)).min(1),
				mode: z.enum(["poll", "push", "webhook"]).default("poll"),
				webhookUrl: z.string().url().optional(),
				webhookSecret: z.string().min(8).max(128).optional(),
			}),
		},
		async (params) => {
			try {
				const subscription = await subscribeUserToEvents(tenant, params);
				return { subscription };
			} catch (error) {
				throw new ProtocolError(
					ProtocolErrorCode.InvalidParams,
					error instanceof Error ? error.message : "Could not subscribe to events.",
				);
			}
		},
	);

	rawServer.setRequestHandler(
		"events/unsubscribe",
		{ params: z.object({ subscriptionId: z.string().min(1) }) },
		async ({ subscriptionId }) => {
			const removed = await getUserStateStub(tenant).removeEventSubscription(subscriptionId);
			if (!removed) {
				throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Subscription not found.");
			}
			return { unsubscribed: true, subscriptionId };
		},
	);

	rawServer.setRequestHandler(
		"events/list",
		{
			params: z
				.object({
					eventType: z.enum(EVENT_TYPES).optional(),
					limit: z.number().int().min(1).max(50).default(20),
				})
				.optional(),
		},
		async (params) => {
			const events = await listRecentEvents(tenant, params ?? {});
			return { events };
		},
	);
}
