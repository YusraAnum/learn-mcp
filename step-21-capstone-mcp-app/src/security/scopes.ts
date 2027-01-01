// What a chat app may ask for, and which tool needs what. The user sees these
// on the consent page and can leave some out.
//
// A scope limits the APP: what this connection may ever do. The role in the
// member table limits the PERSON, and is still checked by every admin tool. A
// call needs both: an admin who gave an app only stock:read can't be removed
// from their own company by it, and a member who allowed company:admin is
// still a member.
import { requireScopes } from "@modelcontextprotocol/server";

export const READ = "stock:read";
export const WRITE = "stock:write";
export const ADMIN = "company:admin";
export const SCOPES = [READ, WRITE, ADMIN];

/** Every tool is here. A tool that isn't can't be registered: scopeFor() throws. */
export const TOOL_SCOPES: Record<string, string> = {
  whoami: READ,
  list_my_companies: READ,

  list_company_members: ADMIN,
  invite_member: ADMIN,
  remove_member: ADMIN,
  list_audit_log: ADMIN,

  get_stock_level: READ,
  get_low_stock_products: READ,
  list_stock_history: READ,
  list_stock_requests: READ,
  list_suppliers: READ,
  get_reorder_settings: READ,
  get_shop_settings: READ,
  list_alerts: READ,
  list_purchase_orders: READ,
  get_purchase_order: READ,
  show_week_dashboard: READ,
  open_reorder_form: READ, // it saves nothing

  record_daily_sales: WRITE,
  receive_goods: WRITE,
  request_stock_adjustment: WRITE,
  create_purchase_order: WRITE,

  decide_stock_request: ADMIN,
  approve_purchase_order: ADMIN,
  cancel_order_remainder: ADMIN,
  set_reorder_level: ADMIN,
  set_buffer_days: ADMIN,
  mark_alerts_read: ADMIN,
  save_product: ADMIN,
  save_supplier: ADMIN,
};

/**
 * The SDK's per-tool check. It compares the scopes in the verified token with
 * the one this tool needs, before the tool runs, and answers 403
 * insufficient_scope naming the missing one, so the app can ask the user for
 * it. It knows nothing about roles or companies: those stay with us.
 */
export function scopeFor(tool: string, refused: () => void) {
  const scope = TOOL_SCOPES[tool];
  if (!scope) throw new Error(`${tool} has no scope. Add it to TOOL_SCOPES.`);
  const check = requireScopes(scope);
  return (context: Parameters<typeof check>[0]) => {
    const challenge = check(context);
    if (challenge) refused();
    return challenge;
  };
}
