/**
 * Community governance and GitHub template tests (issue #85).
 *
 * Verifies that CODE_OF_CONDUCT.md, .github/ISSUE_TEMPLATE/*, and
 * .github/PULL_REQUEST_TEMPLATE.md exist with the expected sections and
 * checklists, and that CONTRIBUTING.md links to them.
 */

import { existsSync, readFileSync } from "fs";
import { resolve } from "path";

const root = resolve(process.cwd());

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(root, relPath), "utf8");
}

describe("Community governance and GitHub templates (issue #85)", () => {
  it("CODE_OF_CONDUCT.md exists at the repository root and follows Contributor Covenant", () => {
    expect(existsSync(resolve(root, "CODE_OF_CONDUCT.md"))).toBe(true);
    const text = readRepoFile("CODE_OF_CONDUCT.md");
    expect(text).toContain("Contributor Covenant");
    expect(text).toContain("## Our Pledge");
    expect(text).toContain("## Our Standards");
    expect(text).toContain("## Enforcement");
    expect(text).toContain("SECURITY.md");
  });

  it(".github/ISSUE_TEMPLATE/config.yml disables blank issues and links security advisories", () => {
    expect(existsSync(resolve(root, ".github/ISSUE_TEMPLATE/config.yml"))).toBe(true);
    const config = readRepoFile(".github/ISSUE_TEMPLATE/config.yml");
    expect(config).toMatch(/^blank_issues_enabled:\s*false\b/m);
    expect(config).toContain("/security/advisories/new");
  });

  it.each([".github/ISSUE_TEMPLATE/bug_report.md", ".github/ISSUE_TEMPLATE/feature_request.md"])(
    "%s has valid frontmatter and asks for evidence, expected vs actual behaviour, and reproduction",
    (templatePath) => {
      expect(existsSync(resolve(root, templatePath))).toBe(true);
      const content = readRepoFile(templatePath);

      // Frontmatter required by GitHub issue templates
      expect(content).toMatch(/^---\r?\n[\s\S]*?\r?\n---/);
      expect(content).toMatch(/^name:\s*.+/m);
      expect(content).toMatch(/^about:\s*.+/m);
      expect(content).toMatch(/^labels:\s*.+/m);

      // Repository-specific conventions
      expect(content.toLowerCase()).toContain("evidence (file + symbol)");
      expect(content.toLowerCase()).toContain("expected vs actual behaviour");
      expect(content.toLowerCase()).toContain("reproduction");
      expect(content.toLowerCase()).toContain("out of scope");
      expect(content.toLowerCase()).toContain("acceptance criteria");
      expect(content).toContain("docs/claims-audit.md");
    }
  );

  it(".github/PULL_REQUEST_TEMPLATE.md includes the CONTRIBUTING.md check sequence and governance prompts", () => {
    expect(existsSync(resolve(root, ".github/PULL_REQUEST_TEMPLATE.md"))).toBe(true);
    const prTemplate = readRepoFile(".github/PULL_REQUEST_TEMPLATE.md");

    const requiredCommands = [
      "npm run lint",
      "npm run build",
      "npm test",
      "npm run check:examples",
      "npm run check:readme-examples",
      "npm run check:claims",
      "npm run check:config-docs",
      "npm run check:publint",
      "npm run check:attw",
    ];

    for (const cmd of requiredCommands) {
      expect(prTemplate).toContain(`- [ ] \`${cmd}\``);
    }

    expect(prTemplate).toContain("tests/");
    expect(prTemplate).toContain("docs/claims-audit.md");
    expect(prTemplate).toContain("CHANGELOG.md");
    expect(prTemplate).toContain("[Unreleased]");
  });

  it("CONTRIBUTING.md links CODE_OF_CONDUCT.md and references the issue and PR templates", () => {
    const contributing = readRepoFile("CONTRIBUTING.md");
    expect(contributing).toContain("CODE_OF_CONDUCT.md");
    expect(contributing).toContain(".github/ISSUE_TEMPLATE/bug_report.md");
    expect(contributing).toContain(".github/ISSUE_TEMPLATE/feature_request.md");
    expect(contributing).toContain(".github/ISSUE_TEMPLATE/config.yml");
    expect(contributing).toContain(".github/PULL_REQUEST_TEMPLATE.md");
  });
});
