import { z } from "zod";

// ============================================
// Input/Output schemas for the notes toolset
// ============================================

// List notes: optional filters for pagination and sorting
export const listNotesInput = z.object({
  limit: z.number().int().min(1).max(100).default(20)
    .describe("Maximum number of notes to return. Hard cap at 100."),
  offset: z.number().int().min(0).default(0)
    .describe("Number of notes to skip for pagination."),
  sortBy: z.enum(["createdAt", "updatedAt", "title"]).default("updatedAt")
    .describe("Field to sort by. 'updatedAt' shows most recently changed first."),
  sortOrder: z.enum(["asc", "desc"]).default("desc")
    .describe("Sort direction. 'desc' = newest first."),
});

export type ListNotesInput = z.infer<typeof listNotesInput>;

// Single note metadata (for list responses)
export const noteSummary = z.object({
  id: z.string().describe("Unique note identifier (UUID)"),
  title: z.string().describe("Note title"),
  createdAt: z.string().datetime().describe("ISO 8601 creation timestamp"),
  updatedAt: z.string().datetime().describe("ISO 8601 last-update timestamp"),
});

export type NoteSummary = z.infer<typeof noteSummary>;

// List notes output
export const listNotesOutput = z.object({
  notes: z.array(noteSummary).describe("Array of note summaries"),
  total: z.number().int().min(0).describe("Total notes in store (for pagination)"),
  limit: z.number().int().min(1).max(100).describe("Limit used for this request"),
  offset: z.number().int().min(0).describe("Offset used for this request"),
});

export type ListNotesOutput = z.infer<typeof listNotesOutput>;

// Get note: requires ID
export const getNoteInput = z.object({
  id: z.string().uuid().describe("Note ID (UUID) to retrieve"),
});

export type GetNoteInput = z.infer<typeof getNoteInput>;

// Full note content
export const noteContent = z.object({
  id: z.string().uuid().describe("Unique note identifier"),
  title: z.string().min(1).max(200).describe("Note title"),
  body: z.string().describe("Note body (Markdown supported)"),
  createdAt: z.string().datetime().describe("ISO 8601 creation timestamp"),
  updatedAt: z.string().datetime().describe("ISO 8601 last-update timestamp"),
});

export type NoteContent = z.infer<typeof noteContent>;

// Get note output
export const getNoteOutput = z.object({
  note: noteContent.describe("The requested note"),
});

export type GetNoteOutput = z.infer<typeof getNoteOutput>;

// Create note: title required, body optional
export const createNoteInput = z.object({
  title: z.string().min(1).max(200).describe("Note title (1-200 characters)"),
  body: z.string().max(10000).default("").describe("Note body in Markdown (max 10,000 characters)"),
});

export type CreateNoteInput = z.infer<typeof createNoteInput>;

// Create note output
export const createNoteOutput = z.object({
  note: noteContent.describe("The created note with generated ID and timestamps"),
});

export type CreateNoteOutput = z.infer<typeof createNoteOutput>;

// Delete note: requires ID
export const deleteNoteInput = z.object({
  id: z.string().uuid().describe("Note ID (UUID) to delete"),
});

export type DeleteNoteInput = z.infer<typeof deleteNoteInput>;

// Delete note output
export const deleteNoteOutput = z.object({
  deleted: z.boolean().describe("Whether the note was deleted"),
  id: z.string().uuid().describe("The ID that was deleted"),
});

export type DeleteNoteOutput = z.infer<typeof deleteNoteOutput>;

// ============================================
// Note storage interface (KV-based)
// ============================================

// Internal stored note shape (what we write to KV)
export interface StoredNote {
  id: string;
  title: string;
  body: string;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

// Index entry for listing (stored separately for fast pagination)
export interface NotesIndex {
  notes: Array<{
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
  }>;
  updatedAt: string; // when index was last rebuilt
}