/**
 * Dependency automation (issue #82).
 *
 * Pins the shape of the Dependabot config, the scheduled audit workflow and
 * the SHA-pinning of every GitHub Action, so none of it silently regresses
 * (e.g. a new workflow step added with a mutable `@v4` tag). Read as text:
 * no YAML parser is a dependency of this package, and the assertions are on
 * the literal configuration GitHub reads.
 */

import { execFileSync } from "child_process";
import { existsSync, readdirSync, readFileSync } from "fs";
import { resolve } from "path";

const root = resolve(process.cwd());
const read = (path: string): string => readFileSync(resolve(root, path), "utf8");
const workflowDir = resolve(root, ".github/workflows");

describe("Dependabot config (issue #82)", () => {
  const config = read(".github/dependabot.yml");

  it("covers the npm and github-actions ecosystems", () => {
    expect(config).toMatch(/package-ecosystem:\s*"npm"/);
    expect(config).toMatch(/package-ecosystem:\s*"github-actions"/);
  });

  it("runs every ecosystem weekly", () => {
    const ecosystems = config.match(/package-ecosystem:/g) ?? [];
    const weekly = config.match(/interval:\s*"weekly"/g) ?? [];
    expect(ecosystems.length).toBe(2);
    expect(weekly.length).toBe(ecosystems.length);
  });

  it("groups the runtime peers apart from dev tooling", () => {
    expect(config).toMatch(
      /runtime-peers:\s*\n\s*patterns:\s*\n\s*- "@stellar\/stellar-sdk"\s*\n\s*- "ioredis"/
    );
    expect(config).toContain("dev-tooling-minor-patch:");
    expect(config).toContain("github-actions:");
  });

  it("does not configure any auto-merge", () => {
    expect(config).not.toMatch(/auto-?merge/i);
  });
});

describe("GitHub Actions are pinned to commit SHAs (issue #82)", () => {
  const workflows = readdirSync(workflowDir).filter((file) => /\.ya?ml$/.test(file));

  it("finds the workflows", () => {
    expect(workflows).toEqual(expect.arrayContaining(["ci.yml", "publish.yml", "audit.yml"]));
  });

  it("every uses: names a full 40-character SHA with a version comment", () => {
    const offenders: string[] = [];
    for (const file of workflows) {
      for (const line of readFileSync(resolve(workflowDir, file), "utf8").split("\n")) {
        const match = line.match(/^\s*(?:-\s*)?uses:\s*(\S+)(.*)$/);
        if (!match) continue;
        const [, ref, rest] = match;
        if (ref.startsWith("./") || ref.startsWith("docker://")) continue;
        if (!/@[0-9a-f]{40}$/.test(ref) || !/#\s*\S+/.test(rest))
          offenders.push(`${file}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("Scheduled dependency audit (issue #82)", () => {
  const workflow = read(".github/workflows/audit.yml");

  it("runs on a weekly schedule and on manual dispatch", () => {
    expect(workflow).toMatch(/schedule:\s*\n\s*- cron: "0 6 \* \* 1"/);
    expect(workflow).toContain("workflow_dispatch:");
  });

  it("audits the runtime-facing tree and the full dev tree", () => {
    expect(workflow).toContain("run: npm audit --omit=dev");
    expect(workflow).toContain("run: node scripts/audit-runtime.mjs");
    expect(workflow).toMatch(/run: npm audit\s*$/m);
  });

  it("reports on pull requests without blocking them", () => {
    const nonBlocking =
      workflow.match(/continue-on-error: \$\{\{ github\.event_name == 'pull_request' \}\}/g) ?? [];
    expect(nonBlocking.length).toBe(2);
  });

  it("is separate from the CI workflow", () => {
    expect(read(".github/workflows/ci.yml")).not.toContain("npm audit");
  });

  it("runs with read-only repository permissions", () => {
    expect(workflow).toMatch(/permissions:\s*\n\s*contents: read/);
  });

  it("audits exactly the peer ranges a consumer inherits", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    const output = execFileSync(
      process.execPath,
      ["scripts/audit-runtime.mjs", "--print-manifest"],
      {
        cwd: root,
        encoding: "utf8",
      }
    );
    const manifest = JSON.parse(output) as {
      private?: boolean;
      dependencies: Record<string, string>;
    };
    expect(manifest.private).toBe(true);
    expect(manifest.dependencies).toEqual({
      ...(pkg.dependencies ?? {}),
      ...(pkg.peerDependencies ?? {}),
    });
    expect(Object.keys(manifest.dependencies)).toEqual(
      expect.arrayContaining(["@stellar/stellar-sdk", "ioredis"])
    );
  });

  it("documents its failure mode in CONTRIBUTING.md", () => {
    const contributing = read("CONTRIBUTING.md");
    expect(contributing).toContain("### Dependency audit");
    expect(contributing).toContain("**Failure mode:**");
    expect(contributing).toContain("continue-on-error");
    expect(existsSync(resolve(root, "scripts/audit-runtime.mjs"))).toBe(true);
  });
});
