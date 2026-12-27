// Custom spans: named, timed parts of a trace. Cloudflare already makes spans
// for fetch, KV, D1, queues and Durable Objects by itself. It can't see inside a
// Postgres connection or know which tool ran, so those are ours.
//
// Attributes hold IDs and codes only. Never a name, an email, SQL parameters or
// anything a person typed: a trace is as easy to share as a log.
import { tracing } from "cloudflare:workers";

export type Attributes = Record<string, string | number | boolean | undefined>;

/** Runs `work` in a span that ends with it. A failure is marked with its name and code. */
export function inSpan<T>(name: string, attributes: Attributes, work: (add: (more: Attributes) => void) => Promise<T>): Promise<T> {
  return tracing.enterSpan(name, async (span) => {
    const add = (more: Attributes) => {
      for (const [key, value] of Object.entries(more)) if (value !== undefined) span.setAttribute(key, value);
    };
    add(attributes);
    try {
      return await work(add);
    } catch (error) {
      const { name: type, code } = failure(error);
      add({ "error.type": type, "error.code": code });
      throw error;
    }
  });
}

/** What may be recorded about an error: its name and code. Its message can hold a row's values. */
export function failure(error: unknown): { name: string; code: string | undefined } {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  return { name: typeof name === "string" ? name : "unknown", code: typeof code === "string" ? code : undefined };
}

/** Whose work a span belongs to. The request ID is the same in the logs, the audit log and later background work. */
export const whose = ({ orgId, requestId }: { orgId: string; requestId?: string }): Attributes => ({ "app.org": orgId, "app.request_id": requestId });
