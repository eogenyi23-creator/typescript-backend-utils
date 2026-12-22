/**
 * Soroban WASM Upload Pipeline
 *
 * Streaming validation and hash pipeline for Soroban contract WASM files
 * before uploading to the Stellar network via `stellar contract install`.
 *
 * Stellar context:
 * - Deploying a Soroban contract requires two steps:
 *   1. `stellar contract install` — uploads the WASM binary, returns a wasm-hash
 *   2. `stellar contract deploy` — creates a contract instance from the hash
 * - The wasm-hash is SHA-256(wasm_bytes). This pipeline computes it efficiently
 *   via streaming (no full buffer in memory) and validates file integrity before
 *   you attempt an on-chain upload.
 * - Validating locally saves ledger fees from failed upload transactions.
 *
 * Features:
 * - Streams WASM file in configurable chunks (default 64 KB)
 * - Computes SHA-256 on the fly — matches what Stellar network stores
 * - Validates WASM magic bytes (\0asm) to catch non-WASM files early
 * - `validate()` method throws immediately on invalid magic bytes, preventing
 *   accidental uploads of non-WASM files to the network
 * - Verifies chunk byte ranges cover the entire file
 * - Writes a JSON manifest with hash, size, chunk info, and completedAt
 * - Sandbox path isolation to prevent directory traversal
 * - Parses WebAssembly custom sections to detect Soroban contract metadata
 *   (contractspecv0, contractenvmetav0, contractmetav0)
 */

import { createReadStream, statSync, existsSync, realpathSync } from "fs";
import { writeFile, mkdir } from "fs/promises";
import { createHash } from "crypto";
import { gzip } from "zlib";
import { promisify } from "util";
import { resolve, normalize, relative, extname, basename, join, isAbsolute } from "path";

const gzipAsync = promisify(gzip);

/** Magic bytes for a valid WebAssembly binary: \0asm (0x00 0x61 0x73 0x6D) */
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);
/** Standard WebAssembly version bytes: 0x01 0x00 0x00 0x00 */
const WASM_VERSION = Buffer.from([0x01, 0x00, 0x00, 0x00]);
/**
 * Minimum allowed `chunkSize` (4 KB). Each streamed chunk produces one
 * `WasmChunkRecord` in the manifest; tiny chunks (e.g. 1 byte) on a
 * multi-megabyte contract would hold millions of records in memory and
 * serialise them into the manifest JSON.
 */
const MIN_CHUNK_SIZE = 4096;

// ---------------------------------------------------------------------------
// WebAssembly section parser
// ---------------------------------------------------------------------------

/**
 * Result of parsing the WebAssembly binary sections.
 * The parser is defensive: it never throws, and reports malformed or truncated
 * input through the warnings array.
 */
export interface WasmSectionParseResult {
  wasmVersionValid: boolean;
  customSections: string[];
  warnings: string[];
}

/**
 * Reads an unsigned LEB128-encoded integer from `buf` at `offset`.
 * Returns `{ value, bytesRead }` on success, or `null` when the input is
 * truncated before the integer terminates.
 *
 * The result is capped at a 32-bit value — section sizes beyond 4 GiB are
 * not meaningful in a WebAssembly binary this library could process.
 */
function readULEB128(buf: Buffer, offset: number): { value: number; bytesRead: number } | null {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= (byte & 0x7f) << shift;
    shift += 7;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, bytesRead: pos - offset };
    }
    if (shift >= 35) {
      // More than 5 bytes for a 32-bit value — treat as malformed.
      return null;
    }
  }
  // Reached end of buffer without a terminating byte.
  return null;
}

/**
 * Walks the WebAssembly binary sections after the 8-byte header
 * (4 magic + 4 version bytes) and collects the names of all custom sections
 * (section id = 0).
 *
 * The parser stops safely on truncated or malformed input and records a
 * warning instead of throwing.
 */
export function parseWasmSections(buf: Buffer): WasmSectionParseResult {
  const warnings: string[] = [];
  const customSections: string[] = [];

  // Need at least 8 bytes for the header.
  if (buf.length < 8) {
    warnings.push("buffer too short to contain a WebAssembly header (need 8 bytes)");
    return { wasmVersionValid: false, customSections, warnings };
  }

  const magic = buf.subarray(0, 4);
  if (!magic.equals(WASM_MAGIC)) {
    warnings.push("not a WebAssembly binary: magic bytes missing");
    return { wasmVersionValid: false, customSections, warnings };
  }

  const version = buf.subarray(4, 8);
  const wasmVersionValid = version.equals(WASM_VERSION);
  if (!wasmVersionValid) {
    warnings.push(
      `unexpected WebAssembly version: 0x${version.toString("hex").toUpperCase()} (expected 0x01000000)`
    );
  }

  let pos = 8;
  while (pos < buf.length) {
    // Read section id (single byte).
    const sectionId = buf[pos++];

    // Read section size (unsigned LEB128).
    const sizeResult = readULEB128(buf, pos);
    if (!sizeResult) {
      warnings.push(`truncated or malformed LEB128 section size at offset ${pos}`);
      break;
    }
    pos += sizeResult.bytesRead;
    const sectionSize = sizeResult.value;

    const sectionEnd = pos + sectionSize;
    if (sectionEnd > buf.length) {
      warnings.push(
        `section at offset ${pos} declares size ${sectionSize} but only ${buf.length - pos} bytes remain`
      );
      break;
    }

    if (sectionId === 0) {
      // Custom section: the payload starts with a name length (LEB128) followed by the name bytes.
      const nameLenResult = readULEB128(buf, pos);
      if (!nameLenResult) {
        warnings.push(`truncated name length in custom section at offset ${pos}`);
      } else {
        const nameStart = pos + nameLenResult.bytesRead;
        const nameEnd = nameStart + nameLenResult.value;
        if (nameEnd > sectionEnd) {
          warnings.push(
            `custom section name length ${nameLenResult.value} overflows section boundary at offset ${pos}`
          );
        } else {
          const name = buf.subarray(nameStart, nameEnd).toString("utf8");
          customSections.push(name);
        }
      }
    }

    pos = sectionEnd;
  }

  // Warn if Soroban sections are absent.
  if (!customSections.includes("contractspecv0")) {
    warnings.push("no contractspecv0 section: this does not look like a Soroban contract");
  }

  return { wasmVersionValid, customSections, warnings };
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WasmPipelineConfig {
  /** Directory that WASM files must reside in (sandbox) */
  sandboxDir: string;
  /** Output directory for manifest JSON files */
  outputDir?: string;
  /**
   * Chunk size in bytes (default: 64 KB). Must be a finite integer ≥ 4096.
   * Passing 0, negative, NaN, a non-integer, or a value below 4096 throws a
   * `TypeError`. Tiny chunks would create one manifest record (and one gzip
   * call) per chunk, exploding memory use and manifest size on large WASM
   * files for no benefit.
   */
  chunkSize?: number;
  /** Whether to validate WASM magic bytes (default: true) */
  validateMagic?: boolean;
  /**
   * When true, `validate()` throws if the WASM binary does not contain the
   * three Soroban contract sections: contractspecv0, contractenvmetav0, and
   * contractmetav0. `process()` is not affected — it always records which
   * sections are present. Default: false.
   */
  requireSorobanSections?: boolean;
  /**
   * Whether to write the manifest JSON file. Default: `true`.
   * When `false`, no file is written and `WasmManifest.manifestPath` is
   * `undefined`.
   */
  writeManifest?: boolean;
  /**
   * Custom filename for the manifest JSON (used as-is, no directory allowed).
   * Default: `${fileName}.${Date.now()}.manifest.json`. Path separators
   * (`/` and `\`) are rejected with a `TypeError`.
   */
  manifestName?: string;
}

export interface WasmChunkRecord {
  index: number;
  byteOffset: number;
  byteLength: number;
  compressedSize: number;
}

export interface WasmManifest {
  /** WASM filename */
  fileName: string;
  /** File extension (should be ".wasm") */
  extension: string;
  /** Total file size in bytes */
  totalBytes: number;
  /** Number of chunks processed */
  chunkCount: number;
  /** Chunk records */
  chunks: WasmChunkRecord[];
  /**
   * SHA-256 hex digest of the WASM bytes.
   * This matches the wasm-hash used by `stellar contract install`.
   */
  sha256: string;
  /** Whether WASM magic bytes were present and valid */
  wasmMagicValid: boolean;
  /**
   * Whether the WASM version field (bytes 4–7) is the standard `0x01 0x00 0x00 0x00`.
   * Invalid or truncated input sets this to false.
   */
  wasmVersionValid: boolean;
  /** Whether chunk byte ranges exactly cover the file */
  integrityVerified: boolean;
  /** Total compressed size of all chunks */
  totalCompressedBytes: number;
  /** Names of all WebAssembly custom sections found in the binary */
  customSections: string[];
  /**
   * Whether the binary contains a `contractspecv0` custom section,
   * indicating this is a Soroban contract.
   */
  hasContractSpec: boolean;
  /**
   * Whether the binary contains a `contractenvmetav0` custom section.
   */
  hasContractEnvMeta: boolean;
  /**
   * Whether the binary contains a `contractmetav0` custom section.
   */
  hasContractMeta: boolean;
  /**
   * Warnings produced during section parsing (e.g. missing Soroban sections,
   * truncated input, malformed LEB128).  Never throws; warnings are non-fatal.
   */
  warnings: string[];
  /** ISO timestamp when processing completed */
  completedAt: string;
  /**
   * Absolute path of the manifest file that was written, or `undefined` when
   * `writeManifest` was `false` (no file written).
   */
  manifestPath?: string;
}

// ---------------------------------------------------------------------------
// Path validation
// ---------------------------------------------------------------------------

/**
 * Validates that a file path resolves within the sandbox directory.
 * Throws on directory traversal attempts, including symlinks that point outside
 * the sandbox.
 *
 * Uses `fs.realpathSync` to resolve symlinks when the target exists, then
 * decides containment with `path.relative` — no hard-coded separator, so the
 * check works on both POSIX and Windows.
 */
export function validateWasmPath(sandboxDir: string, filePath: string): string {
  // Resolve the sandbox to its real path (follows symlinks).
  let realSandbox: string;
  try {
    realSandbox = realpathSync(resolve(normalize(sandboxDir)));
  } catch {
    // Sandbox directory does not exist yet — fall back to a plain resolve so
    // callers can still create files inside it.
    realSandbox = resolve(normalize(sandboxDir));
  }

  // Build the candidate path.  Do not call realpathSync yet — the file may not
  // exist (e.g. processWasm validates the path before writing the manifest).
  const candidate = resolve(realSandbox, normalize(filePath));

  // If the target already exists, resolve its real path so symlinks that point
  // outside the sandbox are caught.
  let realCandidate: string;
  try {
    realCandidate = realpathSync(candidate);
  } catch {
    // Target does not exist — use the lexically resolved path, which is safe
    // because we control where new files are written.
    realCandidate = candidate;
  }

  // path.relative works without a hard-coded separator on all platforms.
  const rel = relative(realSandbox, realCandidate);
  if (isAbsolute(rel) || rel.startsWith("..")) {
    throw new Error(
      `Path traversal detected: "${filePath}" resolves outside sandbox "${sandboxDir}"`
    );
  }
  return realCandidate;
}

// ---------------------------------------------------------------------------
// Chunk integrity verification
// ---------------------------------------------------------------------------

export function verifyWasmChunkIntegrity(chunks: WasmChunkRecord[], totalBytes: number): boolean {
  if (chunks.length === 0) return totalBytes === 0;
  let expectedOffset = 0;
  for (const chunk of chunks) {
    if (chunk.byteOffset !== expectedOffset) return false;
    if (chunk.byteLength <= 0) return false;
    expectedOffset += chunk.byteLength;
  }
  return expectedOffset === totalBytes;
}

// ---------------------------------------------------------------------------
// Main pipeline
// ---------------------------------------------------------------------------

/**
 * Streams a Soroban WASM file, computes its SHA-256 hash (matching the
 * on-chain wasm-hash), validates magic bytes, and writes a manifest JSON.
 *
 * @param filePath - Path to the WASM file (relative to sandboxDir)
 * @param config   - Pipeline configuration
 * @returns        - WasmManifest with hash, size, and integrity status
 */
export async function processWasm(
  filePath: string,
  config: WasmPipelineConfig
): Promise<WasmManifest> {
  const {
    sandboxDir,
    outputDir = sandboxDir,
    chunkSize = 65_536,
    validateMagic = true,
    writeManifest = true,
    manifestName: manifestNameOverride,
  } = config;

  // 0. Validate chunkSize — must be a finite integer ≥ 1, and at least
  //    MIN_CHUNK_SIZE to avoid manifest record explosion from tiny chunks.
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new TypeError(
      `WasmPipelineConfig.chunkSize must be a finite integer >= 1, got ${chunkSize}`
    );
  }
  if (chunkSize < MIN_CHUNK_SIZE) {
    throw new TypeError(
      `WasmPipelineConfig.chunkSize must be at least ${MIN_CHUNK_SIZE} bytes, got ${chunkSize}. ` +
        `Smaller chunks create one manifest record per chunk, exploding memory use and manifest size on large WASM files.`
    );
  }

  // Validate manifestName when provided — no path separators allowed
  if (manifestNameOverride !== undefined) {
    if (manifestNameOverride.includes("/") || manifestNameOverride.includes("\\")) {
      throw new TypeError(
        `WasmPipelineConfig.manifestName must be a plain filename with no path separators, got "${manifestNameOverride}"`
      );
    }
  }

  // 1. Validate path
  const safePath = validateWasmPath(sandboxDir, filePath);

  if (!existsSync(safePath)) throw new Error(`WASM file not found: ${safePath}`);
  const stat = statSync(safePath);
  if (!stat.isFile()) throw new Error(`Not a file: ${safePath}`);

  const totalBytes = stat.size;
  const fileName = basename(safePath);
  const extension = extname(fileName);

  await mkdir(outputDir, { recursive: true });

  // 2. Stream, hash, compress
  const hash = createHash("sha256");
  const chunks: WasmChunkRecord[] = [];
  let byteOffset = 0;
  let totalCompressedBytes = 0;
  // Store first chunk bytes for WASM magic validation after streaming completes
  const firstChunkBytes: Buffer[] = [];

  await new Promise<void>((resolveStream, rejectStream) => {
    const stream = createReadStream(safePath, { highWaterMark: chunkSize });
    let lastGzipPromise: Promise<void> = Promise.resolve();
    let streamError: Error | null = null;

    stream.on("data", (rawChunk: Buffer | string) => {
      if (streamError) return;
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);

      // Capture first chunk for magic byte validation
      if (firstChunkBytes.length === 0) firstChunkBytes.push(chunk);

      hash.update(chunk);

      const index = chunks.length;
      const chunkByteOffset = byteOffset;
      chunks.push({
        index,
        byteOffset: chunkByteOffset,
        byteLength: chunk.length,
        compressedSize: 0,
      });
      byteOffset += chunk.length;

      stream.pause();
      lastGzipPromise = lastGzipPromise
        .then(() => gzipAsync(chunk))
        .then((compressed) => {
          chunks[index].compressedSize = compressed.length;
          totalCompressedBytes += compressed.length;
          stream.resume();
        })
        .catch((err: Error) => {
          streamError = err;
          stream.destroy(err);
        });
    });

    stream.on("error", (err) => {
      streamError = err;
      rejectStream(err);
    });
    stream.on("end", () => {
      lastGzipPromise.then(() => resolveStream()).catch(rejectStream);
    });
  });

  const sha256 = hash.digest("hex");
  const integrityVerified = verifyWasmChunkIntegrity(chunks, totalBytes);

  // 3. Validate WASM magic bytes
  let wasmMagicValid = false;
  if (!validateMagic) {
    wasmMagicValid = true; // validation skipped
  } else if (firstChunkBytes.length > 0) {
    const first = firstChunkBytes[0];
    wasmMagicValid = first.length >= 4 && first.subarray(0, 4).equals(WASM_MAGIC);
  }

  // 4. Parse WebAssembly sections from the first chunk (or the full file if
  //    it fit in one chunk).  The parser reads section metadata only —
  //    no section content is decoded.
  const sectionBuf = firstChunkBytes.length > 0 ? firstChunkBytes[0] : Buffer.alloc(0);
  const { wasmVersionValid, customSections, warnings } = parseWasmSections(sectionBuf);
  const hasContractSpec = customSections.includes("contractspecv0");
  const hasContractEnvMeta = customSections.includes("contractenvmetav0");
  const hasContractMeta = customSections.includes("contractmetav0");

  // 5. Build and write manifest
  const manifest: WasmManifest = {
    fileName,
    extension,
    totalBytes,
    chunkCount: chunks.length,
    chunks,
    sha256,
    wasmMagicValid,
    wasmVersionValid,
    integrityVerified,
    totalCompressedBytes,
    customSections,
    hasContractSpec,
    hasContractEnvMeta,
    hasContractMeta,
    warnings,
    completedAt: new Date().toISOString(),
  };

  if (writeManifest) {
    const resolvedManifestName = manifestNameOverride ?? `${fileName}.${Date.now()}.manifest.json`;
    const manifestFilePath = join(outputDir, resolvedManifestName);
    await writeFile(manifestFilePath, JSON.stringify(manifest, null, 2), "utf8");
    manifest.manifestPath = manifestFilePath;
  }

  return manifest;
}

/**
 * Convenience class for OO usage.
 *
 * @example
 * const pipeline = new WasmPipeline({ sandboxDir: './contracts/target/wasm32v1-none/release' });
 *
 * // Validate before processing — throws if not a valid WASM binary:
 * await pipeline.validate('my_contract.wasm');
 *
 * // Process and get the manifest + wasm-hash:
 * const manifest = await pipeline.process('my_contract.wasm');
 * console.log('wasm-hash:', manifest.sha256);
 */
export class WasmPipeline {
  constructor(private readonly config: WasmPipelineConfig) {}

  /**
   * Validates that the file at `filePath` is a valid Soroban WASM binary by
   * checking the WebAssembly magic bytes (`\0asm`, `0x00 0x61 0x73 0x6d`).
   *
   * Throws an error if:
   * - The path is outside the sandbox (directory traversal)
   * - The file does not exist
   * - The file does not start with the WASM magic bytes
   * - `requireSorobanSections` is true and the binary lacks contractspecv0,
   *   contractenvmetav0, or contractmetav0 custom sections
   *
   * Use this before calling `process()` to prevent uploading non-WASM files
   * to the Stellar network and wasting ledger fees on a guaranteed failure.
   *
   * @param filePath - Path to the WASM file (relative to sandboxDir)
   * @throws {Error} If the file is not a valid WASM binary
   *
   * @example
   * await pipeline.validate('my_contract.wasm'); // throws if invalid
   * const manifest = await pipeline.process('my_contract.wasm');
   */
  async validate(filePath: string): Promise<void> {
    const safePath = validateWasmPath(this.config.sandboxDir, filePath);

    if (!existsSync(safePath)) {
      throw new Error(`WASM file not found: ${safePath}`);
    }

    const stat = statSync(safePath);
    if (!stat.isFile()) {
      throw new Error(`Not a file: ${safePath}`);
    }

    if (stat.size < 4) {
      throw new Error(
        `Invalid WASM file "${filePath}": file is too small to contain magic bytes (${stat.size} bytes)`
      );
    }

    // Read the first 64 KB to cover magic bytes + all section headers for
    // typical Soroban contracts (custom sections are near the beginning).
    const headerSize = Math.min(stat.size, 65_536);
    const headerBuf = await new Promise<Buffer>((res, rej) => {
      const bufParts: Buffer[] = [];
      const stream = createReadStream(safePath, { start: 0, end: headerSize - 1 });
      stream.on("data", (chunk: Buffer | string) =>
        bufParts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      );
      stream.on("end", () => res(Buffer.concat(bufParts)));
      stream.on("error", rej);
    });

    // Check magic bytes.
    const header = headerBuf.subarray(0, 4);
    if (!header.equals(WASM_MAGIC)) {
      throw new Error(
        `Invalid WASM file "${filePath}": expected magic bytes \\0asm (0x00 0x61 0x73 0x6d), ` +
          `got 0x${header.toString("hex").toUpperCase()}`
      );
    }

    // Check Soroban sections when required.
    if (this.config.requireSorobanSections) {
      const { customSections } = parseWasmSections(headerBuf);
      const missingSections: string[] = [];
      if (!customSections.includes("contractspecv0")) missingSections.push("contractspecv0");
      if (!customSections.includes("contractenvmetav0")) missingSections.push("contractenvmetav0");
      if (!customSections.includes("contractmetav0")) missingSections.push("contractmetav0");
      if (missingSections.length > 0) {
        throw new Error(
          `Invalid Soroban contract "${filePath}": missing required custom sections: ${missingSections.join(", ")}`
        );
      }
    }
  }

  async process(filePath: string): Promise<WasmManifest> {
    return processWasm(filePath, this.config);
  }
}
