import { initZstd } from '../node_modules/zstd-stream/dist/loader.js';
import { ZstdDecompressor } from '../node_modules/zstd-stream/dist/compressor.js';

// A 1 MiB source slice caps transient file-buffer memory on iOS while retaining
// streaming backpressure through each awaited OPFS write.
const DEFAULT_FILE_CHUNK_SIZE = 1 * 1024 * 1024;

function checkAbort(signal) {
  if (signal?.aborted) throw signal.reason || new Error('Import interrompu.');
}

/**
 * Feed a browser File to the pinned zstd-stream decoder without constructing
 * Web Streams. The decoder owns one WASM context for this operation and it is
 * released explicitly in finally; each decoded output block is awaited by the
 * caller before more input is fed.
 */
export async function pumpZstdFile(file, {
  onDecoderReady = () => {},
  onInputChunk = () => {},
  onOutputChunk = async () => {},
  createDecoder = () => new ZstdDecompressor(),
  chunkSize = DEFAULT_FILE_CHUNK_SIZE,
  signal
} = {}) {
  if (!file || !Number.isSafeInteger(file.size) || file.size <= 0 || typeof file.slice !== 'function') {
    throw new TypeError('Un fichier Zstandard non vide est requis.');
  }
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw new RangeError('Taille de bloc invalide.');
  checkAbort(signal);
  await initZstd();
  checkAbort(signal);
  const decoder = createDecoder();
  try {
    await decoder.init();
    onDecoderReady();
    for (let fileOffset = 0; fileOffset < file.size;) {
      checkAbort(signal);
      const end = Math.min(file.size, fileOffset + chunkSize);
      const buffer = await file.slice(fileOffset, end).arrayBuffer();
      const input = new Uint8Array(buffer);
      if (input.byteLength !== end - fileOffset) {
        throw new Error('Lecture locale incomplète : le navigateur a renvoyé un bloc de taille différente.');
      }
      await onInputChunk(input, fileOffset);
      for (let inputOffset = 0; inputOffset < input.byteLength;) {
        checkAbort(signal);
        const length = Math.min(decoder.inputBufferSize, input.byteLength - inputOffset);
        decoder.setInput(input, inputOffset, length);
        inputOffset += length;
        while (decoder.hasInput()) {
          checkAbort(signal);
          const output = decoder.decompressStep();
          if (output.byteLength) await onOutputChunk(output);
        }
      }
      fileOffset = end;
    }
    decoder.assertComplete();
    return { inputBytes: file.size };
  } finally {
    decoder.destroy();
  }
}
