// How the stock, the catalog and the orders are changed: one write at a time,
// after the user's yes where there is something to lose.
import { forTenant, type Db, type TenantRoute } from "../db";
import type { Question } from "../security/question";
import type { TenantContext } from "../tenant/context";
import { type Actor, type Raised, refreshAlerts } from "./alert-rules";
import { ToolInputError } from "./errors";

/** One write for one company at a time, until this transaction ends. Afterwards the alerts fit the new figures. */
export function writeStock<T>(tenant: TenantRoute & Actor, work: (db: Db, refresh: () => Promise<Raised[]>) => Promise<T>): Promise<T> {
  return forTenant(tenant, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('stock:' || $1, 0))", [tenant.orgId]);
    const refresh = () => refreshAlerts(db, tenant);
    const result = await work(db, refresh);
    await refresh();
    return result;
  }, { write: true });
}

/** A change that asks first: the question, built from the data, and the change itself. */
export interface Change<Input, Result> {
  /** null: there is nothing to lose this time. */
  question(db: Db, tenant: TenantContext, input: Input): Promise<Question | null>;
  apply(db: Db, tenant: TenantContext, input: Input): Promise<Result>;
}

/**
 * The two halves that confirmedWrite() in src/index.ts needs. Between the user's
 * yes and the change, a colleague may have recorded something. So the question
 * is built once more under the company's lock, and if it reads differently now,
 * the yes was for something else and nothing is saved.
 */
export function askThenWrite<Input, Result>(change: Change<Input, Result>) {
  let agreed: string | undefined;
  return {
    question: async (tenant: TenantContext, input: Input) => {
      const asked = await forTenant(tenant, (db) => change.question(db, tenant, input));
      agreed = asked?.summary;
      return asked;
    },
    run: (tenant: TenantContext, input: Input) =>
      writeStock(tenant, async (db) => {
        if ((await change.question(db, tenant, input))?.summary !== agreed) {
          throw new ToolInputError("The stock changed at the same moment, so nothing was saved. Call again to ask the user with the new figures.");
        }
        return change.apply(db, tenant, input);
      }),
  };
}
