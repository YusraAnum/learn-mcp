import { describe, it, expect } from "vitest";
import { exports } from "cloudflare:workers";

// Test that the server keeps no state between requests.
// Sends 20 concurrent tools/call requests with different names to greet
// and checks that each response has its own name.

describe("MCP server statelessness", () => {
  it("should keep no state between concurrent requests", async () => {
    // Check that exports.default exists and has a fetch method
    expect(exports.default).toBeDefined();
    expect(typeof exports.default.fetch).toBe("function");

    const requests = Array.from({ length: 20 }, (_, i) => {
      const name = `User-${i + 1}`;
      return exports.default.fetch(new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json, text/event-stream",
          "Host": "localhost",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: i,
          method: "tools/call",
          params: {
            name: "greet",
            arguments: { name },
          },
        }),
      }));
    });

    const responses = await Promise.all(requests);
    const texts = await Promise.all(responses.map(r => r.text()));

    // Each response should contain its own name
    texts.forEach((text, i) => {
      expect(text).toContain(`User-${i + 1}`);
    });
  });
});