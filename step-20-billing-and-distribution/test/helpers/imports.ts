// Hands the queue consumer a batch of messages, as Cloudflare would, and says
// what it did with each: "ack" (done with it) or "retry".
import { forTenant } from "../../src/db";
import { HEADER, readImportCsv } from "../../src/imports/csv";
import { consumeImports } from "../../src/imports/consumer";
import { toMessages, type ImportMessage } from "../../src/imports/messages";
import { recordImport } from "../../src/tools/bulk-import";
import type { Plan } from "../../src/billing/plans";
import type { SignedIn } from "./mcp-client";

export const QUEUE = "learn-mcp-step-20-order-imports";
export const DEAD_LETTERS = `${QUEUE}-dlq`;

export const csvOf = (rows: string[]) => [HEADER, ...rows].join("\n");

export async function deliver(bodies: unknown[], queue = QUEUE, attempts = 1): Promise<{ done: string; delaySeconds?: number }[]> {
  const outcomes: { done: string; delaySeconds?: number }[] = [];
  const messages = bodies.map((body, i) => ({
    id: `message-${i}`,
    timestamp: new Date(),
    // A copy, as from a real queue: nothing is shared with the sender.
    body: structuredClone(body),
    attempts,
    ack: () => void (outcomes[i] ??= { done: "ack" }),
    retry: (options?: { delaySeconds?: number }) => void (outcomes[i] ??= { done: "retry", delaySeconds: options?.delaySeconds }),
  }));
  await consumeImports({ queue, messages } as unknown as MessageBatch);
  return outcomes;
}

/** Records an import as the tool does, but returns its messages instead of queueing them, so a test decides when each arrives. */
export async function heldImport(route: { orgId: string; database: string }, user: SignedIn, csv: string, plan: Plan = "team"): Promise<{ importId: string; messages: ImportMessage[] }> {
  const rows = readImportCsv(csv);
  const importId = crypto.randomUUID();
  await forTenant(route, (db) => recordImport(db, route.orgId, { importId, userId: user.userId, fileHash: importId, totalRows: rows.length, plan }), { write: true });
  return { importId, messages: toMessages({ orgId: route.orgId, userId: user.userId, requestId: crypto.randomUUID() }, importId, rows) };
}
