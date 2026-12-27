// UserState: one Durable Object per signed-in user per company. It holds the
// two things that must be exact from one call to the next and don't belong in
// the business database: the order the user is building, and how many changes
// they made in the last minute.
//
// Why it is exact: every call for one name reaches this one object, and each
// method below reads and writes without an await in between, so two calls at
// the same moment can't both read the old value.
//
// It is NOT an MCP session. The /mcp handler stays stateless; this object is
// found again on every request from the verified company and user
// (src/state/index.ts), whatever conversation or client the call came from.
import { DurableObject } from "cloudflare:workers";

export const MAX_LINES = 20; // the same as create_order
export const MAX_QUANTITY = 1000;
export const WRITES_PER_MINUTE = 20;
const MINUTE_MS = 60_000;
export const DRAFT_LIFETIME_MS = 24 * 60 * MINUTE_MS;

export interface DraftLine {
  product: string;
  quantity: number;
}

export interface Draft {
  /** New after every change, so an order saved from this draft can be told apart from a later version. */
  id: string;
  customerEmail: string | null;
  orderDate: string | null;
  lines: DraftLine[];
  updatedAt: number;
}

export interface DraftChange {
  customerEmail?: string;
  orderDate?: string;
  lines: DraftLine[];
  /** "add" raises the quantity of a product already in the draft; "set" replaces it, and 0 removes it. */
  mode: "add" | "set";
}

export type ChangeResult = { ok: true; draft: Draft } | { ok: false; problem: string };
export type WriteCheck = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export class UserState extends DurableObject {
  // ---- The rate limit -------------------------------------------------------

  /**
   * Counts one write, or refuses it. The times of the last writes are kept,
   * not a counter that restarts every minute: with a counter, 20 calls just
   * before the restart and 20 just after would all pass.
   */
  async takeWrite(): Promise<WriteCheck> {
    const now = Date.now();
    const recent = this.recentWrites(now);
    if (recent.length >= WRITES_PER_MINUTE) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + MINUTE_MS - now) / 1000)) };
    }
    this.ctx.storage.kv.put("writes", [...recent, now]);
    await this.ensureAlarm(now);
    return { allowed: true };
  }

  private recentWrites(now: number): number[] {
    return (this.ctx.storage.kv.get<number[]>("writes") ?? []).filter((time) => time > now - MINUTE_MS);
  }

  // ---- The draft order ------------------------------------------------------

  /** The draft, or null. An expired one is gone even if its alarm is late. */
  getDraft(): Draft | null {
    const draft = this.ctx.storage.kv.get<Draft>("draft");
    return draft && draft.updatedAt + DRAFT_LIFETIME_MS > Date.now() ? draft : null;
  }

  /** Applies the whole change or none of it. */
  async changeDraft(change: DraftChange): Promise<ChangeResult> {
    const now = Date.now();
    const before = this.getDraft();
    const quantities = new Map((before?.lines ?? []).map((line) => [line.product, line.quantity]));
    for (const { product, quantity } of change.lines) {
      const total = change.mode === "add" ? (quantities.get(product) ?? 0) + quantity : quantity;
      if (total > MAX_QUANTITY) return { ok: false, problem: `That would make ${total} of "${product}", and a line can have at most ${MAX_QUANTITY}.` };
      if (total === 0) quantities.delete(product);
      else quantities.set(product, total);
    }
    if (quantities.size > MAX_LINES) return { ok: false, problem: `That would make ${quantities.size} products, and an order can have at most ${MAX_LINES}.` };

    const draft: Draft = {
      id: crypto.randomUUID(),
      customerEmail: change.customerEmail ?? before?.customerEmail ?? null,
      orderDate: change.orderDate ?? before?.orderDate ?? null,
      lines: [...quantities].map(([product, quantity]) => ({ product, quantity })),
      updatedAt: now,
    };
    this.ctx.storage.kv.put("draft", draft);
    await this.ensureAlarm(now);
    return { ok: true, draft };
  }

  /**
   * Removes the draft and says whether there was one. With an ID, only that
   * version: a line added while the order was being saved is not thrown away.
   */
  clearDraft(id?: string): boolean {
    const draft = this.getDraft();
    if (!draft || (id && draft.id !== id)) return false;
    this.ctx.storage.kv.delete("draft");
    return true;
  }

  // ---- Clean-up -------------------------------------------------------------

  /** An object has one alarm. If it is already set, alarm() works out what is due. */
  private async ensureAlarm(now: number): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + DRAFT_LIFETIME_MS);
  }

  /**
   * Cloudflare wakes the object for this even if the user never comes back. A
   * draft changed since the alarm was set gets the rest of its 24 hours.
   * Otherwise everything goes, and an object with nothing stored costs nothing.
   */
  async alarm(): Promise<void> {
    const draft = this.getDraft();
    if (draft) {
      await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_LIFETIME_MS);
      return;
    }
    this.ctx.storage.kv.delete("draft");
    const now = Date.now();
    if (this.recentWrites(now).length > 0) {
      await this.ctx.storage.setAlarm(now + MINUTE_MS); // still counting this minute
      return;
    }
    await this.ctx.storage.deleteAll();
  }
}
