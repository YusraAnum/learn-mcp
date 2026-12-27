// The three environments, in one place. cloudflare.config.ts builds from this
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
  staging: {
    worker: "learn-mcp-step-18-staging",
    url: "https://learn-mcp-step-18-staging.learn-mcp-3-a02.workers.dev",
    authDb: "70cb616f-434c-4058-8f9d-6077bca8d487",
    settingsKv: "f9902f71e83b495bb4834001911872f2",
    hyperdrive: "8ecbac9823a943e3be80767ddf8cf360",
    hyperdriveEnterprise: "47700130bbdb4167a570adc38df841a6",
    rateLimit: "1802",
  },
  production: {
    worker: "learn-mcp-step-18",
    url: "https://learn-mcp-step-18.learn-mcp-3-a02.workers.dev",
    authDb: "2472e3b1-0bf1-48d3-bd39-6c741f4e0bed",
    settingsKv: "ffc7b945279a4bc8a4fa91cab892b080",
    hyperdrive: "4967624c30c4492299bd0a9caefb5956",
    hyperdriveEnterprise: "ac75e2be218a4cf89295bec1bbe39bc7",
    rateLimit: "1801",
  },
} satisfies Record<string, Environment>;

export type Deployed = keyof typeof environments;

/** cf dev and the tests: everything is local, so no real ID is here. */
const development: Environment = {
  worker: "learn-mcp-step-18-dev",
  url: "http://localhost:8787",
  authDb: "00000000-0000-0000-0000-000000000000",
  settingsKv: "00000000000000000000000000000000",
  hyperdrive: "00000000000000000000000000000000",
  hyperdriveEnterprise: "00000000000000000000000000000001",
  rateLimit: "1800",
};

/** The environment for a mode. A mode nobody knows stops the build. */
export function environmentFor(mode: string | undefined): Environment {
  if (mode === "production" && !process.env.CI && process.env.PRODUCTION_BY_HAND !== "yes") {
    // cf takes "production" when no mode is given, so a bare cf deploy ends here too.
    throw new Error("Production is built by GitHub, after the tests and an approval (RELEASE.md). By hand, for the very first deploy only: PRODUCTION_BY_HAND=yes.");
  }
  if (mode === "staging" || mode === "production") return environments[mode];
  if (mode === undefined || mode === "development" || mode === "test") return development;
  throw new Error(`Unknown mode "${mode}". Use development, staging or production.`);
}
