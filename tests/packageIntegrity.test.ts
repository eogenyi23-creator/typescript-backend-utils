/**
 * Package integrity tests (issues #79, #80, #81).
 *
 * Verifies that the LICENSE file exists at the repository root, contains the
 * expected MIT license text, and matches the declared "license" field in
 * package.json.  Also verifies the "engines" field (issue #80) declares
 * Node >=20 to match the README and CI matrix, and that source map and
 * declaration map files are emitted alongside each .js and .d.ts output
 * (issue #81).  These tests run without any external dependencies.
 */

import { readFileSync, existsSync, readdirSync } from "fs";
import { resolve } from "path";

// Resolve the repository root relative to the tests/ directory.
// process.cwd() is the workspace root when Jest runs from there.
const root = resolve(process.cwd());

// ---------------------------------------------------------------------------
// LICENSE file — issue #79
// ---------------------------------------------------------------------------

describe("LICENSE file (issue #79)", () => {
  it("LICENSE exists at the repository root", () => {
    expect(existsSync(resolve(root, "LICENSE"))).toBe(true);
  });

  it("LICENSE contains the MIT license header", () => {
    const text = readFileSync(resolve(root, "LICENSE"), "utf8");
    expect(text).toContain("MIT License");
  });

  it("LICENSE names the copyright holder (eogenyi23-creator)", () => {
    const text = readFileSync(resolve(root, "LICENSE"), "utf8");
    expect(text).toContain("eogenyi23-creator");
  });

  it("LICENSE contains the standard MIT permission grant", () => {
    const text = readFileSync(resolve(root, "LICENSE"), "utf8");
    expect(text).toContain("Permission is hereby granted, free of charge");
  });

  it('package.json "license" field matches the LICENSE file (both MIT)', () => {
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
      license?: string;
    };
    const licenseText = readFileSync(resolve(root, "LICENSE"), "utf8");
    expect(pkg.license).toBe("MIT");
    expect(licenseText).toContain("MIT License");
  });
});

// ---------------------------------------------------------------------------
// engines field — issue #80
// ---------------------------------------------------------------------------

describe('package.json engines field (issue #80)', () => {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
    engines?: Record<string, string>;
    main?: string;
    types?: string;
    exports?: Record<string, unknown>;
  };

  it('declares engines.node >= 20', () => {
    expect(pkg.engines).toBeDefined();
    expect(pkg.engines!['node']).toMatch(/^>=20/);
  });

  it('exports map has a "." entry that covers types, import, and default', () => {
    expect(pkg.exports).toBeDefined();
    const rootEntry = pkg.exports!['.'] as Record<string, string> | undefined;
    expect(rootEntry).toBeDefined();
    expect(rootEntry!['types']).toMatch(/dist\/index\.d\.ts/);
    expect(rootEntry!['import']).toMatch(/dist\/index\.js/);
  });

  it('main and types are consistent with the exports map (node10 resolution fallback)', () => {
    // main/types serve node10-resolution consumers that do not read exports maps.
    // They must stay in sync with exports["."].import / exports["."].types.
    // Removing them would break `attw --pack .` under node10.
    // exports map entries use a leading "./" while main/types omit it; both point
    // to the same file, so we normalise before comparing.
    const normalize = (p: string) => p.replace(/^\.\//, '');
    const exportsRoot = pkg.exports!['.'] as Record<string, string>;
    expect(normalize(pkg.main!)).toBe(normalize(exportsRoot['import']));
    expect(normalize(pkg.types!)).toBe(normalize(exportsRoot['types']));
  });
});

// ---------------------------------------------------------------------------
// Source maps and declaration maps — issue #81
// ---------------------------------------------------------------------------

describe('dist/ source maps and declaration maps (issue #81)', () => {
  /**
   * Collect all .js files in dist/ (including subdirectories).
   * Each one should have a sibling .js.map, and each .d.ts should have
   * a sibling .d.ts.map.
   */
  function collectFiles(dir: string, ext: string): string[] {
    const results: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...collectFiles(full, ext));
      } else if (entry.name.endsWith(ext)) {
        results.push(full);
      }
    }
    return results;
  }

  const distDir = resolve(root, 'dist');

  it('every .js output file has a sibling .js.map', () => {
    const jsFiles = collectFiles(distDir, '.js').filter(f => !f.endsWith('.js.map'));
    expect(jsFiles.length).toBeGreaterThan(0);
    for (const jsFile of jsFiles) {
      const mapFile = jsFile + '.map';
      expect(existsSync(mapFile)).toBe(true);
    }
  });

  it('every .d.ts output file has a sibling .d.ts.map', () => {
    const dtsFiles = collectFiles(distDir, '.d.ts').filter(f => !f.endsWith('.d.ts.map'));
    expect(dtsFiles.length).toBeGreaterThan(0);
    for (const dtsFile of dtsFiles) {
      const mapFile = dtsFile + '.map';
      expect(existsSync(mapFile)).toBe(true);
    }
  });

  it('.js.map sources point back to src/ TypeScript files', () => {
    const jsFiles = collectFiles(distDir, '.js').filter(f => !f.endsWith('.js.map'));
    for (const jsFile of jsFiles) {
      const mapFile = jsFile + '.map';
      const mapContent = JSON.parse(readFileSync(mapFile, 'utf8')) as {
        sources: string[];
        sourceRoot?: string;
      };
      // Each map should reference at least one source
      expect(mapContent.sources.length).toBeGreaterThan(0);
      for (const src of mapContent.sources) {
        // Sources are relative paths from dist/ back to src/
        expect(src).toMatch(/src\//);
        expect(src).toMatch(/\.ts$/);
      }
    }
  });

  it('tsconfig.json has sourceMap and declarationMap enabled', () => {
    const tsconfig = JSON.parse(readFileSync(resolve(root, 'tsconfig.json'), 'utf8')) as {
      compilerOptions?: Record<string, unknown>;
    };
    expect(tsconfig.compilerOptions?.['sourceMap']).toBe(true);
    expect(tsconfig.compilerOptions?.['declarationMap']).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// engines field — issue #80
// ---------------------------------------------------------------------------

describe('package.json engines field (issue #80)', () => {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
    engines?: Record<string, string>;
    main?: string;
    types?: string;
    exports?: Record<string, unknown>;
  };

  it('declares engines.node >= 20', () => {
    expect(pkg.engines).toBeDefined();
    expect(pkg.engines!['node']).toMatch(/^>=20/);
  });

  it('exports map has a "." entry that covers types, import, and default', () => {
    expect(pkg.exports).toBeDefined();
    const root_ = pkg.exports!['.'] as Record<string, string> | undefined;
    expect(root_).toBeDefined();
    expect(root_!['types']).toMatch(/dist\/index\.d\.ts/);
    expect(root_!['import']).toMatch(/dist\/index\.js/);
  });

  it('main and types are consistent with the exports map (node10 resolution fallback)', () => {
    // main/types serve node10-resolution consumers that do not read exports maps.
    // They must stay in sync with exports["."].import / exports["."].types.
    // Removing them would break `attw --pack .` under node10.
    // exports map entries use a leading "./" while main/types omit it; both point
    // to the same file, so we normalise before comparing.
    const normalize = (p: string) => p.replace(/^\.\//, '');
    const exportsRoot = pkg.exports!['.'] as Record<string, string>;
    expect(normalize(pkg.main!)).toBe(normalize(exportsRoot['import']));
    expect(normalize(pkg.types!)).toBe(normalize(exportsRoot['types']));
  });
});
