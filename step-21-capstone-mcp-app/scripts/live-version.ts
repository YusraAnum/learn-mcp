// Which build is live, and does it get all the traffic?
//   npm run live -- staging              shows it
//   npm run live -- staging <commit>     also fails if it isn't that commit's build
//
// The pipeline names each version after its commit (cf deploy --tag) and runs
// this after the deploy. The smoke check can't tell one build from another.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { environments } from "../environments.ts";

const [name, commit] = process.argv.slice(2);
if (name !== "staging" && name !== "production") throw new Error("Say which one: npm run live -- staging (or production)");
const { worker } = environments[name];

function cf(...args: string[]): unknown {
  const step = join(import.meta.dirname, "..");
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(step, "node_modules/cf/bin/cf"), ...args, "--worker", worker], { cwd: step, encoding: "utf8", timeout: 60_000 });
  if (status !== 0) throw new Error(`cf ${args.join(" ")} failed: ${stderr.trim().split("\n").at(-1)}`);
  return JSON.parse(stdout);
}

interface Version {
  annotations?: Record<string, string>;
}
const { deployments } = cf("workers", "deployments", "list") as { deployments: { versions: { version_id: string; percentage: number }[] }[] };
const live = deployments[0]?.versions ?? []; // newest first
let right = live.length === 1;
for (const { version_id: id, percentage } of live) {
  const tag = (cf("workers", "versions", "get", id) as Version).annotations?.["workers/tag"];
  console.log(`${worker}: ${percentage}% on version ${id}, commit ${tag ?? "not named"}`);
  if (!tag || !commit?.startsWith(tag)) right = false;
}
if (commit) {
  console.log(right ? "pass  this commit's build is live" : `FAIL  ${commit.slice(0, 12)} is not the only build that is live`);
  if (!right) process.exitCode = 1;
}
