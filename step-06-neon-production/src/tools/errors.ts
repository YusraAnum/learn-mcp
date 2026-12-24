// A mistake the caller can fix: a stale cursor, an unknown customer, a
// product that isn't in the catalog. Its message is written for the model and
// shown as a recoverable tool error. Never put database rows or SQL in it,
// only what the caller sent and what to do next.
export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}
