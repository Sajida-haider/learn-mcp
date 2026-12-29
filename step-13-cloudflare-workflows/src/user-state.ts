import { DurableObject, env } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant.ts";

export interface DraftOrderItem {
	productId: number;
	quantity: number;
}

export interface DraftOrder {
	customerId: number | null;
	orderDate: string | null;
	items: DraftOrderItem[];
	updatedAt: string;
}

export interface RateLimitResult {
	allowed: boolean;
	count: number;
	limit: number;
	remaining: number;
	retryAfterSeconds: number;
}

const DRAFT_KEY = "draft";
const RATE_LIMIT_KEY = "writeTimestamps";
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const WRITE_RATE_LIMIT = 20;
export const WRITE_RATE_WINDOW_MS = 60_000;

const SAFE_USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Builds the Durable Object name for a single signed-in user inside one company:
 * `org:<orgId>:user:<userId>`. Naming from the verified tenant context ensures
 * two users with the same userId in different companies never share an object.
 */
export function userStateObjectName(tenant: Pick<TenantContext, "orgId" | "userId">): string {
	const orgPrefix = tenantObjectName(tenant);
	if (typeof tenant.userId !== "string" || !SAFE_USER_ID.test(tenant.userId)) {
		throw new Error("Invalid user ID.");
	}
	return `${orgPrefix}:user:${tenant.userId}`;
}

export function getUserStateStub(tenant: Pick<TenantContext, "orgId" | "userId">) {
	const name = userStateObjectName(tenant);
	const namespace = (env as unknown as { USER_STATE: DurableObjectNamespace<UserState> })
		.USER_STATE;
	return namespace.get(namespace.idFromName(name));
}

export class RateLimitError extends Error {
	constructor(retryAfterSeconds: number) {
		super(
			`Rate limit exceeded: at most ${WRITE_RATE_LIMIT} write-tool calls per minute are allowed. Please wait ${retryAfterSeconds} second(s) and do not retry before then.`,
		);
		this.name = "RateLimitError";
	}
}

export async function enforceWriteRateLimit(
	tenant: Pick<TenantContext, "orgId" | "userId">,
): Promise<void> {
	const stub = getUserStateStub(tenant);
	const result = await stub.checkAndConsumeWriteLimit(WRITE_RATE_LIMIT, WRITE_RATE_WINDOW_MS);
	if (!result.allowed) {
		throw new RateLimitError(result.retryAfterSeconds);
	}
}

export class UserState extends DurableObject {
	async addToDraft(input: {
		customerId?: number;
		orderDate?: string;
		productId: number;
		quantity: number;
	}): Promise<DraftOrder> {
		const existing = (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) ?? {
			customerId: null,
			orderDate: null,
			items: [],
			updatedAt: new Date().toISOString(),
		};

		const items = existing.items.map((item) => ({ ...item }));
		const idx = items.findIndex((item) => item.productId === input.productId);
		if (idx >= 0) {
			const nextQty = items[idx]!.quantity + input.quantity;
			if (nextQty > 1000) {
				throw new Error("Quantity for a single product cannot exceed 1000.");
			}
			items[idx]!.quantity = nextQty;
		} else {
			if (items.length >= 20) {
				throw new Error("A draft order can contain at most 20 distinct products.");
			}
			items.push({ productId: input.productId, quantity: input.quantity });
		}

		const next: DraftOrder = {
			customerId: input.customerId ?? existing.customerId,
			orderDate: input.orderDate ?? existing.orderDate,
			items,
			updatedAt: new Date().toISOString(),
		};

		await this.ctx.storage.put(DRAFT_KEY, next);
		await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
		return next;
	}

	async viewDraft(): Promise<DraftOrder | null> {
		return (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) ?? null;
	}

	async clearDraft(): Promise<void> {
		await this.ctx.storage.delete(DRAFT_KEY);
		await this.ctx.storage.deleteAlarm();
	}

	async checkAndConsumeWriteLimit(
		limit: number = WRITE_RATE_LIMIT,
		windowMs: number = WRITE_RATE_WINDOW_MS,
	): Promise<RateLimitResult> {
		const now = Date.now();
		const cutoff = now - windowMs;
		const stored = (await this.ctx.storage.get<number[]>(RATE_LIMIT_KEY)) ?? [];
		const recent = stored.filter((ts) => ts > cutoff);

		if (recent.length >= limit) {
			const oldest = recent[0]!;
			const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
			return {
				allowed: false,
				count: recent.length,
				limit,
				remaining: 0,
				retryAfterSeconds,
			};
		}

		const next = [...recent, now];
		await this.ctx.storage.put(RATE_LIMIT_KEY, next);
		return {
			allowed: true,
			count: next.length,
			limit,
			remaining: limit - next.length,
			retryAfterSeconds: 0,
		};
	}

	async alarm(): Promise<void> {
		await this.ctx.storage.delete(DRAFT_KEY);
	}
}
