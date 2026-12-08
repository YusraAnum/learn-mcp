// Deliberately badly designed MCP tool: list_notes (bad version)
// This demonstrates common design anti-patterns

// ❌ VAGUE NAME: "list_notes" doesn't convey:
//   - Returns summaries only, not full note bodies
//   - Supports pagination and sorting
//   - Model must read the description to understand purpose

// ❌ LOOSE / MISSING SCHEMA: No input constraints
//   - Model can pass any arguments, including invalid types
//   - No limits, offsets, or sort field validation
//   - Zod schema would reject bad inputs, but this has none

// ❌ MISSING OR VAGUE DESCRIPTION:
//   "A tool for listing notes" — doesn't tell the model
//   when to use this vs get_note vs create_note
//   vs the good description: "List notes with pagination and sorting.
//   Returns summaries (id, title, timestamps) only — use get_note
//   to read full content. Sort by updatedAt (default), createdAt, or title."

// ❌ UNSTRUCTURED RETURN:
//   Returns raw JSON text with no structuredContent
//   Model must parse the text to extract data
//   vs the good: returns { notes, total, limit, offset }
//   with structuredContent matching listNotesOutput schema

// ❌ MISSING ANNOTATIONS:
//   No readOnlyHint, destructiveHint, idempotentHint, or openWorldHint
//   Host cannot make safe permission decisions
//   vs the good: readOnlyHint: true, idempotentHint: true, openWorldHint: false