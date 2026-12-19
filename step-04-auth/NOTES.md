# Step 04 – Authorization

**Live MCP URL:**  
https://learn-mcp-step-04.yusra-mcp-2026.workers.dev/mcp

## Project Overview

In Step 04, I implemented authentication and authorization for an MCP server using Better Auth and OAuth.

The project was deployed on Cloudflare Workers and uses Cloudflare D1 for database storage.

## Technologies Used

- TypeScript
- MCP SDK
- Better Auth
- OAuth 2.0
- Cloudflare Workers
- Cloudflare D1
- Claude
- ChatGPT

## Authentication and Authorization

- Integrated Better Auth with the MCP server.
- Configured OAuth authentication.
- Configured PKCE with S256.
- Configured Client ID Metadata Documents (CIMD).
- Stored the authentication secret securely as a Cloudflare Worker secret.
- Protected MCP access through authentication.

## Database

Two migrations were applied successfully:

1. `0001_better_auth.sql`
2. `0002_rate_limit.sql`

Both migrations were applied to the remote D1 database.

## Deployment

The Worker was successfully deployed to Cloudflare.

**Worker:** `learn-mcp-step-04`

**MCP Endpoint:**  
https://learn-mcp-step-04.yusra-mcp-2026.workers.dev/mcp

## Testing

### Claude

- Connected successfully using OAuth.
- Tested `whoami` and verified the admin role.
- Created a note named `Step 04 Test`.
- Retrieved the note using `list_notes`.

### ChatGPT

- Connected successfully using OAuth.
- Tested `whoami`.
- Retrieved the same `Step 04 Test` note created through Claude.

This confirmed that both AI clients could connect to the same authenticated MCP backend.

## Screenshots

- `claude.png` – Claude MCP connection and testing.
- `chatgpt.png` – ChatGPT MCP connection and testing.

## Reflection

In Step 04, I learned how to secure an MCP server using authentication and authorization. I integrated Better Auth and OAuth to protect the MCP tools and deployed the application on Cloudflare Workers with D1 database storage.

I successfully tested the MCP server with both Claude and ChatGPT. I verified authentication using the `whoami` tool and tested note creation and retrieval using the available MCP tools.

The most important learning experience was understanding how different AI clients can connect to the same authenticated MCP server. This project improved my understanding of OAuth, secure authentication, database integration, and cross-client MCP connectivity.

## Practice

    1 B , B , 3 C , 4 A , 5 B , 6 A , 7 C , 8 B