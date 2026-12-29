// What a chat app may ask for, and which tool needs what. The user sees these
// on the consent page and can leave some out.
//
// A scope limits the APP: what this connection may ever do. The role in the
// member table limits the PERSON, and is still checked by every admin tool. A
// call needs both: an admin who gave an app only sales:read can't be removed
// from their own company by it, and a member who allowed company:admin is
// still a member.
import { requireScopes } from "@modelcontextprotocol/server";

export const READ = "sales:read";
export const WRITE = "sales:write";
export const ADMIN = "company:admin";
export const SCOPES = [READ, WRITE, ADMIN];

/** Every tool is here. A tool that isn't can't be registered: scopeFor() throws. */
export const TOOL_SCOPES: Record<string, string> = {
  whoami: READ,
  get_my_plan: READ,
  list_my_companies: READ,
  get_company_settings: READ,
  describe_schema: READ,
  answer_business_question: READ,
  compare_designs: READ,
  list_orders: READ,
  get_sales_summary: READ,
  show_sales_dashboard: READ,
  get_sales_forecast: READ,
  open_order_form: READ,
  view_draft: READ,
  get_import_status: READ,
  get_report_status: READ,
  search_sales_policy: READ,
  find_products: READ,
  list_recent_events: READ,

  create_order: WRITE,
  add_to_draft: WRITE,
  clear_draft: WRITE,
  submit_draft: WRITE,
  generate_sales_report: WRITE,
  start_sales_report: WRITE,
  continue_or_cancel_report: WRITE,

  list_company_members: ADMIN,
  invite_member: ADMIN,
  remove_member: ADMIN,
  update_company_settings: ADMIN,
  update_company_playbook: ADMIN,
  add_policy_document: ADMIN,
  bulk_import_orders: ADMIN,
  approve_report: ADMIN,
  list_audit_log: ADMIN,
  change_plan: ADMIN,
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
