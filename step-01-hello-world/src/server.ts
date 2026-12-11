import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const GreetInputSchema = z.object({
	name: z.string().trim().min(1).describe("The name of the person to greet."),
});

const GreetOutputSchema = z.object({
	greeting: z.string().describe("A friendly greeting message."),
});

const GetTimeInputSchema = z.object({
	timezone: z
		.string()
		.trim()
		.min(1)
		.optional()
		.describe(
			"Optional IANA timezone identifier (for example 'Asia/Karachi', 'Europe/London', or 'UTC'). Defaults to 'UTC' when omitted.",
		),
});

const GetTimeOutputSchema = z.object({
	timezone: z.string().describe("The IANA timezone used to format the time."),
	iso: z.string().describe("Current UTC timestamp in ISO-8601 format."),
	formatted: z.string().describe("Current date and time formatted in the chosen timezone."),
});

function formatTimeInTimezone(now: Date, timezone: string): string {
	return new Intl.DateTimeFormat("en-US", {
		timeZone: timezone,
		dateStyle: "full",
		timeStyle: "long",
	}).format(now);
}

/**
 * Builds a fresh stateless McpServer instance for a single MCP request.
 */
export function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-01",
		version: "1.0.0",
	});

	server.registerTool(
		"greet",
		{
			title: "Greet User",
			description:
				"Return a friendly greeting for the given name. Use this when the user asks to be greeted or wants to say hello to someone.",
			inputSchema: GreetInputSchema,
			outputSchema: GreetOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ name }) => {
			const structuredContent: z.infer<typeof GreetOutputSchema> = {
				greeting: `Hello, ${name}! Welcome to Stockroom's MCP server.`,
			};
			return {
				content: [{ type: "text", text: structuredContent.greeting }],
				structuredContent,
			};
		},
	);

	server.registerTool(
		"get_time",
		{
			title: "Get Current Time",
			description:
				"Return the current date and time, optionally formatted in an IANA timezone such as 'Asia/Karachi' or 'America/New_York'. Use this for time or clock questions.",
			inputSchema: GetTimeInputSchema,
			outputSchema: GetTimeOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ timezone }) => {
			const targetTimezone = timezone ?? "UTC";
			const now = new Date();

			try {
				const formatted = formatTimeInTimezone(now, targetTimezone);
				const structuredContent: z.infer<typeof GetTimeOutputSchema> = {
					timezone: targetTimezone,
					iso: now.toISOString(),
					formatted,
				};
				return {
					content: [
						{
							type: "text",
							text: `Current time in ${targetTimezone}: ${formatted} (${structuredContent.iso})`,
						},
					],
					structuredContent,
				};
			} catch {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: `Invalid IANA timezone '${targetTimezone}'. Try a standard identifier such as 'UTC', 'Asia/Karachi', or 'America/New_York'.`,
						},
					],
				};
			}
		},
	);

	return server;
}
