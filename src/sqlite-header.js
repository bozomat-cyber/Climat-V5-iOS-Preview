const SQLITE_HEADER = new Uint8Array([83, 81, 76, 105, 116, 101, 32, 102, 111, 114, 109, 97, 116, 32, 51, 0]);

export function createSQLiteHeaderValidator() {
  const prefix = new Uint8Array(SQLITE_HEADER.length);
  let bytesCollected = 0;
  let result = null;

  return {
    get complete() {
      return result !== null;
    },
    get valid() {
      return result === true;
    },
    push(chunk) {
      if (result !== null) return result;
      const count = Math.min(SQLITE_HEADER.length - bytesCollected, chunk.byteLength);
      prefix.set(chunk.subarray(0, count), bytesCollected);
      bytesCollected += count;
      if (bytesCollected < SQLITE_HEADER.length) return null;
      result = SQLITE_HEADER.every((byte, index) => prefix[index] === byte);
      if (!result) throw new Error('Le flux décompressé ne commence pas par l’en-tête SQLite attendu.');
      return true;
    }
  };
}
