// A pretend internet and a held-back queue for the events tests. fetch() is
// replaced, so nothing leaves the test, and messages wait until a test hands
// them to the consumer, so each test decides what arrives, when and how often.
import { env } from "cloudflare:test";
import { vi } from "vitest";
import { consumeEvents } from "../../src/events/consumer";
import type { EventMessage } from "../../src/events/messages";
import { ownerClient } from "./companies";
import { modernRpc, type SignedIn } from "./mcp-client";

export const HOOK = "https://hooks.receiver-one.com/in/abc";
export const secretOf = (fill: number) => `whsec_${btoa(String.fromCharCode(...new Uint8Array(32).fill(fill)))}`;
export const SECRET = secretOf(7);

export interface Delivery {
  url: string;
  headers: Headers;
  raw: string;
  body: Record<string, any>;
}

/** What the outside world does. Change a field to make it misbehave. */
export class Outside {
  /** Everything sent to a receiver, first checks included. */
  received: Delivery[] = [];
  addresses: Record<string, string[]> = {};
  /** What a receiver answers to an event. */
  answer: (delivery: Delivery) => Response | Promise<Response> = () => new Response(null, { status: 204 });
  echo: (challenge: string) => Response = (challenge) => Response.json({ challenge });
  /** The queue: messages not handed over yet. */
  waiting: EventMessage[] = [];

  constructor() {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === "cloudflare-dns.com") {
        const v6 = url.searchParams.get("type") === "AAAA";
        const all = this.addresses[url.searchParams.get("name")!] ?? ["93.184.215.14"];
        return Response.json({ Answer: all.filter((ip) => ip.includes(":") === v6).map((data) => ({ type: v6 ? 28 : 1, data })) });
      }
      const raw = String(init?.body);
      const delivery = { url: url.href, headers: new Headers(init?.headers), raw, body: JSON.parse(raw) };
      this.received.push(delivery);
      return delivery.body.type === "verification" ? this.echo(delivery.body.challenge) : this.answer(delivery);
    });
    vi.spyOn((env as unknown as { SALES_EVENTS: Queue }).SALES_EVENTS, "sendBatch").mockImplementation(async (messages) => {
      this.waiting.push(...[...messages].map((m) => structuredClone(m.body) as EventMessage));
      return {} as never;
    });
  }

  /** The events that arrived, without checks and notices. */
  events = () => this.received.filter((d) => d.body.eventId);

  /** Hands over messages, and whatever they put on the queue in turn. Returns the ones that asked to come back. */
  async drain(attempts = 1): Promise<{ message: EventMessage; delaySeconds?: number }[]> {
    const retried: { message: EventMessage; delaySeconds?: number }[] = [];
    while (this.waiting.length > 0) retried.push(...(await deliver(this.waiting.splice(0), attempts)));
    return retried;
  }
}

/** Gives the consumer one batch, as Cloudflare would, and returns the messages it wants again. */
export async function deliver(bodies: unknown[], attempts = 1): Promise<{ message: EventMessage; delaySeconds?: number }[]> {
  const retried: { message: EventMessage; delaySeconds?: number }[] = [];
  const messages = bodies.map((body, i) => ({
    id: `message-${i}`,
    body: structuredClone(body),
    attempts,
    ack: () => {},
    retry: (options?: { delaySeconds?: number }) => void retried.push({ message: body as EventMessage, delaySeconds: options?.delaySeconds }),
  }));
  await consumeEvents({ queue: "learn-mcp-step-17-events", messages } as unknown as MessageBatch);
  return retried;
}

export const subscribe = (user: SignedIn, params: Record<string, unknown> = {}, url = HOOK, secret = SECRET) =>
  modernRpc(user.token, "events/subscribe", { name: "order.created", arguments: {}, cursor: null, delivery: { mode: "webhook", url, secret }, ...params });

/** SQL as the owner, for one company. */
export async function asOwner<T = Record<string, unknown>>(orgId: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const owner = await ownerClient();
  try {
    await owner.query("BEGIN");
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows } = await owner.query(sql, params);
    await owner.query("COMMIT");
    return rows as T[];
  } finally {
    await owner.end();
  }
}
