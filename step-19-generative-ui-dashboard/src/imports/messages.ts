// What travels on the queue, and the only code that puts it there.
//
// Every message carries the tenant envelope: which company and user the work
// is for. It proves nothing about what they may do when the message is read;
// the consumer checks that again (consumer.ts).
import { env } from "cloudflare:workers";
import { z } from "zod";
import { inSpan, whose } from "../observability/spans";
import { tenantEnvelopeSchema, toEnvelope, type TenantEnvelope } from "../tenant/names";
import type { CsvRow } from "./csv";

export const ROWS_PER_MESSAGE = 50;

export const importMessageSchema = z.strictObject({
  tenant: tenantEnvelopeSchema,
  importId: z.uuid(),
  rows: z.array(z.strictObject({ row: z.number().int().min(2), cells: z.array(z.string()) })).min(1).max(ROWS_PER_MESSAGE),
});
export type ImportMessage = z.infer<typeof importMessageSchema>;

export function toMessages(tenant: TenantEnvelope, importId: string, rows: CsvRow[]): ImportMessage[] {
  const messages: ImportMessage[] = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_MESSAGE) {
    messages.push({ tenant: toEnvelope(tenant), importId, rows: rows.slice(i, i + ROWS_PER_MESSAGE) });
  }
  return messages;
}

/** One call for all of them: at most 10 messages, under sendBatch's limits of 100 messages and 256 KB. */
export async function sendMessages(messages: ImportMessage[]): Promise<void> {
  const queue = (env as unknown as { ORDER_IMPORTS: Queue<ImportMessage> }).ORDER_IMPORTS;
  if (messages.length === 0) return;
  await inSpan("queue send import", { ...whose(messages[0].tenant), "queue.messages": messages.length }, () => queue.sendBatch(messages.map((body) => ({ body }))));
}
