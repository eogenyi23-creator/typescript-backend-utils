/**
 * Tests for the Soroban WASM upload pipeline.
 */

import { writeFile, mkdir, rm, readdir, readFile, symlink } from "fs/promises";
import { existsSync } from "fs";
import { join, resolve } from "path";
import { createHash } from "crypto";
import { tmpdir } from "os";
import {
  validateWasmPath,
  verifyWasmChunkIntegrity,
  processWasm,
  parseWasmSections,
  WasmPipeline,
  WasmPipelineConfig,
  WasmChunkRecord,
} from "../src/wasmPipeline.js";

// ---------------------------------------------------------------------------
// WASM magic bytes
// ---------------------------------------------------------------------------

const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]); // \0asm
const WASM_VERSION = Buffer.from([0x01, 0x00, 0x00, 0x00]);

// ---------------------------------------------------------------------------
// WebAssembly binary helpers (for section parser tests)
// ---------------------------------------------------------------------------

/** Encodes a number as an unsigned LEB128 byte sequence. */
function uLEB128(value: number): number[] {
  const bytes: number[] = [];
  do {
    let byte = value & 0x7f;
    value >>>= 7;
    if (value !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (value !== 0);
  return bytes;
}

/** Encodes a UTF-8 string as a LEB128-prefixed byte vector. */
function nameVec(name: string): number[] {
  const encoded = Buffer.from(name, "utf8");
  return [...uLEB128(encoded.length), ...encoded];
}

/**
 * Builds a minimal valid WASM module with an optional list of custom section names.
 * Custom sections carry only their name; the content is empty.
 */
function buildWasmModule(customSectionNames: string[] = []): Buffer {
  const sections: number[] = [];
  for (const name of customSectionNames) {
    const payload = nameVec(name); // content is empty after the name
    const section = [0x00, ...uLEB128(payload.length), ...payload];
    sections.push(...section);
  }
  return Buffer.from([...WASM_MAGIC, ...WASM_VERSION, ...sections]);
}

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const SANDBOX = join(tmpdir(), `wasm-sandbox-${process.pid}`);
const OUTPUT = join(tmpdir(), `wasm-output-${process.pid}`);

function makeConfig(overrides?: Partial<WasmPipelineConfig>): WasmPipelineConfig {
  return { sandboxDir: SANDBOX, outputDir: OUTPUT, chunkSize: 4096, ...overrides };
}

/** Creates a minimal valid WASM binary with magic header + padding */
async function createFakeWasm(name: string, size = 256): Promise<string> {
  const buf = Buffer.alloc(size);
  WASM_MAGIC.copy(buf, 0); // first 4 bytes are valid WASM magic
  buf.writeUInt32LE(1, 4); // WASM version = 1
  const path = join(SANDBOX, name);
  await writeFile(path, buf);
  return path;
}

/** Creates a non-WASM binary file */
async function createNonWasm(name: string): Promise<string> {
  const path = join(SANDBOX, name);
  await writeFile(path, Buffer.from("not a wasm file, just text"));
  return path;
}

function expectedSha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

beforeAll(async () => {
  await mkdir(SANDBOX, { recursive: true });
  await mkdir(OUTPUT, { recursive: true });
});

afterAll(async () => {
  await rm(SANDBOX, { recursive: true, force: true });
  await rm(OUTPUT, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// validateWasmPath
// ---------------------------------------------------------------------------

describe("validateWasmPath", () => {
  it("returns the resolved safe path for a valid WASM filename", () => {
    const result = validateWasmPath(SANDBOX, "my_contract.wasm");
    expect(result).toBe(resolve(SANDBOX, "my_contract.wasm"));
  });

  it("throws on directory traversal with ../", () => {
    expect(() => validateWasmPath(SANDBOX, "../etc/passwd")).toThrow(/traversal/i);
  });

  it("throws on absolute path outside sandbox", () => {
    expect(() => validateWasmPath(SANDBOX, "/etc/passwd")).toThrow(/traversal/i);
  });

  it("allows deeply nested paths within sandbox", () => {
    expect(validateWasmPath(SANDBOX, "target/wasm32/release/contract.wasm")).toBe(
      resolve(SANDBOX, "target/wasm32/release/contract.wasm")
    );
  });

  it("rejects a sibling directory that shares a name prefix with the sandbox", () => {
    // /tmp/sandbox-evil should NOT pass a startsWith("/tmp/sandbox") check,
    // but path.relative-based containment correctly rejects it.
    const evilSibling = join(tmpdir(), `wasm-sandbox-${process.pid}-evil`, "file.wasm");
    expect(() => validateWasmPath(SANDBOX, evilSibling)).toThrow(/traversal/i);
  });

  it("rejects a symlink inside the sandbox that points outside it (skipped on Windows)", async () => {
    if (process.platform === "win32") return;

    const outsideFile = join(tmpdir(), `outside-target-${process.pid}.wasm`);
    const symlinkInSandbox = join(SANDBOX, "symlink-escape.wasm");
    await writeFile(outsideFile, Buffer.from([0x00, 0x61, 0x73, 0x6d]));
    try {
      await symlink(outsideFile, symlinkInSandbox);
      expect(() => validateWasmPath(SANDBOX, "symlink-escape.wasm")).toThrow(/traversal/i);
    } finally {
      await rm(outsideFile, { force: true });
      await rm(symlinkInSandbox, { force: true });
    }
  });

  // Note: path.relative is used for containment — no hard-coded "/" separator —
  // so this check works on both POSIX and Windows path formats.  On Windows,
  // path.relative uses "\" but isAbsolute / ".." detection is separator-agnostic.
  it("uses path.relative for containment — no hard-coded path separator", () => {
    // A path that is exactly the sandbox itself is a degenerate case; a file
    // *inside* the sandbox produces a relative path with no ".." prefix.
    const inside = resolve(SANDBOX, "sub", "contract.wasm");
    const result = validateWasmPath(SANDBOX, "sub/contract.wasm");
    expect(result).toBe(inside);
  });
});

// ---------------------------------------------------------------------------
// verifyWasmChunkIntegrity
// ---------------------------------------------------------------------------

describe("verifyWasmChunkIntegrity", () => {
  it("returns true for contiguous chunks covering the file", () => {
    const chunks: WasmChunkRecord[] = [
      { index: 0, byteOffset: 0, byteLength: 100, compressedSize: 90 },
      { index: 1, byteOffset: 100, byteLength: 100, compressedSize: 85 },
    ];
    expect(verifyWasmChunkIntegrity(chunks, 200)).toBe(true);
  });

  it("returns false when total size mismatches", () => {
    const chunks: WasmChunkRecord[] = [
      { index: 0, byteOffset: 0, byteLength: 100, compressedSize: 90 },
    ];
    expect(verifyWasmChunkIntegrity(chunks, 200)).toBe(false);
  });

  it("returns false when chunks have gaps", () => {
    const chunks: WasmChunkRecord[] = [
      { index: 0, byteOffset: 0, byteLength: 100, compressedSize: 90 },
      { index: 1, byteOffset: 150, byteLength: 100, compressedSize: 85 }, // gap
    ];
    expect(verifyWasmChunkIntegrity(chunks, 250)).toBe(false);
  });

  it("returns true for an empty WASM file", () => {
    expect(verifyWasmChunkIntegrity([], 0)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// processWasm
// ---------------------------------------------------------------------------

describe("processWasm", () => {
  describe("basic functionality", () => {
    it("processes a WASM file and returns a manifest", async () => {
      await createFakeWasm("contract.wasm", 512);
      const manifest = await processWasm("contract.wasm", makeConfig());
      expect(manifest.fileName).toBe("contract.wasm");
      expect(manifest.extension).toBe(".wasm");
      expect(manifest.totalBytes).toBe(512);
      expect(manifest.sha256).toHaveLength(64);
      expect(manifest.integrityVerified).toBe(true);
      expect(manifest.wasmMagicValid).toBe(true);
    });

    it("computes SHA-256 matching `stellar contract install` wasm-hash", async () => {
      const buf = Buffer.alloc(256);
      WASM_MAGIC.copy(buf, 0);
      await writeFile(join(SANDBOX, "hash-test.wasm"), buf);
      const manifest = await processWasm("hash-test.wasm", makeConfig());
      expect(manifest.sha256).toBe(expectedSha256(buf));
    });

    it("splits a large WASM file into multiple chunks", async () => {
      await createFakeWasm("large.wasm", 10_000);
      const manifest = await processWasm("large.wasm", makeConfig({ chunkSize: 4096 }));
      expect(manifest.chunkCount).toBeGreaterThan(1);
      expect(manifest.integrityVerified).toBe(true);
    });
  });

  describe("WASM magic byte validation", () => {
    it("sets wasmMagicValid=true for a valid WASM binary", async () => {
      await createFakeWasm("valid.wasm", 256);
      const manifest = await processWasm("valid.wasm", makeConfig());
      expect(manifest.wasmMagicValid).toBe(true);
    });

    it("sets wasmMagicValid=false for a non-WASM binary", async () => {
      await createNonWasm("not-wasm.wasm");
      const manifest = await processWasm("not-wasm.wasm", makeConfig());
      expect(manifest.wasmMagicValid).toBe(false);
    });

    it("skips magic validation when validateMagic=false", async () => {
      await createNonWasm("skip-magic.wasm");
      const manifest = await processWasm("skip-magic.wasm", makeConfig({ validateMagic: false }));
      expect(manifest.wasmMagicValid).toBe(true); // skipped = treated as valid
    });

    it("non-WASM file: wasmMagicValid is false but integrityVerified is true (chunks cover the file)", async () => {
      // A plain text file has valid chunk coverage but no WASM magic bytes.
      // This pins the documented distinction: wasmMagicValid tells you whether
      // the file is WebAssembly; integrityVerified only says the byte ranges add up.
      await createNonWasm("text-not-wasm.wasm");
      const manifest = await processWasm("text-not-wasm.wasm", makeConfig());
      expect(manifest.wasmMagicValid).toBe(false);
      expect(manifest.integrityVerified).toBe(true);
    });
  });

  describe("security: path traversal prevention", () => {
    it("throws for directory traversal paths", async () => {
      await expect(processWasm("../etc/passwd", makeConfig())).rejects.toThrow(/traversal/i);
    });

    it("throws for absolute paths outside sandbox", async () => {
      await expect(processWasm("/tmp/exploit.wasm", makeConfig())).rejects.toThrow(/traversal/i);
    });
  });

  describe("error handling", () => {
    it("throws for non-existent WASM file", async () => {
      await expect(processWasm("nonexistent.wasm", makeConfig())).rejects.toThrow(/not found/i);
    });
  });

  describe("manifest output", () => {
    it("writes a valid JSON manifest file to outputDir", async () => {
      await createFakeWasm("manifest-test.wasm", 256);
      await processWasm("manifest-test.wasm", makeConfig());
      const files = await readdir(OUTPUT);
      const manifests = files.filter(
        (f) => f.startsWith("manifest-test.wasm") && f.endsWith(".manifest.json")
      );
      expect(manifests.length).toBeGreaterThan(0);
      const content = JSON.parse(await readFile(join(OUTPUT, manifests[0]), "utf8"));
      expect(content.sha256).toHaveLength(64);
      expect(content.wasmMagicValid).toBe(true);
      expect(content.integrityVerified).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// WasmPipeline class (OO interface + validate() method)
// ---------------------------------------------------------------------------

describe("WasmPipeline class", () => {
  it("process() delegates to processWasm and returns a manifest", async () => {
    await createFakeWasm("pipeline-test.wasm", 512);
    const pipeline = new WasmPipeline({ sandboxDir: SANDBOX, outputDir: OUTPUT });
    const manifest = await pipeline.process("pipeline-test.wasm");
    expect(manifest.fileName).toBe("pipeline-test.wasm");
    expect(manifest.totalBytes).toBe(512);
    expect(manifest.wasmMagicValid).toBe(true);
  });

  describe("validate()", () => {
    it("passes for a valid WASM binary", async () => {
      await createFakeWasm("validate-valid.wasm", 256);
      const pipeline = new WasmPipeline({ sandboxDir: SANDBOX });
      await expect(pipeline.validate("validate-valid.wasm")).resolves.toBeUndefined();
    });

    it("throws for a non-WASM binary", async () => {
      await createNonWasm("validate-invalid.wasm");
      const pipeline = new WasmPipeline({ sandboxDir: SANDBOX });
      await expect(pipeline.validate("validate-invalid.wasm")).rejects.toThrow(/magic bytes/i);
    });

    it("throws for a file that is too small to hold magic bytes", async () => {
      const tinyPath = join(SANDBOX, "tiny.wasm");
      await writeFile(tinyPath, Buffer.from([0x00, 0x61])); // only 2 bytes
      const pipeline = new WasmPipeline({ sandboxDir: SANDBOX });
      await expect(pipeline.validate("tiny.wasm")).rejects.toThrow(/too small/i);
    });

    it("throws for a directory traversal path", async () => {
      const pipeline = new WasmPipeline({ sandboxDir: SANDBOX });
      await expect(pipeline.validate("../etc/passwd")).rejects.toThrow(/traversal/i);
    });

    it("throws for a non-existent file", async () => {
      const pipeline = new WasmPipeline({ sandboxDir: SANDBOX });
      await expect(pipeline.validate("does-not-exist.wasm")).rejects.toThrow(/not found/i);
    });

    it("throws when requireSorobanSections=true and the binary has no Soroban sections", async () => {
      // A plain WASM binary without Soroban custom sections.
      const plainWasm = buildWasmModule([]);
      const plainPath = join(SANDBOX, "plain.wasm");
      await writeFile(plainPath, plainWasm);
      const pipeline = new WasmPipeline({ sandboxDir: SANDBOX, requireSorobanSections: true });
      await expect(pipeline.validate("plain.wasm")).rejects.toThrow(/contractspecv0/i);
    });

    it("passes when requireSorobanSections=true and all three sections are present", async () => {
      const sorobanWasm = buildWasmModule([
        "contractspecv0",
        "contractenvmetav0",
        "contractmetav0",
      ]);
      const sorobanPath = join(SANDBOX, "soroban-full.wasm");
      await writeFile(sorobanPath, sorobanWasm);
      const pipeline = new WasmPipeline({ sandboxDir: SANDBOX, requireSorobanSections: true });
      await expect(pipeline.validate("soroban-full.wasm")).resolves.toBeUndefined();
    });
  });
});

// ---------------------------------------------------------------------------
// parseWasmSections — unit tests with in-test byte arrays
// ---------------------------------------------------------------------------

describe("parseWasmSections", () => {
  describe("valid module with Soroban sections", () => {
    it("detects all three Soroban custom sections", () => {
      const buf = buildWasmModule(["contractspecv0", "contractenvmetav0", "contractmetav0"]);
      const result = parseWasmSections(buf);
      expect(result.wasmVersionValid).toBe(true);
      expect(result.customSections).toContain("contractspecv0");
      expect(result.customSections).toContain("contractenvmetav0");
      expect(result.customSections).toContain("contractmetav0");
      // No missing-contractspecv0 warning since it is present.
      expect(result.warnings.some((w) => w.includes("contractspecv0"))).toBe(false);
    });

    it("reports no warnings for a module with contractspecv0", () => {
      const buf = buildWasmModule(["contractspecv0"]);
      const result = parseWasmSections(buf);
      expect(result.warnings).toHaveLength(0);
    });
  });

  describe("valid module without Soroban sections", () => {
    it("returns empty customSections for a minimal module with no custom sections", () => {
      const buf = buildWasmModule([]);
      const result = parseWasmSections(buf);
      expect(result.wasmVersionValid).toBe(true);
      expect(result.customSections).toHaveLength(0);
    });

    it("adds a warning when contractspecv0 is absent", () => {
      const buf = buildWasmModule([]);
      const result = parseWasmSections(buf);
      expect(result.warnings.some((w) => w.includes("contractspecv0"))).toBe(true);
    });
  });

  describe("empty module (8-byte header only)", () => {
    it("parses an 8-byte header with no sections", () => {
      const buf = Buffer.from([...WASM_MAGIC, ...WASM_VERSION]);
      const result = parseWasmSections(buf);
      expect(result.wasmVersionValid).toBe(true);
      expect(result.customSections).toHaveLength(0);
    });
  });

  describe("truncated LEB128", () => {
    it("adds a warning for a truncated section size (never throws)", () => {
      // Header + section id byte + truncated LEB128 (high bit set, no terminator).
      const buf = Buffer.from([...WASM_MAGIC, ...WASM_VERSION, 0x01, 0x80 /* truncated LEB128 */]);
      let result!: ReturnType<typeof parseWasmSections>;
      expect(() => {
        result = parseWasmSections(buf);
      }).not.toThrow();
      expect(result.warnings.some((w) => /truncated|malformed/i.test(w))).toBe(true);
    });
  });

  describe("section size past end of file", () => {
    it("adds a warning and does not throw when declared size exceeds buffer length", () => {
      // Header + section id 0 + LEB128 size 0xFF (255 bytes) + empty buffer.
      const buf = Buffer.from([...WASM_MAGIC, ...WASM_VERSION, 0x00, 0xff, 0x00]);
      let result!: ReturnType<typeof parseWasmSections>;
      expect(() => {
        result = parseWasmSections(buf);
      }).not.toThrow();
      expect(result.warnings.some((w) => /size|remain/i.test(w))).toBe(true);
    });
  });

  describe("buffer too short for header", () => {
    it("returns wasmVersionValid=false with a warning for a 4-byte buffer", () => {
      const buf = Buffer.from([0x00, 0x61, 0x73, 0x6d]);
      const result = parseWasmSections(buf);
      expect(result.wasmVersionValid).toBe(false);
      expect(result.warnings.length).toBeGreaterThan(0);
    });

    it("returns wasmVersionValid=false with a warning for an empty buffer", () => {
      const result = parseWasmSections(Buffer.alloc(0));
      expect(result.wasmVersionValid).toBe(false);
      expect(result.warnings.length).toBeGreaterThan(0);
    });
  });

  describe("wrong magic bytes", () => {
    it("returns wasmVersionValid=false for a non-WASM buffer", () => {
      const buf = Buffer.from("not wasm at all");
      const result = parseWasmSections(buf);
      expect(result.wasmVersionValid).toBe(false);
      expect(result.warnings.some((w) => /magic/i.test(w))).toBe(true);
    });
  });

  describe("huge declared size", () => {
    it("adds a warning and does not throw for a huge declared section size", () => {
      // Section id 0, then LEB128 encoding of 0x7FFFFFFF (max 32-bit signed).
      // Bytes: 0xFF 0xFF 0xFF 0xFF 0x07 encodes 2147483647.
      const hugeLEB = [0xff, 0xff, 0xff, 0xff, 0x07];
      const buf = Buffer.from([...WASM_MAGIC, ...WASM_VERSION, 0x00, ...hugeLEB]);
      let result!: ReturnType<typeof parseWasmSections>;
      expect(() => {
        result = parseWasmSections(buf);
      }).not.toThrow();
      expect(result.warnings.length).toBeGreaterThan(0);
    });
  });

  describe("fuzz-style: 200 seeded random buffers never throw", () => {
    it("never throws on any random 0–512 byte buffer", () => {
      // Simple LCG seeded PRNG for reproducibility.
      let seed = 0xdeadbeef;
      function nextByte(): number {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed & 0xff;
      }

      for (let i = 0; i < 200; i++) {
        const size = nextByte() * 2; // 0–510 bytes
        const buf = Buffer.alloc(size);
        for (let j = 0; j < size; j++) buf[j] = nextByte();
        expect(() => parseWasmSections(buf)).not.toThrow();
      }
    });
  });

  describe("processWasm section fields", () => {
    it("populates hasContractSpec, hasContractEnvMeta, hasContractMeta in the manifest", async () => {
      const sorobanWasm = buildWasmModule([
        "contractspecv0",
        "contractenvmetav0",
        "contractmetav0",
      ]);
      const sorobanPath = join(SANDBOX, "soroban-manifest.wasm");
      await writeFile(sorobanPath, sorobanWasm);
      const manifest = await processWasm("soroban-manifest.wasm", makeConfig());
      expect(manifest.hasContractSpec).toBe(true);
      expect(manifest.hasContractEnvMeta).toBe(true);
      expect(manifest.hasContractMeta).toBe(true);
      expect(manifest.customSections).toContain("contractspecv0");
      expect(manifest.wasmVersionValid).toBe(true);
    });

    it("sets hasContractSpec=false and adds a warning for a plain WASM module", async () => {
      const plainWasm = buildWasmModule([]);
      const plainPath = join(SANDBOX, "plain-manifest.wasm");
      await writeFile(plainPath, plainWasm);
      const manifest = await processWasm("plain-manifest.wasm", makeConfig());
      expect(manifest.hasContractSpec).toBe(false);
      expect(manifest.warnings.some((w) => w.includes("contractspecv0"))).toBe(true);
    });

    // CI contract fixture test: when the kv-test WASM has been built by CI,
    // hasContractSpec should be true.  Skip locally if the file is absent.
    it("CI contract: kv-test WASM reports hasContractSpec=true (skipped when build tool is missing)", async () => {
      const kvWasm = join(
        __dirname,
        "..",
        "testnet",
        "contract",
        "kv-test",
        "target",
        "wasm32v1-none",
        "release",
        "kv_test.wasm"
      );
      if (!existsSync(kvWasm)) {
        // Build tool absent; skip gracefully.
        return;
      }
      const kvSandbox = join(kvWasm, "..", "..", "..", "..", "..");
      const pipeline = new WasmPipeline({ sandboxDir: kvSandbox });
      const manifest = await pipeline.process("target/wasm32v1-none/release/kv_test.wasm");
      expect(manifest.hasContractSpec).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// processWasm — chunkSize validation and manifest control (#59)
// ---------------------------------------------------------------------------

describe("processWasm — chunkSize validation", () => {
  it("throws TypeError for chunkSize: 0", async () => {
    await createFakeWasm("chunk-zero.wasm");
    await expect(processWasm("chunk-zero.wasm", makeConfig({ chunkSize: 0 }))).rejects.toThrow(
      TypeError
    );
    await expect(processWasm("chunk-zero.wasm", makeConfig({ chunkSize: 0 }))).rejects.toThrow(
      /chunkSize/
    );
  });

  it("throws TypeError for chunkSize: -1", async () => {
    await createFakeWasm("chunk-neg.wasm");
    await expect(processWasm("chunk-neg.wasm", makeConfig({ chunkSize: -1 }))).rejects.toThrow(
      TypeError
    );
  });

  it("throws TypeError for chunkSize: NaN", async () => {
    await createFakeWasm("chunk-nan.wasm");
    await expect(processWasm("chunk-nan.wasm", makeConfig({ chunkSize: NaN }))).rejects.toThrow(
      TypeError
    );
  });

  it("throws TypeError for chunkSize: 1.5 (non-integer)", async () => {
    await createFakeWasm("chunk-float.wasm");
    await expect(processWasm("chunk-float.wasm", makeConfig({ chunkSize: 1.5 }))).rejects.toThrow(
      TypeError
    );
  });

  it("rejects pathological chunkSize values below 4096 bytes with a TypeError naming chunkSize", async () => {
    await createFakeWasm("chunk-pathological.wasm");
    for (const chunkSize of [1, 512, 1024, 4095]) {
      const err = await processWasm("chunk-pathological.wasm", makeConfig({ chunkSize })).catch(
        (e: unknown) => e
      );
      expect(err).toBeInstanceOf(TypeError);
      expect((err as Error).message).toMatch(/chunkSize/);
      expect((err as Error).message).toMatch(/at least 4096 bytes/);
      expect((err as Error).message).toMatch(/manifest record/i);
    }
  });

  it("accepts chunkSize: 4096 (minimum boundary)", async () => {
    await createFakeWasm("chunk-min.wasm");
    const result = await processWasm("chunk-min.wasm", makeConfig({ chunkSize: 4096 }));
    expect(result.chunkCount).toBe(1);
    expect(result.wasmMagicValid).toBe(true);
  });

  it("accepts chunkSize: 65536 (default value)", async () => {
    await createFakeWasm("chunk-default.wasm");
    const result = await processWasm("chunk-default.wasm", makeConfig({ chunkSize: 65_536 }));
    expect(result.wasmMagicValid).toBe(true);
  });

  it("realistic chunkSize produces one record per chunk with byte-exact chunk list", async () => {
    const fixture = Buffer.alloc(10_000);
    for (let i = 0; i < fixture.length; i++) fixture[i] = i % 251;
    WASM_MAGIC.copy(fixture, 0);
    fixture.writeUInt32LE(1, 4); // WASM version 1 (little-endian 0x01000000)
    await writeFile(join(SANDBOX, "chunk-records.wasm"), fixture);

    const manifest = await processWasm(
      "chunk-records.wasm",
      makeConfig({ chunkSize: 4096, writeManifest: false })
    );

    expect(manifest.chunkCount).toBe(3);
    expect(manifest.chunks).toHaveLength(3);
    expect(manifest.integrityVerified).toBe(true);
    expect(manifest.sha256).toBe(expectedSha256(fixture));
    expect(
      manifest.chunks.map(({ index, byteOffset, byteLength }) => ({
        index,
        byteOffset,
        byteLength,
      }))
    ).toEqual([
      { index: 0, byteOffset: 0, byteLength: 4096 },
      { index: 1, byteOffset: 4096, byteLength: 4096 },
      { index: 2, byteOffset: 8192, byteLength: 1808 },
    ]);
    for (const chunk of manifest.chunks) {
      expect(chunk.compressedSize).toBeGreaterThan(0);
    }
    const chunkBytes = Buffer.concat(
      manifest.chunks.map((chunk) =>
        fixture.subarray(chunk.byteOffset, chunk.byteOffset + chunk.byteLength)
      )
    );
    expect(chunkBytes.equals(fixture)).toBe(true);
  });
});

describe("processWasm — writeManifest and manifestName", () => {
  it("writeManifest: false — no manifest file created", async () => {
    await createFakeWasm("no-manifest.wasm");
    const before = await readdir(OUTPUT);
    const result = await processWasm("no-manifest.wasm", makeConfig({ writeManifest: false }));
    const after = await readdir(OUTPUT);
    // No new manifest file
    expect(after.length).toBe(before.length);
    // manifestPath is undefined on the result
    expect(result.manifestPath).toBeUndefined();
  });

  it("writeManifest: true (default) — manifest file is created and manifestPath set", async () => {
    await createFakeWasm("with-manifest.wasm");
    const result = await processWasm("with-manifest.wasm", makeConfig());
    expect(result.manifestPath).toBeDefined();
    expect(existsSync(result.manifestPath!)).toBe(true);
    const content = JSON.parse(await readFile(result.manifestPath!, "utf8"));
    expect(content.sha256).toHaveLength(64);
  });

  it("custom manifestName — file written under that name", async () => {
    await createFakeWasm("custom-name.wasm");
    const result = await processWasm(
      "custom-name.wasm",
      makeConfig({ manifestName: "my-fixed-manifest.json" })
    );
    expect(result.manifestPath).toBe(join(OUTPUT, "my-fixed-manifest.json"));
    expect(existsSync(result.manifestPath!)).toBe(true);
  });

  it("manifestName containing ../ is rejected with TypeError", async () => {
    await createFakeWasm("traversal-manifest.wasm");
    await expect(
      processWasm("traversal-manifest.wasm", makeConfig({ manifestName: "../evil.json" }))
    ).rejects.toThrow(TypeError);
    await expect(
      processWasm("traversal-manifest.wasm", makeConfig({ manifestName: "../evil.json" }))
    ).rejects.toThrow(/manifestName/);
  });

  it("manifestName containing backslash is rejected with TypeError", async () => {
    await createFakeWasm("bs-manifest.wasm");
    await expect(
      processWasm("bs-manifest.wasm", makeConfig({ manifestName: "sub\\evil.json" }))
    ).rejects.toThrow(TypeError);
  });

  it("default behaviour unchanged — manifest written with timestamp in name", async () => {
    await createFakeWasm("default-manifest.wasm");
    const before = await readdir(OUTPUT);
    await processWasm("default-manifest.wasm", makeConfig());
    const after = await readdir(OUTPUT);
    const newFiles = after.filter((f) => !before.includes(f));
    expect(newFiles.length).toBe(1);
    expect(newFiles[0]).toMatch(/^default-manifest\.wasm\.\d+\.manifest\.json$/);
  });
});
