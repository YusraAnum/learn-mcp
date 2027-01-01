// UserState: one Durable Object per signed-in user per company. It holds what
// must be exact from one call to the next and doesn't belong in the business
// database: how many changes they made in the last minute, and which
// confirmations they have already used.
//
// Why it is exact: every call for one name reaches this one object, and each
// method below reads and writes without an await in between, so two calls at
// the same moment can't both read the old value.
//
// It is NOT an MCP session. The /mcp handler stays stateless; this object is
// found again on every request from the verified company and user
// (src/state/index.ts), whatever conversation or client the call came from.
import { DurableObject } from "cloudflare:workers";

export const WRITES_PER_MINUTE = 20;
const MINUTE_MS = 60_000;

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
    await this.ensureAlarm(now + MINUTE_MS);
    return { allowed: true };
  }

  private recentWrites(now: number): number[] {
    return (this.ctx.storage.kv.get<number[]>("writes") ?? []).filter((time) => time > now - MINUTE_MS);
  }

  // ---- Confirmations --------------------------------------------------------

  /** Uses up one confirmation (src/security/confirm.ts). False if it was used before. */
  async useConfirmation(nonce: string, until: number): Promise<boolean> {
    const key = `used:${nonce}`;
    if (this.ctx.storage.kv.get(key) !== undefined) return false;
    this.ctx.storage.kv.put(key, until); // remembered until the seal itself has expired
    await this.ensureAlarm(until);
    return true;
  }

  // ---- Clean-up -------------------------------------------------------------

  /** An object has one alarm: the earliest thing it has to do. alarm() works out what is due. */
  private async ensureAlarm(time: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || time < current) await this.ctx.storage.setAlarm(time);
  }

  /**
   * Cloudflare wakes the object for this even if the user never comes back. It
   * deletes what has expired and sets the next alarm. With nothing left,
   * everything goes, and an object with nothing stored costs nothing.
   */
  async alarm(): Promise<void> {
    // No await until the end, so nothing can be added in between.
    const kv = this.ctx.storage.kv;
    const now = Date.now();
    const next: number[] = [];
    if (this.recentWrites(now).length > 0) next.push(now + MINUTE_MS); // still counting this minute
    else kv.delete("writes");
    for (const [key, until] of [...kv.list<number>({ prefix: "used:" })]) {
      if (until > now) next.push(until);
      else kv.delete(key);
    }
    if (next.length > 0) await this.ctx.storage.setAlarm(Math.max(Math.min(...next), now + 1000));
    else await this.ctx.storage.deleteAll();
  }
}
