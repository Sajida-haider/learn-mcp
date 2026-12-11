import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server.ts";

// Created once at module scope; invokes createServer() per request so no request state is shared.
const handler = createMcpHandler(createServer);

export default {
	fetch(request, env, ctx): Promise<Response> {
		return handler(request, env, ctx);
	},
} satisfies ExportedHandler;
