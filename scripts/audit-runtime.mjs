#!/usr/bin/env node
/**
 * Audits the dependencies a consumer of this package actually inherits
 * (issue #82).
 *
 * `@stellar/stellar-sdk` and `ioredis` are peer dependencies, and this repo
 * installs them as devDependencies for its own tests, so `npm audit
 * --omit=dev` in the repo itself never looks at them. This script builds a
 * throwaway consumer project whose dependencies are this package's
 * `dependencies` plus its `peerDependencies` ranges, resolves a lockfile for
 * it (no install, no lifecycle scripts) and runs `npm audit` on that.
 *
 * Usage:
 *   node scripts/audit-runtime.mjs                  # resolve + audit
 *   node scripts/audit-runtime.mjs --print-manifest # print the consumer manifest only
 *
 * AUDIT_LEVEL (default "low") is passed to `npm audit --audit-level`.
 * Exits with npm audit's status: non-zero when an advisory at or above that
 * level is found.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function consumerManifest(pkg) {
  return {
    name: "runtime-audit-consumer",
    version: "0.0.0",
    private: true,
    dependencies: { ...(pkg.dependencies ?? {}), ...(pkg.peerDependencies ?? {}) },
  };
}

function run(args, cwd) {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  return spawnSync(npm, args, { cwd, stdio: "inherit" }).status ?? 1;
}

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const manifest = consumerManifest(pkg);

if (process.argv.includes("--print-manifest")) {
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  process.exit(0);
}

const names = Object.keys(manifest.dependencies);
if (names.length === 0) {
  console.log("No runtime or peer dependencies to audit.");
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), "runtime-audit-"));
let status = 1;
try {
  writeFileSync(join(dir, "package.json"), JSON.stringify(manifest, null, 2));
  console.log(`Resolving ${names.join(", ")} as a consumer would…`);
  status = run(["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], dir);
  if (status === 0) {
    status = run(["audit", "--omit=dev", `--audit-level=${process.env.AUDIT_LEVEL ?? "low"}`], dir);
  } else {
    console.error("Could not resolve the consumer dependency tree.");
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(status);
