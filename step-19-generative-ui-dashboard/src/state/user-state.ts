// UserState: one Durable Object per signed-in user per company. It holds what
// must be exact from one call to the next and doesn't belong in the business
// database: the order the user is building, how many changes they made in the
// last minute, their event subscriptions, and reminders to send events.
//
// Why it is exact: every call for one name reaches this one object, and each
// method below reads and writes without an await in between, so two calls at
// the same moment can't both read the old value.
//
// It is NOT an MCP session. The /mcp handler stays stateless; this object is
// found again on every request from the verified company and user
// (src/state/index.ts), whatever conversation or client the call came from.
import { DurableObject } from "cloudflare:workers";
import type { EventFilter, EventName } from "../events/definitions";
import { publishPending } from "../events/outbox";
import { routeForRecords } from "../tenant/context";
import type { TenantEnvelope } from "../tenant/names";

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

export const MAX_SUBSCRIPTIONS = 10;
export const REMINDER_MS = MINUTE_MS;
/** How long one consumer may hold a subscription. Longer than one delivery can take. */
export const CLAIM_MS = MINUTE_MS;
/** After a secret is replaced, deliveries carry both signatures for this long. */
const BOTH_SECRETS_MS = 60 * MINUTE_MS;
export const VERIFIED_MS = 24 * 60 * MINUTE_MS;

/** Why a delivery failed, in the words of the Events extension. Never the receiver's own answer. */
export type DeliveryError = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

/** One webhook: what the user asked for, where it goes, and how far it has come. */
export interface Subscription {
  id: string;
  name: EventName;
  filter: EventFilter;
  url: string;
  /** The key the client chose for signatures. It stays in this object: never in a log, a message or an answer. */
  secret: string;
  previousSecret: { secret: string; until: number } | null;
  /** Every event up to this position is dealt with. It is what makes a second message for one event harmless. */
  position: number;
  expiresAt: number;
  /** False after repeated failures, until the client refreshes or the next event arrives. */
  active: boolean;
  lastDeliveryAt: number | null;
  lastError: DeliveryError | null;
  failedSince: number | null;
  /** The last sales target reported to this subscriber. */
  lastThreshold: { month: string; threshold: number } | null;
  claim: { token: string; until: number } | null;
}
export type NewSubscription = Pick<Subscription, "id" | "name" | "filter" | "url" | "secret" | "position" | "expiresAt">;
export type SaveResult = { ok: true; subscription: Subscription; before: Subscription | null } | { ok: false };
export type Claim = { status: "gone" } | { status: "busy" } | { status: "claimed"; token: string; subscription: Subscription };
interface Reminder {
  tenant: TenantEnvelope;
  dueAt: number;
}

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
    await this.ensureAlarm(now + DRAFT_LIFETIME_MS);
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
    await this.ensureAlarm(now + DRAFT_LIFETIME_MS);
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

  // ---- Event subscriptions ----------------------------------------------------

  private live(id: string): Subscription | null {
    const found = this.ctx.storage.kv.get<Subscription>(`subscription:${id}`);
    return found && found.expiresAt > Date.now() ? found : null;
  }

  private allLive(): Subscription[] {
    return [...this.ctx.storage.kv.list<Subscription>({ prefix: "subscription:" })].map(([, value]) => value).filter((s) => s.expiresAt > Date.now());
  }

  private store(subscription: Subscription): Subscription {
    this.ctx.storage.kv.put(`subscription:${subscription.id}`, subscription);
    return subscription;
  }

  /**
   * Adds a subscription, or refreshes the one with the same ID: a new expiry
   * and secret, but it keeps its place, so a refresh never skips an event that
   * is still waiting to be delivered. Refused if the user has too many.
   */
  async saveSubscription(input: NewSubscription): Promise<SaveResult> {
    const now = Date.now();
    const before = this.live(input.id);
    if (!before && this.allLive().length >= MAX_SUBSCRIPTIONS) return { ok: false };
    const kept = before ?? { previousSecret: null, position: input.position, lastDeliveryAt: null, lastError: null, failedSince: null, lastThreshold: null, claim: null };
    const subscription = this.store({
      ...input,
      ...kept,
      secret: input.secret,
      previousSecret: before && before.secret !== input.secret ? { secret: before.secret, until: now + BOTH_SECRETS_MS } : kept.previousSecret,
      expiresAt: input.expiresAt,
      active: true,
    });
    await this.ensureAlarm(subscription.expiresAt);
    return { ok: true, subscription, before };
  }

  getSubscription(id: string): Subscription | null {
    return this.live(id);
  }

  removeSubscription(id: string): boolean {
    const found = this.live(id) !== null;
    this.ctx.storage.kv.delete(`subscription:${id}`);
    return found;
  }

  /** For someone who has left the company: forgets every subscription, and returns them so each can be told. */
  removeAllSubscriptions(): Subscription[] {
    const all = this.allLive();
    for (const { id } of all) this.ctx.storage.kv.delete(`subscription:${id}`);
    return all;
  }

  /** The IDs of the subscriptions still waiting for this event. */
  waitingFor(event: { name: EventName; position: number; total: number }): string[] {
    return this.allLive()
      .filter((s) => s.name === event.name && s.position < event.position && event.total >= (s.filter.minimumTotal ?? 0))
      .map((s) => s.id);
  }

  /** Lets one consumer at a time deliver to a subscription, so two messages at once can't send an event twice. */
  claimSubscription(id: string): Claim {
    const found = this.live(id);
    if (!found) return { status: "gone" };
    if (found.claim && found.claim.until > Date.now()) return { status: "busy" };
    const token = crypto.randomUUID();
    return { status: "claimed", token, subscription: this.store({ ...found, claim: { token, until: Date.now() + CLAIM_MS } }) };
  }

  /** The subscription, if this consumer still holds it. */
  private held(id: string, token: string): Subscription | null {
    const found = this.live(id);
    return found?.claim?.token === token ? found : null;
  }

  /** Moves past one event: delivered, or given up with a reason. Null if the subscription is gone or no longer held. */
  finishEvent(id: string, token: string, event: { position: number; threshold: { month: string; threshold: number } | null }, error: DeliveryError | null, sent = true): Subscription | null {
    const found = this.held(id, token);
    if (!found) return null;
    const now = Date.now();
    return this.store({
      ...found,
      position: Math.max(found.position, event.position),
      claim: { token, until: now + CLAIM_MS },
      ...(sent && error === null && { active: true, lastDeliveryAt: now, lastError: null, failedSince: null, lastThreshold: event.threshold ?? found.lastThreshold }),
      ...(error !== null && { lastError: error, failedSince: found.failedSince ?? now }),
    });
  }

  /** Records a failed try. The event stays next in line. */
  recordFailure(id: string, token: string, error: DeliveryError, active: boolean): void {
    const found = this.held(id, token);
    if (found) this.store({ ...found, lastError: error, failedSince: found.failedSince ?? Date.now(), active });
  }

  releaseSubscription(id: string, token: string): void {
    const found = this.held(id, token);
    if (found) this.store({ ...found, claim: null });
  }

  /** Whether this user's address has proved, in the last day, that it wants these messages. */
  isVerified(url: string): boolean {
    return (this.ctx.storage.kv.get<number>(`verified:${url}`) ?? 0) > Date.now();
  }

  async markVerified(url: string): Promise<void> {
    const until = Date.now() + VERIFIED_MS;
    this.ctx.storage.kv.put(`verified:${url}`, until);
    await this.ensureAlarm(until);
  }

  // ---- Reminders to send events -------------------------------------------------

  /** Set before a write that may record events, and called off once they are on the queue. */
  async remindToPublish(tenant: TenantEnvelope): Promise<string> {
    const id = crypto.randomUUID();
    const dueAt = Date.now() + REMINDER_MS;
    this.ctx.storage.kv.put(`reminder:${id}`, { tenant, dueAt } satisfies Reminder);
    await this.ensureAlarm(dueAt);
    return id;
  }

  forgetReminder(id: string): void {
    this.ctx.storage.kv.delete(`reminder:${id}`);
  }

  /** Sends what is still in the outbox. It acts for nobody: the events are already recorded, and it only passes them on. */
  private async publishLeftovers(): Promise<void> {
    const due = [...this.ctx.storage.kv.list<Reminder>({ prefix: "reminder:" })].filter(([, r]) => r.dueAt <= Date.now());
    if (due.length === 0) return;
    const { tenant } = due[0][1]; // every reminder here is for this object's one company
    try {
      await publishPending(await routeForRecords(tenant));
      for (const [key] of due) this.ctx.storage.kv.delete(key);
    } catch (error) {
      const { name, code } = error as { name?: string; code?: string };
      console.error(JSON.stringify({ event: "publish_retry", org: tenant.orgId, requestId: tenant.requestId, error: name, code }));
      const [[key, first], ...rest] = due;
      for (const [other] of rest) this.ctx.storage.kv.delete(other); // one reminder is enough
      this.ctx.storage.kv.put(key, { ...first, dueAt: Date.now() + 5 * MINUTE_MS } satisfies Reminder);
    }
  }

  // ---- Clean-up -------------------------------------------------------------

  /** An object has one alarm: the earliest thing it has to do. alarm() works out what is due. */
  private async ensureAlarm(time: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || time < current) await this.ctx.storage.setAlarm(time);
  }

  /**
   * Cloudflare wakes the object for this even if the user never comes back. It
   * sends leftover events, deletes what has expired, and sets the next alarm.
   * With nothing left, everything goes, and an object with nothing stored
   * costs nothing.
   */
  async alarm(): Promise<void> {
    await this.publishLeftovers();

    // No await from here to the end, so nothing can be added in between.
    const kv = this.ctx.storage.kv;
    const now = Date.now();
    const next: number[] = [];
    const draft = this.getDraft();
    if (draft) next.push(draft.updatedAt + DRAFT_LIFETIME_MS);
    else kv.delete("draft");
    if (this.recentWrites(now).length > 0) next.push(now + MINUTE_MS); // still counting this minute
    else kv.delete("writes");
    for (const [key, { expiresAt }] of [...kv.list<Subscription>({ prefix: "subscription:" })]) {
      if (expiresAt > now) next.push(expiresAt);
      else kv.delete(key);
    }
    for (const [key, until] of [...kv.list<number>({ prefix: "verified:" })]) {
      if (until > now) next.push(until);
      else kv.delete(key);
    }
    for (const [key, until] of [...kv.list<number>({ prefix: "used:" })]) {
      if (until > now) next.push(until);
      else kv.delete(key);
    }
    for (const [, { dueAt }] of kv.list<Reminder>({ prefix: "reminder:" })) next.push(dueAt);

    if (next.length > 0) await this.ctx.storage.setAlarm(Math.max(Math.min(...next), now + 1000));
    else await this.ctx.storage.deleteAll();
  }
}
