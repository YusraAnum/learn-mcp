https://learn-mcp-step-02.yusra-mcp-2026.workers.dev/mcp

# Step 02 Notes: Designing Good Tools

Practice: 1-B, 2-A, 3-C, 4-D, 5-A, 6-B, 7-D, 8-A, 9-C, 10-D.

## Reflection
1. I learned that an MCP tool only works if the model gets the Worker's env (the KV binding), and that good tool design means clear names, tight schemas, annotations, structured output and recoverable errors.
2. The hard part was the error "Cannot read properties of undefined (reading 'get')": env.NOTES was undefined inside the tools. I got past it by reading the real error and code instead of guessing, and by getting the KV binding from cloudflare:workers.
3. Next I will learn Step 3: MCP resources and prompts, the other two MCP primitives.