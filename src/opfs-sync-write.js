/** Write every byte at a safe, explicit OPFS offset. The synchronous OPFS API
 * reports its actual byte count, so a short write cannot be mistaken for a
 * completed chunk. This module is shared with the dedicated worker and tests. */
function wrapOpfsError(error, metadata, property = 'opfsWrite') {
  const wrapped = new Error(error?.message || String(error), { cause: error });
  wrapped.name = typeof error?.name === 'string' ? error.name : 'Error';
  wrapped[property] = metadata;
  return wrapped;
}

export function writeFullyAt(accessHandle, bytes, position, onOperation = () => {}) {
  if (!accessHandle || typeof accessHandle.write !== 'function') throw new TypeError('OPFS sync access handle unavailable.');
  if (!(bytes instanceof Uint8Array)) throw new TypeError('OPFS write data must be Uint8Array.');
  if (!Number.isSafeInteger(position) || position < 0) throw new RangeError('OPFS write offset is outside the safe integer range.');
  if (!Number.isSafeInteger(position + bytes.byteLength)) throw new RangeError('OPFS write end is outside the safe integer range.');
  let written = 0;
  while (written < bytes.byteLength) {
    const at = position + written;
    if (!Number.isSafeInteger(at)) throw new RangeError('OPFS write offset is outside the safe integer range.');
    const remaining = bytes.byteLength - written;
    let count;
    const requestedBytes = remaining;
    const startedAt = globalThis.performance?.now?.() ?? Date.now();
    try {
      count = accessHandle.write(bytes.subarray(written), { at });
    }
    catch (error) {
      const durationMs = (globalThis.performance?.now?.() ?? Date.now()) - startedAt;
      onOperation({ atBytes: at, requestedBytes, confirmedBytes: 0, durationMs, errorName: error?.name || 'Error', errorMessage: error?.message || String(error) });
      const opfsWrite = { requestedBytes: bytes.byteLength, confirmedBytes: written, requestedAtBytes: position, nextExpectedAtBytes: position + written };
      throw wrapOpfsError(error, opfsWrite);
    }
    onOperation({ atBytes: at, requestedBytes, confirmedBytes: count, durationMs: (globalThis.performance?.now?.() ?? Date.now()) - startedAt, error: null });
    if (!Number.isSafeInteger(count) || count <= 0 || count > remaining) {
      const error = new Error('OPFS returned an invalid write count (' + String(count) + ') at byte ' + at + '.');
      error.opfsWrite = { requestedBytes: bytes.byteLength, confirmedBytes: written, requestedAtBytes: position, nextExpectedAtBytes: at };
      throw error;
    }
    written += count;
  }
  return written;
}

/**
 * After InvalidStateError, close the questionable handle and inspect the file
 * before deciding whether any part of the failed block reached OPFS. A new
 * handle is returned only when the persisted prefix exactly matches `bytes`.
 */
export async function reopenAfterInvalidState({ fileHandle, accessHandle, bytes, position, createAccessHandle }) {
  if (!fileHandle || !accessHandle || !(bytes instanceof Uint8Array) || !Number.isSafeInteger(position) || position < 0 || typeof createAccessHandle !== 'function') {
    throw new TypeError('Invalid OPFS recovery arguments.');
  }
  const expectedEnd = position + bytes.byteLength;
  if (!Number.isSafeInteger(expectedEnd)) throw new RangeError('OPFS recovery end is outside the safe integer range.');

  let flushError = null;
  try { accessHandle.flush(); }
  catch (error) { flushError = { name: error?.name || 'Error', message: error?.message || String(error) }; }
  if (flushError && flushError.name !== 'InvalidStateError') {
    const error = new Error('Le vidage OPFS a échoué (' + flushError.name + ') après InvalidStateError; reprise interrompue sans réutiliser le handle.', { cause: null });
    error.name = flushError.name;
    error.recovery = { positionBytes: position, expectedEndBytes: expectedEnd, flushError };
    throw error;
  }
  let closeError = null;
  try { accessHandle.close(); }
  catch (error) {
    closeError = { name: error?.name || 'Error', message: error?.message || String(error) };
    // A closed/invalid handle may reject close() too. Do not assume the lock
    // was released: creating a new exclusive handle below is the proof.
    if (closeError.name === 'InvalidStateError') {
      // Continue only to the exclusive reopen check; it will fail safely if
      // the previous handle still owns the file.
    } else {
      const wrapped = new Error('Impossible de fermer le handle OPFS après InvalidStateError : ' + (error?.message || String(error)), { cause: error });
      wrapped.name = error?.name || 'Error';
      wrapped.recovery = { positionBytes: position, expectedEndBytes: expectedEnd, flushError, closeError };
      throw wrapped;
    }
  }

  let file;
  try { file = await fileHandle.getFile(); }
  catch (error) {
    throw wrapOpfsError(error, { positionBytes: position, expectedEndBytes: expectedEnd, flushError, closeError }, 'recovery');
  }
  const observedSizeBytes = file.size;
  if (!Number.isSafeInteger(observedSizeBytes) || observedSizeBytes < position || observedSizeBytes > expectedEnd) {
    const error = new Error('Taille OPFS ambiguë après InvalidStateError : ' + observedSizeBytes + ' octets; position confirmée ' + position + ', fin demandée ' + expectedEnd + '.');
    error.recovery = { positionBytes: position, expectedEndBytes: expectedEnd, observedSizeBytes, flushError, closeError };
    throw error;
  }

  let reopened;
  try { reopened = await createAccessHandle(); }
  catch (error) {
    throw wrapOpfsError(error, { positionBytes: position, expectedEndBytes: expectedEnd, observedSizeBytes, flushError, closeError }, 'recovery');
  }
  try {
    const reopenedSizeBytes = reopened.getSize();
    if (reopenedSizeBytes !== observedSizeBytes) {
      throw new Error('La taille du nouveau handle (' + reopenedSizeBytes + ') diffère de la taille persistée (' + observedSizeBytes + ').');
    }
    const persistedBytes = observedSizeBytes - position;
    const probe = new Uint8Array(persistedBytes);
    const readBytes = persistedBytes ? reopened.read(probe, { at: position }) : 0;
    if (readBytes !== persistedBytes) throw new Error('Relecture du bloc interrompu incomplète : ' + readBytes + ' / ' + persistedBytes + ' octets.');
    for (let index = 0; index < persistedBytes; index++) {
      if (probe[index] !== bytes[index]) throw new Error('Le préfixe OPFS relu diffère du bloc demandé à l’octet ' + index + '.');
    }
    return { handle: reopened, observedSizeBytes, persistedBytes, flushError, closeError };
  } catch (error) {
    try { reopened.close(); } catch { /* preserve the original verification error */ }
    throw wrapOpfsError(error, { positionBytes: position, expectedEndBytes: expectedEnd, observedSizeBytes, flushError, closeError }, 'recovery');
  }
}
