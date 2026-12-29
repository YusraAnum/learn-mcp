// Whether this server may show plans and payment links at all.
//
// OpenAI's rules for a listed ChatGPT plugin (section 5.1) forbid showing plans,
// promoting an upgrade or linking to a payment page. A Worker deployed for that
// listing sets PLAN_LINKS to "off": every limit stays, and the links, the prices
// and the change_plan tool are gone. See DISTRIBUTION.md.
import { env } from "cloudflare:workers";

const settings = () => env as unknown as { PLAN_LINKS?: string; BETTER_AUTH_URL: string };

/** Only "on" shows them: a typing mistake hides a link, it doesn't break a rule. */
export const linksShown = (): boolean => settings().PLAN_LINKS === "on";
export const plansUrl = (): string => `${settings().BETTER_AUTH_URL}/plans`;
/** Where Stripe sends the browser afterwards. */
export const returnUrl = (page: "done" | "cancelled"): string => `${settings().BETTER_AUTH_URL}/billing/${page}`;
