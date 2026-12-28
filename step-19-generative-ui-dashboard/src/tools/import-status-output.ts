// What get_import_status returns. In a file of its own because the import screen
// (widgets/import-status) uses the same type and must not pull in server code.
import { z } from "zod";

export const importStatusOutput = z.object({
  importId: z.string(),
  startedAt: z.string(),
  state: z.enum(["running", "finished", "refused", "stalled"]),
  finished: z.boolean(),
  totalRows: z.number().int(),
  rowsDone: z.number().int(),
  rowsFailed: z.number().int(),
  rowsWaiting: z.number().int(),
  rowsNotImported: z.number().int(),
  refusedReason: z.string().nullable(),
  failures: z.array(z.object({ reason: z.string(), count: z.number().int(), rows: z.array(z.number().int()) })),
  otherReasons: z.number().int(),
});
export type ImportStatusOutput = z.infer<typeof importStatusOutput>;
