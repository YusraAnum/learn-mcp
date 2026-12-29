// The two environments, in one place: this computer, and the live server. Step 18
// also had staging. The free plan has no Hyperdrive configs left for a second one,
// so here npm run deploy runs every test first. cloudflare.config.ts builds from this
// list and the check scripts take their addresses from it, so a check can't look
// at one server while a deploy goes to another. No secret is in this file: an ID
// is only a name, and it is useless without a login to the account.

export const ACCOUNT_ID = "e1a1e073625b3f4859034d7fdfcf0b72"; // learn-mcp-4

export interface Environment {
  /** The Worker. Its queues and its Workflow start with the same name. */
  worker: string;
  /** Where clients connect. Sign-in tokens are only good for this address. */
  url: string;
  /** Set this to a hostname to use your own domain, and change url to match. */
  domain?: string;
  authDb: string;
  settingsKv: string;
  hyperdrive: string;
  hyperdriveEnterprise: string;
  /** Made by npm run stripe:setup in Stripe's test mode. Not secret. */
  stripe: { pricePro: string; priceTeam: string; portal: string };
  /** "off" hides prices and payment links, for ChatGPT's directory. */
  planLinks: "on" | "off";
  /** Counts requests apart from the other environments. */
  rateLimit: string;
}

export const environments = {
  production: {
    worker: "learn-mcp-step-20",
    url: "https://learn-mcp-step-20.learn-mcp-4.workers.dev",
    authDb: "31eb1fc0-7bf4-4c3f-8e62-68dacea3ea69",
    settingsKv: "490ef61749044109a77e77ec387dfc55",
    hyperdrive: "5bb3a5b435b648d3b3149784ab39b982",
    hyperdriveEnterprise: "b4d9b9aacc25496e8ede130ba1f2fac4",
    stripe: { pricePro: "price_1UrmBJFJjLHlksgynaOT8Tsr", priceTeam: "price_1UrmBKFJjLHlksgyeVBpuzRq", portal: "bpc_1UrmBLFJjLHlksgyxGtFCN0c" },
    planLinks: "on",
    rateLimit: "2001",
  },
} satisfies Record<string, Environment>;

export type Deployed = keyof typeof environments;

/** cf dev and the tests: everything is local, so no real ID is here. */
const development: Environment = {
  worker: "learn-mcp-step-20-dev",
  url: "http://localhost:8787",
  authDb: "00000000-0000-0000-0000-000000000000",
  settingsKv: "00000000000000000000000000000000",
  hyperdrive: "00000000000000000000000000000000",
  hyperdriveEnterprise: "00000000000000000000000000000001",
  stripe: { pricePro: "price_local_pro", priceTeam: "price_local_team", portal: "bpc_local" },
  planLinks: "on",
  rateLimit: "2000",
};

/** The environment for a mode. A mode nobody knows stops the build. */
export function environmentFor(mode: string | undefined): Environment {
  if (mode === "production") return environments[mode];
  if (mode === undefined || mode === "development" || mode === "test") return development;
  throw new Error(`Unknown mode "${mode}". Use development or production.`);
}
