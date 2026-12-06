import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// createMcpHandler is created once at module level when the Worker starts.
// The factory builds a fresh McpServer and registers tools on every request,
// ensuring no shared state between concurrent requests (per the 2026-07-28 spec).
const handler = createMcpHandler(
  // factory: builds a new McpServer per request with tools registered
  async () => {
    const server = new McpServer({
      name: "learn-mcp-step-01",
      version: "1.0.0",
    });

    // Register the greet tool: takes a required name string, returns a friendly greeting
    server.registerTool("greet", {
      title: "Greet",
      description: "Returns a friendly greeting with the given name",
      inputSchema: {
        name: z.string().describe("The name to greet"),
      },
    }, async (input) => {
      return {
        content: [
          {
            type: "text",
            text: `Hello, ${input.name}! Welcome to Stockroom.`,
          },
        ],
      };
    });

    // Register the get_time tool: takes an optional IANA timezone, returns the current time
    server.registerTool("get_time", {
      title: "Get Time",
      description: "Returns the current time, optionally in the given timezone",
      inputSchema: {
        timezone: z
          .string()
          .optional()
          .describe("IANA timezone name, e.g. America/New_York"),
      },
    }, async (input) => {
      const date = new Date();
      const timezone = input.timezone || "UTC";
      const timeString = date.toLocaleTimeString("en-US", { timeZone: timezone });
      return {
        content: [
          {
            type: "text",
            text: `The current time in ${timezone} is ${timeString}.`,
          },
        ],
      };
    });

    return server;
  },
);

// The fetch handler — this is the only entry point Cloudflare calls
// Export as an object with fetch method (modules format) for Cloudflare Workers and Vitest
export default {
  fetch: handler.fetch.bind(handler),
};