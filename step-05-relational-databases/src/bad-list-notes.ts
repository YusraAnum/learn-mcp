// Deliberately badly designed version of list_notes
// This demonstrates common design anti-patterns that make tools hard for models to use

// Vague name that doesn't tell the model what it does
// Loose schema that accepts almost anything
// No description to guide the model's choice
// Returns unstructured text instead of structured content
// No annotations to indicate side effects

// Bad design: name doesn't use user's vocabulary
// "list_notes" is OK but doesn't say "summaries only, paginated"
// In a real bad case: called "get_data" or something generic

// Bad schema: accepts anything, no constraints
const badListNotesSchema = {
  // No inputSchema at all — the model can pass anything
  // or a completely unconstrained object
};

// Bad description: vague or absent
// "A tool for notes" — doesn't tell the model when to use it
// vs the good: "List notes with pagination and sorting. Returns summaries (id, title, timestamps) only — use get_note to read full content."

// Bad return: unstructured text, no structuredContent
// vs the good: returns { notes: [...], total, limit, offset } with structuredContent

// Bad annotations: none or wrong
// vs the good: readOnlyHint: true, idempotentHint: true, openWorldHint: false