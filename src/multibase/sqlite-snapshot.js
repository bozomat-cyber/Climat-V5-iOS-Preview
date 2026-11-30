const CHUNK_BYTES = 1024 * 1024;

export function verifySnapshot(db) {
  const result = db.selectValues('PRAGMA integrity_check');
  if (result.length !== 1 || result[0] !== 'ok') throw new Error('Contrôle d’intégrité de la sauvegarde SQLite en échec.');
}

export function backupDatabase(sqlite3, source, destination, onProgress = () => {}, { inMemory = false } = {}) {
  const { capi } = sqlite3;
  const backup = capi.sqlite3_backup_init(destination.pointer, 'main', source.pointer, 'main');
  if (!backup) throw new Error('Impossible de créer la sauvegarde SQLite.');
  let finish;
  try {
    let result;
    do {
      result = capi.sqlite3_backup_step(backup, 1024);
      if (result !== capi.SQLITE_OK && result !== capi.SQLITE_DONE) {
        throw new Error('Copie SQLite interrompue (code ' + result + ').');
      }
      const total = capi.sqlite3_backup_pagecount(backup);
      onProgress(total - capi.sqlite3_backup_remaining(backup), total);
    } while (result !== capi.SQLITE_DONE);
  } finally {
    finish = capi.sqlite3_backup_finish(backup);
  }
  if (finish !== capi.SQLITE_OK) throw new Error('Sauvegarde SQLite incomplète (code ' + finish + ').');
  if (!inMemory && destination.selectValue('PRAGMA journal_mode=DELETE') !== 'delete') {
    throw new Error('Impossible de produire une SQLite autonome.');
  }
  verifySnapshot(destination);
}

export function streamDatabaseFile(sqlite3, database, writeChunk) {
  const { capi, wasm } = sqlite3;
  const bytes = database.selectValue('PRAGMA page_size') * database.selectValue('PRAGMA page_count');
  const scope = wasm.scopedAllocPush();
  let file;
  let methods;
  try {
    const pointer = wasm.scopedAlloc(wasm.ptr.size);
    const result = capi.sqlite3_file_control(database.pointer, 'main', capi.SQLITE_FCNTL_FILE_POINTER, pointer);
    const filePointer = wasm.peekPtr(pointer);
    if (result !== capi.SQLITE_OK || !filePointer) throw new Error('Fichier SQLite de sauvegarde inaccessible.');
    file = new capi.sqlite3_file(filePointer);
    methods = new capi.sqlite3_io_methods(file.$pMethods);
    const read = wasm.functionEntry(methods.$xRead);
    const buffer = wasm.scopedAlloc(CHUNK_BYTES);
    for (let offset = 0; offset < bytes; offset += CHUNK_BYTES) {
      const length = Math.min(CHUNK_BYTES, bytes - offset);
      if (read(filePointer, buffer, length, BigInt(offset)) !== capi.SQLITE_OK) {
        throw new Error('Lecture incomplète de la sauvegarde SQLite.');
      }
      // The callback consumes the view synchronously before the buffer is reused.
      writeChunk(wasm.heap8u().subarray(buffer, buffer + length), offset, bytes);
    }
    return bytes;
  } finally {
    methods?.dispose();
    file?.dispose();
    wasm.scopedAllocPop(scope);
  }
}
