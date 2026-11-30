import { reopenAfterInvalidState, writeFullyAt } from './opfs-sync-write.js';

const WRITE_BLOCK_BYTES = 1024 * 1024;
const REOPEN_INTERVAL_BYTES = 128 * 1024 * 1024;

let accessHandle = null;
let fileHandle = null;
let fileName = '';
let position = 0;
let operationCount = 0;
let nextCheckpoint = 0;
let nextReopen = REOPEN_INTERVAL_BYTES;
let writeBlockBytes = WRITE_BLOCK_BYTES;
let handleGeneration = 0;
let handleState = 'closed';
let nativeWriteDurationMs = 0;
let lastNativeWrite = null;
let nativeWriteErrorCount = 0;
let closed = false;

const CHECKPOINTS = [
  512 * 1024 ** 2, 1024 * 1024 ** 2, 1536 * 1024 ** 2,
  2048 * 1024 ** 2, 2560 * 1024 ** 2, 3072 * 1024 ** 2,
  3584 * 1024 ** 2
];

function serializeError(error, depth = 0) {
  if (!error || depth > 3) return null;
  const result = {
    name: typeof error.name === 'string' ? error.name : 'Error',
    message: typeof error.message === 'string' ? error.message : String(error),
    stack: typeof error.stack === 'string' ? error.stack.slice(0, 3000) : null
  };
  if (error.cause && error.cause !== error && depth < 3) result.cause = serializeError(error.cause, depth + 1);
  return result;
}

async function checkpoint(reason) {
  if (!accessHandle || handleState !== 'open') throw new Error('Handle OPFS indisponible au point de contrôle.');
  accessHandle.flush();
  const observedSize = accessHandle.getSize();
  const value = {
    fileName, reason, positionBytes: position, observedSizeBytes: observedSize,
    persistedSizeBytes: position, operationCount, handleGeneration, nativeWriteDurationMs,
    lastNativeWrite, nativeWriteErrorCount, lastWriteAtBytes: position, lastWriteAt: new Date().toISOString()
  };
  if (observedSize !== position) {
    const error = new Error('OPFS checkpoint mismatch at ' + position + ' bytes: observed ' + observedSize + '.');
    error.opfsCheckpoint = value;
    throw error;
  }
  const oldHandle = accessHandle;
  oldHandle.close();
  accessHandle = null;
  handleState = 'closed';
  const persistedFile = await fileHandle.getFile();
  if (persistedFile.size !== position) {
    const error = new Error('OPFS persisted file size mismatch after close at ' + position + ' bytes: observed ' + persistedFile.size + '.');
    error.opfsCheckpoint = { ...value, observedSizeBytes: persistedFile.size, phase: 'after-close' };
    throw error;
  }
  const reopened = await fileHandle.createSyncAccessHandle();
  const reopenedSize = reopened.getSize();
  if (reopenedSize !== position) {
    try { reopened.close(); } catch { /* keep the position mismatch */ }
    const error = new Error('OPFS reopened handle size mismatch at ' + position + ' bytes: observed ' + reopenedSize + '.');
    error.opfsCheckpoint = { ...value, observedSizeBytes: reopenedSize, phase: 'after-reopen' };
    throw error;
  }
  accessHandle = reopened;
  handleState = 'open';
  handleGeneration++;
  value.reopenedSizeBytes = reopenedSize;
  value.handleGeneration = handleGeneration;
  self.postMessage({ type: 'checkpoint', value });
}

async function checkpointIfDue() {
  const reasons = [];
  while (nextCheckpoint < CHECKPOINTS.length && position >= CHECKPOINTS[nextCheckpoint]) {
    reasons.push('seuil ' + CHECKPOINTS[nextCheckpoint] + ' octets');
    nextCheckpoint++;
  }
  if (position >= nextReopen) {
    reasons.push('réouverture périodique ' + nextReopen + ' octets');
    while (position >= nextReopen) nextReopen += REOPEN_INTERVAL_BYTES;
  }
  if (reasons.length) await checkpoint(reasons.join(' ; '));
}

async function writeBlockWithRecovery(block, atBytes) {
  const writeOne = (handle, data, at) => writeFullyAt(handle, data, at, (operation) => {
    operationCount++;
    nativeWriteDurationMs += operation.durationMs || 0;
    if (operation.errorName) nativeWriteErrorCount++;
    lastNativeWrite = { ...operation, completedAt: new Date().toISOString(), handleGeneration };
  });
  try {
    writeOne(accessHandle, block, atBytes);
    return { recovered: false, persistedBeforeRecovery: 0 };
  } catch (originalError) {
    if (originalError?.name !== 'InvalidStateError') throw originalError;
    const suspectHandle = accessHandle;
    accessHandle = null;
    handleState = 'recovering';
    let recovered;
    try {
      recovered = await reopenAfterInvalidState({
        fileHandle, accessHandle: suspectHandle, bytes: block, position: atBytes,
        createAccessHandle: () => fileHandle.createSyncAccessHandle()
      });
    } catch (recoveryError) {
      const error = new Error('InvalidStateError à ' + atBytes + ' octets; reprise refusée après vérification OPFS : ' + (recoveryError?.message || String(recoveryError)), { cause: originalError });
      error.name = 'InvalidStateError';
      error.opfsWrite = originalError.opfsWrite || null;
      error.opfsRecovery = recoveryError?.recovery || null;
      throw error;
    }
    accessHandle = recovered.handle;
    handleState = 'open';
    handleGeneration++;
    self.postMessage({ type: 'recovery', value: {
      requestedAtBytes: atBytes, requestedBytes: block.byteLength,
      observedSizeBytes: recovered.observedSizeBytes, verifiedPersistedBytes: recovered.persistedBytes,
      flushError: recovered.flushError, closeError: recovered.closeError,
      handleGeneration, completedAt: new Date().toISOString()
    } });
    if (recovered.persistedBytes < block.byteLength) {
      try {
        writeOne(accessHandle, block.subarray(recovered.persistedBytes), atBytes + recovered.persistedBytes);
      } catch (retryError) {
        const alreadyConfirmed = Number(retryError?.opfsWrite?.confirmedBytes || 0);
        const error = new Error(retryError?.message || String(retryError), { cause: retryError });
        error.name = retryError?.name || 'Error';
        error.opfsWrite = {
          requestedAtBytes: atBytes, requestedBytes: block.byteLength,
          confirmedBytes: recovered.persistedBytes + alreadyConfirmed,
          nextExpectedAtBytes: atBytes + recovered.persistedBytes + alreadyConfirmed
        };
        error.opfsRecovery = { persistedBeforeRetryBytes: recovered.persistedBytes, handleGeneration };
        throw error;
      }
    }
    return { recovered: true, persistedBeforeRecovery: recovered.persistedBytes };
  }
}

async function handleRequest(message) {
  const { id, action } = message;
  try {
    let value;
    if (action === 'open') {
      fileName = String(message.fileName || '');
      const resumableDictionaryFile = /^climat-v5-ios-preview-dict-(?:anatomie|resolutions|resolutions-pocket-v1|lettres|memoires-transgenerationnelles|emotions|conflits|pathologies|prenoms|manifestes)\.sqlite$/i.test(fileName);
      const exportArchive = /^climat-export-[a-f0-9-]{36}\.zip$/.test(fileName);
      if (!/^climat-stage-[a-z0-9-]+\.sqlite$/i.test(fileName) && !resumableDictionaryFile && !exportArchive) throw new Error('Nom de fichier OPFS temporaire invalide.');
      const requestedBlockBytes = message.writeBlockBytes === undefined ? WRITE_BLOCK_BYTES : Number(message.writeBlockBytes);
      if (!Number.isSafeInteger(requestedBlockBytes) || requestedBlockBytes < 256 * 1024 || requestedBlockBytes > 8 * 1024 * 1024) {
        throw new RangeError('Taille de bloc OPFS hors des valeurs testables (256 Kio à 8 Mio).');
      }
      writeBlockBytes = requestedBlockBytes;
      const root = await navigator.storage.getDirectory();
      fileHandle = await root.getFileHandle(fileName, { create: true });
      if (typeof fileHandle.createSyncAccessHandle !== 'function') {
        throw new Error('Ce navigateur ne fournit pas l’accès OPFS synchrone requis pour vérifier chaque écriture.');
      }
      accessHandle = await fileHandle.createSyncAccessHandle();
      handleGeneration = 1;
      handleState = 'open';
      const resume = Boolean(message.resume);
      const existingSize = accessHandle.getSize();
      if (resume) {
        position = existingSize;
      } else {
        accessHandle.truncate(0);
        accessHandle.flush();
        position = 0;
      }
      operationCount = 0;
      nextCheckpoint = 0;
      nextReopen = Math.floor(position / REOPEN_INTERVAL_BYTES + 1) * REOPEN_INTERVAL_BYTES;
      nativeWriteDurationMs = 0;
      lastNativeWrite = null;
      nativeWriteErrorCount = 0;
      closed = false;
      value = { fileName, positionBytes: position, observedSizeBytes: accessHandle.getSize(), resumed: Boolean(message.resume), api: 'FileSystemSyncAccessHandle', writeBlockBytes, reopenIntervalBytes: REOPEN_INTERVAL_BYTES, handleGeneration };
    } else if (action === 'write') {
      if (!accessHandle || handleState !== 'open' || closed) throw new Error('Le fichier OPFS n’est pas ouvert en écriture.');
      if (!(message.buffer instanceof ArrayBuffer)) throw new TypeError('Bloc de transfert OPFS invalide.');
      const bytes = new Uint8Array(message.buffer);
      const startedAt = performance.now();
      const atBytes = position;
      let recoveredBlocks = 0;
      let recoveredPersistedBytes = 0;
      for (let offset = 0; offset < bytes.byteLength;) {
        const block = bytes.subarray(offset, Math.min(bytes.byteLength, offset + writeBlockBytes));
        const writeAt = position;
        const blockResult = await writeBlockWithRecovery(block, writeAt);
        position += block.byteLength;
        if (blockResult.recovered) {
          recoveredBlocks++;
          recoveredPersistedBytes += blockResult.persistedBeforeRecovery;
        }
        offset += block.byteLength;
        await checkpointIfDue();
      }
      const durationMs = performance.now() - startedAt;
      value = {
        requestedAtBytes: atBytes, requestedBytes: bytes.byteLength, confirmedBytes: position - atBytes,
        expectedPositionBytes: position, actualPositionBytes: position,
        operationCount, durationMs, fileSizeBytes: accessHandle.getSize(), handleGeneration,
        nativeWriteBlockBytes: writeBlockBytes, nativeWriteDurationMs, lastNativeWrite,
        nativeWriteErrorCount, recoveredBlocks, recoveredPersistedBytes
      };
    } else if (action === 'checkpoint') {
      if (!accessHandle || handleState !== 'open' || closed) throw new Error('Le fichier OPFS n’est pas ouvert en écriture.');
      await checkpoint(String(message.reason || 'contrôle demandé'));
      value = { positionBytes: position, observedSizeBytes: accessHandle.getSize(), operationCount };
    } else if (action === 'close') {
      if (!accessHandle || handleState !== 'open' || closed) throw new Error('Le fichier OPFS est déjà fermé.');
      accessHandle.flush();
      const observedSizeBytes = accessHandle.getSize();
      if (observedSizeBytes !== position) throw new Error('Taille OPFS avant fermeture : ' + observedSizeBytes + ' octets; position confirmée : ' + position + ' octets.');
      accessHandle.close();
      accessHandle = null;
      handleState = 'closed';
      closed = true;
      const persisted = await fileHandle.getFile();
      if (persisted.size !== position) throw new Error('Taille OPFS après fermeture : ' + persisted.size + ' octets; position confirmée : ' + position + ' octets.');
      value = { fileName, positionBytes: position, observedSizeBytes, persistedSizeBytes: persisted.size, operationCount, handleGeneration, nativeWriteDurationMs, lastNativeWrite, nativeWriteErrorCount, closed: true };
    } else if (action === 'abort') {
      if (accessHandle && handleState !== 'closed') {
        try { accessHandle.close(); } finally { accessHandle = null; handleState = 'closed'; closed = true; }
      }
      value = { fileName, positionBytes: position, operationCount, handleGeneration, handleState, closed: true, aborted: true };
    } else {
      throw new Error('Commande OPFS inconnue : ' + String(action));
    }
    self.postMessage({ id, ok: true, value });
  } catch (error) {
    const serialized = serializeError(error);
    self.postMessage({ id, ok: false, error: {
      ...serialized, positionBytes: position,
      operationCount, nativeWriteDurationMs, nativeWriteErrorCount, lastNativeWrite,
      fileName, action, handleState, handleGeneration, write: error?.opfsWrite || null,
      recovery: error?.opfsRecovery || error?.recovery || null, checkpoint: error?.opfsCheckpoint || null
    } });
  }
}

self.onmessage = (event) => { void handleRequest(event.data || {}); };
