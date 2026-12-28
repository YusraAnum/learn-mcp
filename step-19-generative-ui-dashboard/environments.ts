// The two environments, in one place: this computer, and the live server. Step 18
// also had staging. The free plan has no Hyperdrive configs left for a second one,
// so here npm run deploy runs every test first. cloudflare.config.ts builds from this
// list and the check scripts take their addresses from it, so a check can't look
// at one server while a deploy goes to another. No secret is in this file: an ID
// is only a name, and it is useless without a login to the account.

export const ACCOUNT_ID = "a028140068edcc1d6eba5e377126558d"; // learn-mcp-3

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
  /** Counts requests apart from the other environments. */
  rateLimit: string;
}

export const environments = {
  production: {
    worker: "learn-mcp-step-19",
    url: "https://learn-mcp-step-19.learn-mcp-3-a02.workers.dev",
    authDb: "402b4b4b-81cf-4a25-9a00-a4373fe83680",
    settingsKv: "d09aaceb4f9444148d0b4492fc62ccc6",
    hyperdrive: "f7ce0add6cf74b37885aebaa763ade69",
    hyperdriveEnterprise: "0c8770287935449289048f6e5812b797",
    rateLimit: "1901",
  },
} satisfies Record<string, Environment>;

export type Deployed = keyof typeof environments;

/** cf dev and the tests: everything is local, so no real ID is here. */
const development: Environment = {
  worker: "learn-mcp-step-19-dev",
  url: "http://localhost:8787",
  authDb: "00000000-0000-0000-0000-000000000000",
  settingsKv: "00000000000000000000000000000000",
  hyperdrive: "00000000000000000000000000000000",
  hyperdriveEnterprise: "00000000000000000000000000000001",
  rateLimit: "1900",
};

/** The environment for a mode. A mode nobody knows stops the build. */
export function environmentFor(mode: string | undefined): Environment {
  if (mode === "production") return environments[mode];
  if (mode === undefined || mode === "development" || mode === "test") return development;
  throw new Error(`Unknown mode "${mode}". Use development or production.`);
}
