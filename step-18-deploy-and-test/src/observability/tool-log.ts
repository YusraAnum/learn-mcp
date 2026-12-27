// One line in Workers Logs for every tool call, as JSON, so it can be searched
// and counted: which tool, for whom, how it ended and how long it took.
//
// It never holds the input, the answer, a name, an email or an error's message.
// The audit log (src/security/audit.ts) is the lasting record for the company's
// admins. This line is for us: it adds the time and the kind of error.
import type { Outcome } from "../security/audit";
import { failure } from "./spans";

export interface ToolCall {
  org: string;
  user: string;
  requestId: string;
  tool: string;
  outcome: Outcome;
  /**
   * A Worker's clock only moves while it waits for something, so this is the
   * time spent waiting (the database, a queue, the embeddings model).
   */
  ms: number;
}

export function logToolCall(call: ToolCall, error?: unknown): void {
  const { name, code } = failure(error);
  const line = JSON.stringify({ event: "tool_call", ...call, ...(error !== undefined && { error: name, code }) });
  // Only what is broken on our side is an error. A refusal is the server working.
  if (call.outcome === "failed") console.error(line);
  else console.log(line);
}
