# Step 01: Hello World — Notes

**Live MCP URL:** https://learn-mcp-step-01.yusra-mcp-2026.workers.dev/mcp

---

## How to Run Locally

```bash
cd step-01-hello-world
npm install
npm run dev
```

This starts the Worker locally via `wrangler dev`. The MCP endpoint will be available at `http://localhost:8787/mcp` (or the port Wrangler reports).

You can test it with the MCP Inspector:
```bash
npx @modelcontextprotocol/inspector
```
Then enter `http://localhost:8787/mcp` as the server URL.

---

## How to Test

```bash
npm test
```

Runs the statelessness test in `_tests/state.test.ts` using Vitest with the Cloudflare Workers runtime plugin. It sends 20 concurrent `tools/call` requests to the `greet` tool and verifies each response contains its own unique name — confirming no shared state between requests.

---

## How to Type-check

```bash
npm run typecheck
```

Runs `wrangler types && tsc` to generate Worker types and type-check the codebase with TypeScript 7 (strict mode, `noEmit`).

---

## How to Deploy

```bash
npm run deploy
```

Deploys to Cloudflare Workers as `learn-mcp-step-01` using the configuration in `wrangler.toml`. The live MCP endpoint will be at the URL above.

---

## Project Structure

```
step-01-hello-world/
├── src/
│   └── index.ts          # Worker entry point — creates MCP handler once at module level
├── _tests/
│   └── state.test.ts     # Statelessness test (20 concurrent requests)
├── vitest.config.ts      # Vitest config with Cloudflare Workers plugin
├── tsconfig.json         # TypeScript 7 strict config (noEmit)
├── wrangler.toml         # Worker name, compatibility_date, entry point
├── package.json          # Dependencies and scripts
└── .dev.vars.example     # Empty (no secrets needed for this step)
```

---

## Key Design Points

- **Stateless by design:** `createMcpHandler` is created once at module level. The factory function builds a fresh `McpServer` and registers tools on *every request* — no shared state between concurrent requests.
- **MCP SDK v2:** Uses `@modelcontextprotocol/server` (v2) via Cloudflare's `agents/mcp/server` package.
- **Streamable HTTP:** Serves MCP at `/mcp` per the 2026-07-28 spec (no sessions, no `initialize` handshake).
- **Zod 4 schemas:** Tool inputs validated with Zod 4; schemas are the source of truth for types, runtime validation, and JSON Schema.
- **Two tools:**
  - `greet` — required `name` string → returns friendly greeting
  - `get_time` — optional `timezone` (IANA name) → returns current time in that zone