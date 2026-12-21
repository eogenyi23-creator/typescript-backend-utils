/**
 * Package integrity tests (issue #79).
 *
 * Verifies that the LICENSE file exists at the repository root, contains the
 * expected MIT license text, and matches the declared "license" field in
 * package.json.  These tests run without any external dependencies.
 */

import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';

// Resolve the repository root relative to the tests/ directory.
// process.cwd() is the workspace root when Jest runs from there.
const root = resolve(process.cwd());

// ---------------------------------------------------------------------------
// LICENSE file — issue #79
// ---------------------------------------------------------------------------

describe('LICENSE file (issue #79)', () => {
  it('LICENSE exists at the repository root', () => {
    expect(existsSync(resolve(root, 'LICENSE'))).toBe(true);
  });

  it('LICENSE contains the MIT license header', () => {
    const text = readFileSync(resolve(root, 'LICENSE'), 'utf8');
    expect(text).toContain('MIT License');
  });

  it('LICENSE names the copyright holder (eogenyi23-creator)', () => {
    const text = readFileSync(resolve(root, 'LICENSE'), 'utf8');
    expect(text).toContain('eogenyi23-creator');
  });

  it('LICENSE contains the standard MIT permission grant', () => {
    const text = readFileSync(resolve(root, 'LICENSE'), 'utf8');
    expect(text).toContain('Permission is hereby granted, free of charge');
  });

  it('package.json "license" field matches the LICENSE file (both MIT)', () => {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      license?: string;
    };
    const licenseText = readFileSync(resolve(root, 'LICENSE'), 'utf8');
    expect(pkg.license).toBe('MIT');
    expect(licenseText).toContain('MIT License');
  });
});
