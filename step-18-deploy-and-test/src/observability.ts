export interface ToolCallLog {
	type: "tool_call";
	traceId: string;
	orgId: string;
	userId: string;
	tool: string;
	durationMs: number;
	outcome: "ok" | "error";
	errorType?: string;
}

export interface SpanRecord {
	type: "span";
	traceId: string;
	spanId: string;
	name: string;
	durationMs: number;
	outcome: "ok" | "error";
	attributes?: Record<string, string | number | boolean>;
	errorType?: string;
}

export function createTraceId(): string {
	return crypto.randomUUID().replace(/-/g, "");
}

/**
 * Emits a structured JSON log for an MCP tool call without secrets or PII.
 */
export function logToolCall(entry: Omit<ToolCallLog, "type">): ToolCallLog {
	const record: ToolCallLog = {
		type: "tool_call",
		traceId: entry.traceId,
		orgId: entry.orgId,
		userId: entry.userId,
		tool: entry.tool,
		durationMs: Math.max(0, Math.round(entry.durationMs)),
		outcome: entry.outcome,
		...(entry.errorType ? { errorType: entry.errorType } : {}),
	};
	console.log(JSON.stringify(record));
	return record;
}

/**
 * Wraps an async operation (DB, queue, workflow) in a custom timing span and
 * emits a structured span log linked by traceId.
 */
export async function withSpan<T>(
	name: string,
	traceId: string,
	attributes: Record<string, string | number | boolean>,
	fn: () => Promise<T>,
): Promise<T> {
	const spanId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
	const startedAt = Date.now();
	try {
		const result = await fn();
		const span: SpanRecord = {
			type: "span",
			traceId,
			spanId,
			name,
			durationMs: Math.max(0, Date.now() - startedAt),
			outcome: "ok",
			attributes,
		};
		console.log(JSON.stringify(span));
		return result;
	} catch (error) {
		const span: SpanRecord = {
			type: "span",
			traceId,
			spanId,
			name,
			durationMs: Math.max(0, Date.now() - startedAt),
			outcome: "error",
			attributes,
			errorType: error instanceof Error ? error.name : "UnknownError",
		};
		console.log(JSON.stringify(span));
		throw error;
	}
}
