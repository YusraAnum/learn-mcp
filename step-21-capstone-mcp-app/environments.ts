// The environments, in one place: this computer, staging, and the live app
// (RELEASE.md). cloudflare.config.ts builds from this
// list and the check scripts take their addresses from it, so a check can't look
// at one server while a deploy goes to another. No secret is in this file: an ID
// is only a name, and it is useless without a login to the account.

export const ACCOUNT_ID = "e1a1e073625b3f4859034d7fdfcf0b72"; // learn-mcp-4

export interface Environment {
  /** The Worker. */
  worker: string;
  /** Where clients connect. Sign-in tokens are only good for this address. */
  url: string;
  /** Set this to a hostname to use your own domain, and change url to match. */
  domain?: string;
  authDb: string;
  hyperdrive: string;
  /** Counts requests apart from the other environments. */
  rateLimit: string;
}

export const environments = {
  // A copy to try every change on first, with made-up data only.
  staging: {
    worker: "learn-mcp-step-21-staging",
    url: "https://learn-mcp-step-21-staging.learn-mcp-4.workers.dev",
    authDb: "11a6e984-c6a9-4ea2-a06e-7e50632f79be",
    hyperdrive: "67159104cc6f4a7085971bd9b7f651b1",
    rateLimit: "2102",
  },
  // This step's own resources. Never put step 20's IDs here, or this Worker would
  // write to step 20's databases.
  production: {
    worker: "learn-mcp-step-21",
    url: "https://learn-mcp-step-21.learn-mcp-4.workers.dev",
    authDb: "6f0b06f9-2ab4-4858-b5a8-8648df5ba523",
    hyperdrive: "e7482c5b36ed4997967cd574a3d72850",
    rateLimit: "2101",
  },
} satisfies Record<string, Environment>;

export type Deployed = keyof typeof environments;

/** cf dev and the tests: everything is local, so no real ID is here. */
const development: Environment = {
  worker: "learn-mcp-step-21-dev",
  url: "http://localhost:8787",
  authDb: "00000000-0000-0000-0000-000000000000",
  hyperdrive: "00000000000000000000000000000000",
  rateLimit: "2100",
};

/** The environment for a mode. A mode nobody knows stops the build. */
export function environmentFor(mode: string | undefined): Environment {
  if (mode === "production" && !process.env.CI && process.env.PRODUCTION_BY_HAND !== "yes") {
    // cf takes "production" when no mode is given, so a bare cf deploy ends here too.
    throw new Error("The live app is built by GitHub, after the tests and an approval (RELEASE.md). In an emergency: PRODUCTION_BY_HAND=yes.");
  }
  if (mode === "staging" || mode === "production") return environments[mode];
  if (mode === undefined || mode === "development" || mode === "test") return development;
  throw new Error(`Unknown mode "${mode}". Use development, staging or production.`);
}
