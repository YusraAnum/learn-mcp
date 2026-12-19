// Per-user notes in Workers KV.
//
// Every key starts with the company and the user, both taken from the
// verified identity (src/auth/identity.ts), never from tool input:
//
//   org:<orgId>:user:<userId>:note:<noteId>
//
// Reads, writes and deletes all build their key from that prefix, and
// listing asks KV only for keys under it. So a user can't reach another
// user's note even by guessing its ID: the key they'd build is under their
// own prefix, where that note doesn't exist.
//
// Each note's title and timestamps are stored as the key's KV metadata, so a
// listing gets the summaries without reading every note or keeping a shared
// index (a shared index was a single key every user wrote to).
import type { Identity } from "./auth/identity";
import type { NoteSummary, StoredNote } from "./tools/notes";

type NoteMetadata = Omit<NoteSummary, "id">;

/** The only place a notes key prefix is built. */
export function notesPrefix(identity: Pick<Identity, "orgId" | "userId">): string {
  return `org:${identity.orgId}:user:${identity.userId}:note:`;
}

export class NotesStore {
  private readonly prefix: string;

  constructor(
    private readonly kv: KVNamespace,
    identity: Pick<Identity, "orgId" | "userId">,
  ) {
    this.prefix = notesPrefix(identity);
  }

  private key(id: string): string {
    return `${this.prefix}${id}`;
  }

  async get(id: string): Promise<StoredNote | null> {
    return this.kv.get<StoredNote>(this.key(id), { type: "json" });
  }

  async put(note: StoredNote): Promise<void> {
    const metadata: NoteMetadata = {
      title: note.title,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    };
    await this.kv.put(this.key(note.id), JSON.stringify(note), { metadata });
  }

  /** Returns false if the note didn't exist (for this user). */
  async delete(id: string): Promise<boolean> {
    if ((await this.get(id)) === null) return false;
    await this.kv.delete(this.key(id));
    return true;
  }

  /** Every summary under this user's prefix, following KV's list cursor. */
  async listSummaries(): Promise<NoteSummary[]> {
    const summaries: NoteSummary[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.kv.list<NoteMetadata>({ prefix: this.prefix, cursor });
      for (const key of page.keys) {
        if (!key.metadata) continue; // written without metadata: skip, don't guess
        summaries.push({ id: key.name.slice(this.prefix.length), ...key.metadata });
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return summaries;
  }
}
