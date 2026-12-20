/**
 * check-config-docs.mjs
 *
 * Verifies that every property of every exported *Config / *Options interface
 * in src/ is documented in docs/configuration.md.
 *
 * Rules:
 * - Scans all .ts files under src/ (excluding testnet/ and tests/).
 * - Finds exported interfaces whose name ends in "Config" or "Options".
 * - For each such interface, extracts all property names (lines matching
 *   /^\s+(\w+)\??\s*:/ inside the interface block).
 * - For each property, checks that the property name appears as a table row
 *   in docs/configuration.md (a Markdown table row starting with `| \`name\``
 *   or `| name `).
 *
 * Usage: node scripts/check-config-docs.mjs
 *
 * Exit 0 — all properties documented.
 * Exit 1 — one or more properties are missing from docs/configuration.md.
 *
 * Surfaces excluded from the check (by design):
 * - testnet/ — not a public API surface.
 * - tests/  — test-only helpers, not user-facing config.
 * - WasmSectionParseResult — output type, not a configuration interface.
 * - Interfaces that have zero properties after parsing (e.g. re-exported types).
 */

import { readFileSync, readdirSync, statSync } from "fs";
import { join, dirname, relative } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Collect all .ts files under dir, excluding testnet/ and tests/ roots. */
function collectSourceFiles(dir) {
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = relative(root, full);
    // Skip testnet and tests at any depth from the scan root
    if (rel.startsWith("testnet") || rel.startsWith("tests")) continue;
    const stat = statSync(full);
    if (stat.isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".d.ts")) {
      files.push(full);
    }
  }
  return files;
}

/**
 * Extracts exported interface names and their property names from TypeScript source.
 *
 * Strategy: scan for lines matching `export interface FooConfig {` or
 * `export interface FooOptions {`, then collect property lines until the
 * matching closing `}`. Handles up to one level of nesting (inner blocks
 * such as JSDoc are skipped by counting braces).
 *
 * Returns Map<interfaceName, string[]> — only Config/Options interfaces.
 */
function extractConfigInterfaces(source) {
  const result = new Map();

  // Match the opening line of an exported Config/Options interface
  const ifaceRe = /^export\s+interface\s+(\w+(?:Config|Options))\s*\{/gm;
  let m;

  while ((m = ifaceRe.exec(source)) !== null) {
    const name = m[1];
    const startPos = m.index + m[0].length;

    // Walk forward tracking brace depth to find the end of the interface body.
    let depth = 1;
    let pos = startPos;
    let body = "";
    while (pos < source.length && depth > 0) {
      const ch = source[pos];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
      if (depth > 0) body += ch;
      pos++;
    }

    // Extract property names from the body.
    // A property line looks like: `  propName?: type;` or `  propName: type;`
    // Skip lines that are just comments, blank, or look like method signatures.
    const propRe = /^\s{1,4}(\w+)\??\s*:/gm;
    const props = [];
    let pm;
    while ((pm = propRe.exec(body)) !== null) {
      const propName = pm[1];
      // Skip lines that are indented deeper than 4 spaces (nested types)
      const lineStart = body.lastIndexOf("\n", pm.index) + 1;
      const indent = pm.index - lineStart;
      if (indent <= 4) {
        props.push(propName);
      }
    }

    if (props.length > 0) {
      result.set(name, props);
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Interfaces excluded from the check by design
// ---------------------------------------------------------------------------

const EXCLUDED_INTERFACES = new Set([
  // Output/result types, not configuration
  "WasmSectionParseResult",
  "RateLimitResult",
  "HorizonEventResult",
  "ArchivedEntryResult",
  "NotFoundResult",
  "CacheResult",
  "WasmManifest",
  "WasmChunkRecord",
  "TransactionRecord",
  "BatcherStatus",
  "SubmitResults",
  "SorobanEntryResult",
  // Framework-agnostic request/response shims — not config
  "RpcRequest",
  "RpcResponse",
  "HorizonEventRequest",
  "HorizonEventResponse",
  "HorizonEventPayload",
  // Internal / callback interfaces
  "IdempotencyStore",
]);

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const srcDir = join(root, "src");
const configDocPath = join(root, "docs", "configuration.md");

const configDoc = readFileSync(configDocPath, "utf8");

// Build a set of all property names documented in configuration.md.
// A documented property appears as a table row: `| \`name\`` or `| name ` at the start of a cell.
const docPropRe = /^\|\s+`?(\w+)`?\s*\|/gm;
const documentedProps = new Set();
let dm;
while ((dm = docPropRe.exec(configDoc)) !== null) {
  documentedProps.add(dm[1]);
}

const sourceFiles = collectSourceFiles(srcDir);

let failed = 0;
const errors = [];

for (const file of sourceFiles) {
  const source = readFileSync(file, "utf8");
  const interfaces = extractConfigInterfaces(source);

  for (const [ifaceName, props] of interfaces) {
    if (EXCLUDED_INTERFACES.has(ifaceName)) continue;

    for (const prop of props) {
      if (!documentedProps.has(prop)) {
        const relFile = relative(root, file);
        errors.push(`  ${relFile} → ${ifaceName}.${prop} is not documented in docs/configuration.md`);
        failed++;
      }
    }
  }
}

if (failed > 0) {
  console.error(`check-config-docs: ${failed} property(ies) missing from docs/configuration.md:\n`);
  for (const e of errors) console.error(e);
  process.exit(1);
}

console.log(`check-config-docs: all Config/Options properties are documented in docs/configuration.md ✓`);
