// CompanyUsage: one Durable Object per company, org:<orgId>. It counts the calls
// the company made this month, for everybody in it together.
//
// Why not a column in Postgres: every tool call changes this number, and it must
// be exact. All calls of one company reach this one object, and spend() has no
// await between reading the count and writing it, so twenty calls at the same
// moment are counted one after the other and none slips past the limit.
//
// It knows nothing about plans or money. The caller brings the limit, which
// comes from the plan in the database at this moment.
import { DurableObject } from "cloudflare:workers";

interface Count {
  month: string;
  used: number;
}
export type Spent = { allowed: boolean; used: number };

export class CompanyUsage extends DurableObject {
  /** Takes this many calls out of the month, or none at all if they don't fit. */
  spend(month: string, calls: number, limit: number): Spent {
    const used = this.used(month);
    if (used + calls > limit) return { allowed: false, used };
    this.ctx.storage.kv.put<Count>("count", { month, used: used + calls });
    return { allowed: true, used: used + calls };
  }

  /** For a call that did nothing in the end. Too late once the next month has begun. */
  giveBack(month: string, calls: number): void {
    const used = this.used(month);
    if (used > 0) this.ctx.storage.kv.put<Count>("count", { month, used: Math.max(0, used - calls) });
  }

  /** A new month starts at 0 by itself: the old count is for another month. */
  used(month: string): number {
    const count = this.ctx.storage.kv.get<Count>("count");
    return count?.month === month ? count.used : 0;
  }
}
