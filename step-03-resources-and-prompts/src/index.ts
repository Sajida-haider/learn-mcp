import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// Created once at module scope; invokes createServer() per request so no request state is shared.
// The handler's notify controls emit resource list-changed events to open subscriptions/listen streams on this handler.
export const handler = createMcpHandler(() =>
	createServer({
		onNotesChanged: () => {
			handler.notify.resourcesChanged();
		},
	}),
);

export default {
	fetch(request, env, ctx): Promise<Response> {
		return handler(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
