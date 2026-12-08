# Bad Design vs Good Design: Notes Tools

This exercise compares a deliberately badly designed MCP toolset against the well-designed version, illustrating why tool design matters for model usability.

## The Bad Design

The "bad" version demonstrates common anti-patterns that make tools difficult for models to use correctly:

### 1. Vague tool names
- **Bad:** `list_notes` — doesn't convey that it returns summaries only, or that pagination/sorting are available
- **Good:** The name combined with the description tells the model exactly what this tool does and when to reach for it instead of `get_note` or `create_note`

### 2. Loose or missing input schemas
- **Bad:** No Zod schema (or a schema that accepts almost anything). The model can pass any arguments, including invalid types, missing required fields, or unreasonable values.
- **Good:** `listNotesInput` with `z.object({ limit: z.number().int().min(1).max(100).default(20), offset: z.number().int().min(0).default(0), sortBy: z.enum(["createdAt", "updatedAt", "title"]).default("updatedAt"), sortOrder: z.enum(["asc", "desc"]).default("desc") })` constrains inputs at both the type level and runtime, so the model learns valid parameter combinations.

### 3. Missing or vague descriptions
- **Bad:** `"A tool for listing notes"` — doesn't tell the model when to use this tool vs `get_note` (for full content) vs `create_note` (for new notes) vs other tools.
- **Good:** `"List notes with pagination and sorting. Returns summaries (id, title, timestamps) only — use get_note to read full content. Sort by updatedAt (default), createdAt, or title."` The description explicitly tells the model:
  - What the tool does (list with pagination/sorting)
  - What it returns (summaries only, not full bodies)
  - When to use an alternative (`get_note` for full content)
  - Available parameters (sort options)

### 4. Unstructured return values
- **Bad:** Returns raw JSON text with no `structuredContent`. The model must parse the text to extract data, which is fragile and error-prone.
- **Good:** Returns `{ notes: [...], total, limit, offset }` as both `content` (human-readable text) and `structuredContent` (machine-readable JSON matching `listNotesOutput` schema). The model can rely on `structuredContent` for programmatic access.

### 5. Missing annotations
- **Bad:** No `readOnlyHint`, `destructiveHint`, `idempotentHint`, or `openWorldHint`. The host cannot make safe permission decisions, cannot offer confirmations for destructive calls, and cannot trust the tool's side-effect profile.
- **Good:** `readOnlyHint: true` (list tools don't modify data), `idempotentHint: true` (same call produces same result), `openWorldHint: false` (model shouldn't assume data persists across calls), and `destructiveHint: false` (only on delete_tool).

## How the Improved Design Solves These Problems

| Anti-pattern | Bad Design | Good Design | Benefit |
|---|---|---|---|
| **Tool selection** | Model may not realize `list_notes` is the right tool; may try `get_note` to "list" or make up a tool | Clear name + explicit description guides the model to the right tool | Fewer wrong calls, fewer wasted tokens |
| **Input validation** | Model passes any arguments; runtime errors or malformed KV reads | Zod schema validates at framework level; invalid inputs fail early with clear errors | Early failure is better than silent corruption |
| **Model understanding** | Model can't tell what the tool returns or when to use alternatives | Description specifies return type (`summaries only`), when to use `get_next` | Model makes better tool choices; conversation stays on track |
| **Data consumption** | Model must parse unstructured text to extract IDs, titles, dates | `structuredContent` gives model ready-to-use JSON; text summary keeps it readable | Model can reliably extract data without fragile parsers |
| **Host safety** | No hints → host can't confirm destructive calls, can't enforce permissions | Annotations enable confirmation prompts, safe permission choices | Users are protected from unintended data operations |

## Key Takeaways

1. **Tool design IS the interface** — The model never reads your implementation code. It only sees the tool name, description, and schema. Poor design = model makes wrong calls.

2. **Every detail matters** — Name, description, schema, return shape, and annotations all compound. One missing piece (like a vague description) can cause the model to choose the wrong tool or misuse it.

3. **Good design is invisible when it works** — When tools are well-designed, the model calls them correctly without thinking about it. The friction only appears when design is poor.

4. **The cost of bad design is paid in every conversation** — Wrong tool calls waste tokens, confuse the model, and degrade the user experience. Good design is a one-time investment that pays off in every interaction.

## Reference

This exercise draws on [17.2 How does the model pick the right tool?](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/a-tool-is-its-description/) and [17.3 What should a tool say when it fails?](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/errors-that-say-what-to-do-next/) from *The AI Agent Factory, Second Edition*.