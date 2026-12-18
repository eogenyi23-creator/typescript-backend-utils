import { WasmPipeline } from 'soroban-ts-sdk';

const pipeline = new WasmPipeline({ sandboxDir: './contracts/target' });

const result = await pipeline.process('my_contract.wasm');
console.log('SHA-256:          ', result.sha256);
console.log('Size:             ', result.totalBytes, 'bytes');
console.log('Magic bytes OK:   ', result.wasmMagicValid);
console.log('Chunks cover file:', result.integrityVerified);

// wasmMagicValid is the field that tells you the file is WebAssembly;
// integrityVerified only confirms that the chunk byte ranges add up to the file size.
