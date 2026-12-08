import { env as workerEnv } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  listNotesInput,
  listNotesOutput,
  getNoteInput,
  getNoteOutput,
  createNoteInput,
  createNoteOutput,
  deleteNoteInput,
  deleteNoteOutput,
  StoredNote,
  NotesIndex,
} from "./tools/notes";

// Helper: get the KV namespace from the environment
function getNotesKV(_env?: any) {
  return (workerEnv as any).NOTES;
}

// Helper: generate a UUID v4
function generateId(): string {
  return crypto.randomUUID();
}

// Helper: get current ISO timestamp
function nowISO(): string {
  return new Date().toISOString();
}

// Helper: read the index from KV
async function readIndex(env: any): Promise<NotesIndex> {
  const kv = getNotesKV(env);
  const data = await kv.get("__index__", { type: "json" });
  if (!data) {
    return { notes: [], updatedAt: nowISO() };
  }
  return data as NotesIndex;
}

// Helper: write the index to KV
async function writeIndex(env: any, index: NotesIndex): Promise<void> {
  const kv = getNotesKV(env);
  index.updatedAt = nowISO();
  await kv.put("__index__", JSON.stringify(index));
}

// Helper: read a single note from KV
async function readNote(env: any, id: string): Promise<StoredNote | null> {
  const kv = getNotesKV(env);
  const data = await kv.get(`note:${id}`, { type: "json" });
  return data as StoredNote | null;
}

// Helper: write a note to KV and update index
async function writeNote(env: any, note: StoredNote): Promise<void> {
  const kv = getNotesKV(env);
  await kv.put(`note:${note.id}`, JSON.stringify(note));

  // Update index
  const index = await readIndex(env);
  const existingIdx = index.notes.findIndex((n) => n.id === note.id);
  const summary = {
    id: note.id,
    title: note.title,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
  if (existingIdx >= 0) {
    index.notes[existingIdx] = summary;
  } else {
    index.notes.unshift(summary); // newest first
  }
  await writeIndex(env, index);
}

// Helper: delete a note from KV and update index
async function deleteNote(env: any, id: string): Promise<boolean> {
  const kv = getNotesKV(env);
  const note = await readNote(env, id);
  if (!note) {
    return false;
  }
  await kv.delete(`note:${id}`);

  // Update index
  const index = await readIndex(env);
  index.notes = index.notes.filter((n) => n.id !== id);
  await writeIndex(env, index);
  return true;
}

// createMcpHandler is created once at module level when the Worker starts.
// The factory builds a fresh McpServer and registers tools on every request,
// ensuring no shared state between concurrent requests (per the 2026-07-28 spec).
const handler = createMcpHandler(
  // factory: builds a new McpServer per request with tools registered
  async (env) => {
    const server = new McpServer({
      name: "learn-mcp-step-02",
      version: "1.0.0",
    });

    // ----------------------------------------------------------
    // list_notes — list notes with pagination and sorting
    // Use when: the user wants to browse or search their notes.
    // Does NOT return full note bodies — use get_note for that.
    // ----------------------------------------------------------
    server.registerTool(
      "list_notes",
      {
        title: "List Notes",
        description:
          "List notes with pagination and sorting. Returns summaries (id, title, timestamps) only — use get_note to read full content. Sort by updatedAt (default), createdAt, or title.",
        inputSchema: {
          limit: listNotesInput.shape.limit,
          offset: listNotesInput.shape.offset,
          sortBy: listNotesInput.shape.sortBy,
          sortOrder: listNotesInput.shape.sortOrder,
        },
        outputSchema: listNotesOutput,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (input) => {
        try {
          const index = await readIndex(env);
          let notes = [...index.notes];

          // Apply sorting
          const sortBy = input.sortBy || "updatedAt";
          const sortOrder = input.sortOrder || "desc";
          notes.sort((a, b) => {
            const aVal = a[sortBy];
            const bVal = b[sortBy];
            if (aVal < bVal) return sortOrder === "asc" ? -1 : 1;
            if (aVal > bVal) return sortOrder === "asc" ? 1 : -1;
            return 0;
          });

          // Pagination
          const offset = input.offset || 0;
          const limit = input.limit || 20;
          const paginated = notes.slice(offset, offset + limit);

          const result = {
            notes: paginated,
            total: index.notes.length,
            limit,
            offset,
          };

          return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
          };
        } catch (error: any) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Failed to list notes: ${error.message || String(error)}. Please check storage and try again.`,
              },
            ],
          };
        }
      }
    );

    // ----------------------------------------------------------
    // get_note — retrieve a single note by ID
    // Use when: the user wants to read the full content of a specific note.
    // Does NOT list notes — use list_notes for browsing.
    // ----------------------------------------------------------
    server.registerTool(
      "get_note",
      {
        title: "Get Note",
        description:
          "Retrieve a single note by its ID. Returns the full note including title, body (Markdown), and timestamps. Use list_notes first if you don't know the ID.",
        inputSchema: {
          id: getNoteInput.shape.id,
        },
        outputSchema: getNoteOutput,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (input) => {
        try {
          const note = await readNote(env, input.id);
          if (!note) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: `Note ${input.id} not found. Use list_notes to find valid IDs.`,
                },
              ],
            };
          }

          const result = { note };
          return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
          };
        } catch (error: any) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Failed to retrieve note ${input.id}: ${error.message || String(error)}. Please check the note ID and try again.`,
              },
            ],
          };
        }
      }
    );

    // ----------------------------------------------------------
    // create_note — create a new note
    // Use when: the user wants to save a new note.
    // Title is required (1-200 chars). Body is optional Markdown (max 10,000 chars).
    // ----------------------------------------------------------
    server.registerTool(
      "create_note",
      {
        title: "Create Note",
        description:
          "Create a new note. Title is required (1-200 characters). Body is optional Markdown (max 10,000 characters). Returns the created note with generated UUID and timestamps.",
        inputSchema: {
          title: createNoteInput.shape.title,
          body: createNoteInput.shape.body,
        },
        outputSchema: createNoteOutput,
        annotations: {
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      async (input) => {
        try {
          const id = generateId();
          const timestamp = nowISO();
          const note: StoredNote = {
            id,
            title: input.title,
            body: input.body || "",
            createdAt: timestamp,
            updatedAt: timestamp,
          };
          await writeNote(env, note);

          const result = { note };
          return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
          };
        } catch (error: any) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Failed to create note: ${error.message || String(error)}. Please check the input and try again.`,
              },
            ],
          };
        }
      }
    );

    // ----------------------------------------------------------
    // delete_note — delete a note by ID
    // Use when: the user wants to permanently remove a note.
    // This is destructive and cannot be undone.
    // ----------------------------------------------------------
    server.registerTool(
      "delete_note",
      {
        title: "Delete Note",
        description:
          "Permanently delete a note by its ID. This cannot be undone. Use get_note first to confirm the content if unsure. Returns { deleted: true, id } on success.",
        inputSchema: {
          id: deleteNoteInput.shape.id,
        },
        outputSchema: deleteNoteOutput,
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      async (input) => {
        try {
          const deleted = await deleteNote(env, input.id);
          if (!deleted) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: `Note ${input.id} not found. Use list_notes to find valid IDs.`,
                },
              ],
            };
          }

          const result = { deleted: true, id: input.id };
          return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
          };
        } catch (error: any) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Failed to delete note ${input.id}: ${error.message || String(error)}. Please check the note ID and try again.`,
              },
            ],
          };
        }
      }
    );

    return server;
  }
);

// The fetch handler — this is the only entry point Cloudflare calls
// Export as an object with fetch method (modules format) for Cloudflare Workers and Vitest
// The handler is callable as (request, env, ctx) per StatelessMcpHandler, so use it directly as fetch
export default {
  fetch: handler,
};