// Three pages for the browser: the plans, and where Stripe sends people back to.
// They are the same for everybody, hold no company's data and run no script.
// They change nothing either: only Stripe's own message does (webhook.ts).
import { BIG_REPORT_CALLS, count, PLANS } from "./plans";

const style = `
  :root { color-scheme: light dark; }
  body { font-family: system-ui, sans-serif; max-width: 34rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5; }
  h1 { font-size: 1.4rem; } table { border-collapse: collapse; width: 100%; margin: 1rem 0; }
  th, td { text-align: left; padding: .5rem .6rem; border-bottom: 1px solid color-mix(in srgb, currentColor 25%, transparent); }
`;

function page(title: string, body: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${style}</style></head><body><h1>${title}</h1>${body}</body></html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}

export function renderBillingPage(request: Request): Response | null {
  if (request.method !== "GET") return null;
  switch (new URL(request.url).pathname) {
    case "/plans": {
      const rows = Object.values(PLANS).map((plan) => `<tr><td>${plan.name}</td><td>$${plan.dollarsPerMonth}</td><td>${count(plan.callsPerMonth)}</td></tr>`).join("");
      return page(
        "Stockroom plans",
        `<table><thead><tr><th>Plan</th><th>A month</th><th>Calls a month</th></tr></thead><tbody>${rows}</tbody></table>
         <p>The calls are for your whole company together, and start again on the first of each month. One question to the assistant is usually one to three calls. A sales report of a year or more counts as ${BIG_REPORT_CALLS}. A call that fails counts as none.</p>
         <p><strong>To change plan,</strong> an admin of your company asks in the chat, for example "Move us to the Pro plan". The assistant gives a link to Stripe's payment page.</p>`,
      );
    }
    case "/billing/done":
      return page("Back from Stripe", "<p>Your plan changes as soon as Stripe confirms it, usually within a few seconds. You can close this page and go back to your chat. Ask \"What plan are we on?\" to see it.</p>");
    case "/billing/cancelled":
      return page("Nothing was paid", "<p>You left the payment page, so your plan stays as it was. You can close this page.</p>");
    default:
      return null;
  }
}
