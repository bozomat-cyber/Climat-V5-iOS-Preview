import { initZstd } from '../../node_modules/zstd-stream/dist/loader.js';
import { ZstdCompressor } from '../../node_modules/zstd-stream/dist/compressor.js';
import { pumpZstdFile } from '../zstd-file-pump.js';
import { applyTextMerge, planTextMerge, readExchangeOrigin, resolveTextMerge, writeExchangeOrigin } from './text-merge.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import sqliteWasmUrl from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url';
import { openPersonalBackup } from './personal-backup.js';
import { previewDictionaryDiff } from './dictionary-diff.js';
import { backupDatabase, streamDatabaseFile, verifySnapshot } from './sqlite-snapshot.js';
import { inspectWasmResponse } from '../wasm-response.js';
import { DICTIONARIES, installedDistribution } from './catalog.js';
import { markInstallStoredInPool, readInstallRecord, insertInstallRecord } from './install-records.js';
import {
  createPersonalEntry, editEntryTitle, editFieldValue, findIncomingFromDictionary, getDictionaryEntry, getEntryFields,
  getDictionarySources, getOutgoingRelations, isEntryTrashed, listTrashedEntries, searchDictionary, setEntryTrashState, validateDictionaryDatabase
} from './sqlite-adapters.js';

let sqliteReady;
let sqlite3;
let activeDb = null;
let activeId = null;
let activeFile = null;
const pools = new Map();
const poolNames = {
  resolutions: 'climat-resolutions-pilot-v1',
  lettres: 'climat-lettres-pocket-v1',
  'memoires-transgenerationnelles': 'climat-memoires-pocket-v1',
  emotions: 'climat-emotions-pocket-v1',
  conflits: 'climat-conflits-pocket-v1',
  anatomie: 'climat-anatomie-pocket-v1',
  pathologies: 'climat-pathologies-pocket-v1',
  prenoms: 'climat-prenoms-pocket-v1',
  manifestes: 'climat-manifestes-pocket-v1'
};

async function dictionaryPool(dictionaryId) {
  const name = poolNames[dictionaryId];
  if (!pools.has(dictionaryId)) {
    pools.set(dictionaryId, await sqlite3.installOpfsSAHPoolVfs({ name, directory: '.' + name, initialCapacity: 4 }));
  }
  return pools.get(dictionaryId);
}

async function existingDictionaryPool(root, dictionaryId) {
  try {
    await root.getDirectoryHandle('.' + poolNames[dictionaryId]);
  } catch (error) {
    if (error.name === 'NotFoundError') return null;
    throw error;
  }
  return dictionaryPool(dictionaryId);
}

let activeValidation;
let activeBytes;

async function ensureSQLite() {
  if (!sqliteReady) {
    sqliteReady = (async () => {
      const wasmUrl = new URL(sqliteWasmUrl, self.location.href).href;
      let response;
      // Dedicated workers may not be controlled by the page's service worker on iOS.
      if (typeof caches !== 'undefined') {
        const keys = (await caches.keys()).filter(k => k.startsWith('climat-v5-ios-pocket-'));
        for (const key of keys.reverse()) {
          const cached = await (await caches.open(key)).match(wasmUrl);
          if (cached) { response = cached; break; }
        }
      }
      if (!response) {
        try { response = await fetch(wasmUrl, { cache: 'default', credentials: 'same-origin' }); }
        catch (error) { throw new Error('Moteur SQLite WASM indisponible hors ligne : ' + error.message); }
      }
      const checked = await inspectWasmResponse(response);
      if (!checked.valid) throw new Error(checked.error || 'WASM SQLite invalide.');
      const { bytes } = checked;
      await WebAssembly.compile(bytes);
      return sqlite3InitModule({
        wasmBinary: bytes,
        locateFile(path) { return path === 'sqlite3.wasm' ? wasmUrl : new URL(path, self.location.href).href; }
      });
    })().catch((error) => { sqliteReady = null; throw error; });
  }
  sqlite3 = await sqliteReady;
  return sqlite3;
}

const dictionaryFor = (dictionaryId) => {
  const dictionary = DICTIONARIES.find((item) => item.id === dictionaryId);
  if (!dictionary) throw new Error('Dictionnaire inconnu : ' + dictionaryId);
  return dictionary;
};
const fileNameFor = (dictionaryId) => 'climat-v5-ios-preview-dict-' + (dictionaryId === 'resolutions' ? 'resolutions-pocket-v1' : dictionaryId) + '.sqlite';

function logicalName(dictionaryId, record, version) {
  if (record?.importKey && /^[a-f0-9-]{36}$/.test(record.importKey)) {
    return '/' + dictionaryId + '-restore-' + record.importKey + '.sqlite';
  }
  return '/' + dictionaryId + '-' + version.sqliteSha256 + '.sqlite';
}

async function rootDirectory() {
  if (!navigator.storage?.getDirectory) throw new Error('OPFS n’est pas disponible dans ce navigateur.');
  return navigator.storage.getDirectory();
}

async function closeActive() {
  if (activeDb) {
    try { if (activeDb.isOpen()) activeDb.close(); } catch { /* close is best effort */ }
  }
  activeDb = null; activeId = null; activeFile = null;
}

async function openDictionary(dictionaryId, { preferPool = false } = {}) {
  const dictionary = dictionaryFor(dictionaryId);
  const fileName = fileNameFor(dictionaryId);
  if (activeId === dictionaryId && activeDb?.isOpen()) return { db: activeDb, dictionary, fileName, validation: activeValidation, bytes: activeBytes };
  await closeActive();
  const root = await rootDirectory();
  await ensureSQLite();
  const record = await readInstallRecord(dictionaryId);
  const version = record?.fileName === fileName ? installedDistribution(dictionary, record.sqliteSha256) : dictionary;
  if (!version) throw new Error('Version locale inconnue.');
  const logical = logicalName(dictionaryId, record, version);
  const supportsNative = typeof sqlite3.oo1.OpfsDb === 'function';
  const supportsPool = typeof sqlite3.installOpfsSAHPoolVfs === 'function';
  // An update can enable the native VFS on a browser that used SAHPOOL before.
  // Reopen the verified installation in its existing pool to retain local edits.
  const previousPool = supportsPool && record?.fileName === fileName
    ? await existingDictionaryPool(root, dictionaryId)
    : null;
  let db;
  let bytes = record?.importKey ? record.bytes : version.sqliteBytes;
  if (previousPool?.getFileNames().includes(logical)) {
    db = new previousPool.OpfsSAHPoolDb(logical, 'w');
  } else {
    if (record?.storage === 'pool') throw new Error('La copie SQLite active est introuvable.');
    const handle = await root.getFileHandle(fileName);
    const file = await handle.getFile();
    if (file.size < 100) throw new Error('Le fichier installé est incomplet ou trop petit.');
    const header = new TextDecoder().decode(await file.slice(0, 16).arrayBuffer());
    if (header !== 'SQLite format 3\u0000') throw new Error('L’en-tête du fichier ne correspond pas à SQLite.');
    bytes = file.size;
    if (supportsNative && !(preferPool && supportsPool && !record)) {
      db = new sqlite3.oo1.OpfsDb('/' + fileName, 'w');
    } else {
      if (!supportsPool) throw new Error('SAHPOOL indisponible.');
      if (file.size !== version.sqliteBytes) throw new Error('SQLite incomplète.');
      const pool = previousPool ?? await dictionaryPool(dictionaryId);
      if (!pool.getFileNames().includes(logical)) {
        let offset = 0;
        await pool.importDb(logical, async () => {
          if (offset >= file.size) return undefined;
          const end = Math.min(file.size, offset + 1024*1024);
          const chunk = new Uint8Array(await file.slice(offset,end).arrayBuffer());
          offset = end;
          return chunk;
        });
        if (offset !== file.size) throw new Error('Import progressif incomplet.');
      }
      db = new pool.OpfsSAHPoolDb(logical, 'w');
    }
  }
  try {
    if (record?.importKey) db.exec('PRAGMA trusted_schema=OFF');
    const validation = validateDictionaryDatabase(db, dictionary);
    activeDb = db; activeId = dictionaryId; activeFile = fileName; activeValidation = validation; activeBytes = bytes;
    return { db, dictionary, fileName, validation, bytes };
  } catch (error) {
    try { db.close(); } catch { /* close failed database */ }
    throw error;
  }
}

async function releaseStagingCopy(dictionaryId = 'pathologies') {
  const dictionary = dictionaryFor(dictionaryId);
  const fileName = fileNameFor(dictionaryId);
  const record = await readInstallRecord(dictionaryId);
  if (record?.fileName !== fileName || record.sqliteSha256 !== dictionary.sqliteSha256) return false;
  const root = await rootDirectory();
  let file;
  try {
    file = await (await root.getFileHandle(fileName)).getFile();
  } catch (error) {
    if (error.name === 'NotFoundError') return false;
    throw error;
  }
  if (file.size !== dictionary.sqliteBytes) return false;
  await closeActive();
  await ensureSQLite();
  if (typeof sqlite3.installOpfsSAHPoolVfs !== 'function') return false;
  const pool = await existingDictionaryPool(root, dictionaryId);
  const logical = '/' + dictionaryId + '-' + record.sqliteSha256 + '.sqlite';
  if (!pool?.getFileNames().includes(logical)) return false;
  const db = new pool.OpfsSAHPoolDb(logical, 'w');
  try {
    validateDictionaryDatabase(db, dictionary);
    if (db.selectValue('PRAGMA quick_check') !== 'ok') return false;
  } finally {
    db.close();
  }
  const digest = sha256.create();
  const step = 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += step) {
    digest.update(new Uint8Array(await file.slice(offset, offset + step).arrayBuffer()));
  }
  if (bytesToHex(digest.digest()) !== record.sqliteSha256) return false;
  await markInstallStoredInPool(record);
  const current = await (await root.getFileHandle(fileName)).getFile();
  if (current.lastModified !== file.lastModified || current.size !== file.size) return false;
  await root.removeEntry(fileName);
  return true;
}

async function listInstalled({ verifiedOnly = false } = {}) {
  const root = await rootDirectory();
  const installed = new Map();
  for await (const [name, handle] of root.entries()) {
    const match = /^climat-v5-ios-preview-dict-([a-z0-9-]+)\.sqlite$/.exec(name);
    if (!match || handle.kind !== 'file') continue;
    if (match[1] === 'resolutions') continue;
    const dictionaryId = match[1] === 'resolutions-pocket-v1' ? 'resolutions' : match[1];
    const dictionary = DICTIONARIES.find((item) => item.id === dictionaryId);
    if (!dictionary) continue;
    const file = await handle.getFile();
    if (verifiedOnly) {
      const record = await readInstallRecord(dictionaryId);
      const version = record && installedDistribution(dictionary, record.sqliteSha256);
      if (!version || record.fileName !== name || file.size < version.sqliteBytes) continue;
    }
    installed.set(dictionaryId, { id: dictionaryId, bytes: file.size, lastModified: file.lastModified, fileName: name });
  }
  for (const dictionary of DICTIONARIES) {
    if (installed.has(dictionary.id)) continue;
    const record = await readInstallRecord(dictionary.id);
    if (record?.storage === 'pool') {
      const version = installedDistribution(dictionary, record.sqliteSha256);
      if (!version) continue;
      await ensureSQLite();
      const pool = await existingDictionaryPool(root, record.id);
      const logical = logicalName(record.id, record, version);
      if (pool?.getFileNames().includes(logical)) installed.set(record.id, record);
    }
  }
  return [...installed.values()];
}

async function searchOne(dictionaryId, term, limit, offset = 0) {
  const { db, dictionary } = await openDictionary(dictionaryId);
  return searchDictionary(db, dictionary, term, limit, offset);
}

async function searchAll(term, limit = 50) {
  const installed = await listInstalled({ verifiedOnly: true });
  const collected = [];
  const perDictionaryLimit = Math.max(1, Math.min(20, Math.ceil(limit / Math.max(1, installed.length)) + 2));
  for (const item of installed) {
    try {
      const result = await searchOne(item.id, term, perDictionaryLimit);
      collected.push(...result.rows);
    } catch (error) {
      console.warn('Dictionnaire non accessible :', error.message);
    } finally {
      await closeActive();
    }
  }
  collected.sort((a, b) => String(a.title).localeCompare(String(b.title), 'fr') || a.dictionaryName.localeCompare(b.dictionaryName, 'fr') || a.id.localeCompare(b.id));
  return { rows: collected.slice(0, limit), more: collected.length > limit, installed: installed.map((x) => x.id), totalScanned: collected.length };
}

async function incomingAll(dictionaryId, entryId) {
  const target = dictionaryFor(dictionaryId);
  const installed = await listInstalled({ verifiedOnly: true });
  const relations = [];
  for (const source of installed) {
    try {
      const { db, dictionary } = await openDictionary(source.id);
      relations.push(...findIncomingFromDictionary(db, dictionary, target, entryId)
        .filter((relation) => !isEntryTrashed(db, relation.sourceId)));
    } catch (error) {
      console.warn('Dictionnaire non accessible :', error.message);
    } finally {
      await closeActive();
    }
  }
  const unique = new Map();
  for (const relation of relations) {
    const key = JSON.stringify([relation.sourceDictionary, relation.sourceId, relation.targetDictionary, relation.targetId, relation.relation_type, relation.direction || '', relation.note || '']);
    if (!unique.has(key)) unique.set(key, relation);
  }
  return [...unique.values()];
}

async function deleteDictionary(dictionaryId) {
  dictionaryFor(dictionaryId);
  if (activeDb?.isOpen()) activeDb.close();
  activeDb = null; activeId = null; activeFile = null; activeValidation = null; activeBytes = null;
  const root = await rootDirectory();
  const names = [fileNameFor(dictionaryId)];
  if (dictionaryId === 'resolutions') names.push('climat-v5-ios-preview-dict-resolutions.sqlite');
  const targets = new Set(names.flatMap(name => ['', '-journal', '-wal', '-shm'].map(suffix => name + suffix)));
  const poolName = '.' + poolNames[dictionaryId];
  async function measure(dir, scoped = false) {
    let bytes = 0;
    for await (const [name, handle] of dir.entries()) {
      if (!scoped && !targets.has(name) && name !== poolName) continue;
      bytes += handle.kind === 'file' ? (await handle.getFile()).size : await measure(handle, true);
    }
    return bytes;
  }
  const beforeBytes = await measure(root);
  const remove = async (name, recursive = false) => {
    try { await root.removeEntry(name, {recursive}); }
    catch (error) { if (error.name !== 'NotFoundError') throw error; }
  };
  const pool = pools.get(dictionaryId);
  if (pool) {
    await pool.removeVfs();
    pools.delete(dictionaryId);
  }
  await remove(poolName, true);
  for (const name of targets) await remove(name);
  const afterBytes = await measure(root);
  for await (const [name] of root.entries()) {
    if (targets.has(name) || name === poolName) throw new Error('Fichier résiduel : ' + name);
  }
  return {deleted: true, beforeBytes, afterBytes, removedBytes: beforeBytes - afterBytes};
}
async function exportSnapshot(dictionaryId, onProgress, { zstd = false } = {}) {
  onProgress('Ouverture du dictionnaire', 0, 0);
  const record = await readInstallRecord(dictionaryId);
  if (!record) throw new Error('Dictionnaire non installé.');
  const { db } = await openDictionary(dictionaryId);
  const root = await rootDirectory();
  const key = 'climat-export-' + crypto.randomUUID();
  const fileName = key + (zstd ? '.sqlite.zst' : '.sqlite');
  const pageBytes = db.selectValue('PRAGMA page_size') * db.selectValue('PRAGMA page_count');
  const inMemory = pageBytes <= 16 * 1024 * 1024;
  let pool, snapshot, target, compressor;
  let completed = false;
  try {
    onProgress('Préparation de la copie de travail', 0, 0);
    if (inMemory) snapshot = new sqlite3.oo1.DB(':memory:');
    else {
      pool = await sqlite3.installOpfsSAHPoolVfs({name: key, directory: '.' + key, initialCapacity: 3});
      snapshot = new pool.OpfsSAHPoolDb('/snapshot.sqlite', 'c');
    }
    backupDatabase(sqlite3, db, snapshot, (done, total) => onProgress('Copie SQLite', done, total), { inMemory });
    writeExchangeOrigin(snapshot, dictionaryId, record.sqliteSha256);
    verifySnapshot(snapshot);
    onProgress('Ouverture du fichier de sauvegarde', 0, 0);
    target = await (await root.getFileHandle(fileName, {create: true})).createSyncAccessHandle();
    if (zstd) {
      await initZstd();
      compressor = new ZstdCompressor(19);
      await compressor.init();
    }
    const digest = sha256.create();
    let bytes = 0;
    const emit = chunk => {
      if (!chunk.byteLength) return;
      if (target.write(chunk, {at: bytes}) !== chunk.byteLength) throw new Error('Écriture de sauvegarde incomplète.');
      digest.update(chunk);
      bytes += chunk.byteLength;
    };
    const write = (chunk, offset, total) => {
      if (compressor) {
        for (let i = 0; i < chunk.byteLength; i += compressor.inputBufferSize) {
          emit(compressor.compressStep(chunk, i, Math.min(compressor.inputBufferSize, chunk.byteLength - i)));
        }
      } else emit(chunk);
      onProgress(zstd ? 'Compression Zstandard' : 'Préparation du fichier', offset + chunk.byteLength, total);
    };
    if (inMemory) {
      const contents = sqlite3.capi.sqlite3_js_db_export(snapshot.pointer);
      write(contents, 0, contents.byteLength);
    } else streamDatabaseFile(sqlite3, snapshot, write);
    if (compressor) {
      let result;
      do {
        result = compressor.compressFinish();
        emit(result.output);
      } while (!result.done);
    }
    target.flush();
    if (target.getSize() !== bytes) throw new Error('Taille de la sauvegarde incorrecte.');
    completed = true;
    return { fileName, bytes, sha256: bytesToHex(digest.digest()), originSha256: record.sqliteSha256 };
  } finally {
    try {
      compressor?.destroy();
      target?.close();
      snapshot?.close();
      await pool?.removeVfs();
    } finally {
      if (!completed) await root.removeEntry(fileName).catch(() => {});
    }
  }
}

const MAX_EXTERNAL_SQLITE_BYTES = 1024 ** 3;
let activeMerge;

async function hashFile(file) {
  const digest = sha256.create();
  for (let offset = 0; offset < file.size; offset += 1024 * 1024) {
    digest.update(new Uint8Array(await file.slice(offset, offset + 1024 * 1024).arrayBuffer()));
  }
  return bytesToHex(digest.digest());
}

async function withStagedSQLite(file, label, onProgress, use, officialVersion, backupMember) {
  if (!backupMember && (!(file instanceof Blob) || file.size < 100 || file.size > MAX_EXTERNAL_SQLITE_BYTES)) {
    throw new Error('Choisissez une SQLite de taille comprise entre 100 octets et 1 Gio.');
  }
  const header = backupMember ? new Uint8Array() : new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const compressed = Boolean(officialVersion && header[0] === 0x28 && header[1] === 0xb5 && header[2] === 0x2f && header[3] === 0xfd);
  if (!backupMember && !compressed && new TextDecoder().decode(header) !== 'SQLite format 3\u0000') throw new Error('Signature SQLite invalide.');
  const expectedSize = backupMember?.item.bytes ?? officialVersion?.sqliteBytes ?? file.size;
  if ((!backupMember && !compressed && file.size !== expectedSize) ||
      (compressed && officialVersion.archiveBytes && file.size !== officialVersion.archiveBytes)) {
    throw new Error('La taille de la référence ne correspond pas à la distribution locale d’origine.');
  }
  const free = await navigator.storage?.estimate?.();
  if (free?.quota && expectedSize > free.quota - free.usage) throw new Error('Espace insuffisant pour examiner le fichier.');
  const key = 'climat-compare-' + crypto.randomUUID();
  const pool = await sqlite3.installOpfsSAHPoolVfs({name: key, directory: '.' + key, initialCapacity: 2});
  const path = '/comparison.sqlite';
  let incoming;
  try {
    let offset = 0;
    const digest = sha256.create();
    const consume = bytes => {
      offset += bytes.length;
      if (offset > expectedSize) throw new Error('Taille décompressée supérieure à celle de la référence.');
      digest.update(bytes);
      onProgress(label, offset, expectedSize);
      return bytes;
    };
    if (compressed || backupMember) {
      const stream = new TransformStream();
      const writer = compressed ? stream.writable.getWriter() : null;
      const reader = stream.readable.getReader();
      const decoder = backupMember ? backupMember.bundle.extract(backupMember.item, stream.writable) : pumpZstdFile(file, { onOutputChunk: chunk => writer.write(chunk.slice()) })
        .then(() => writer.close(), async error => { await writer.abort(error).catch(() => {}); throw error; });
      decoder.catch(() => {});
      try {
        await pool.importDb(path, async () => {
          const {done, value} = await reader.read();
          return done ? undefined : consume(value);
        });
        await decoder;
      } finally {
        await reader.cancel().catch(() => {});
        await decoder.catch(() => {});
        reader.releaseLock();
        writer?.releaseLock();
      }
    } else await pool.importDb(path, async () => {
      if (offset >= file.size) return undefined;
      return consume(new Uint8Array(await file.slice(offset, offset + 1024 * 1024).arrayBuffer()));
    });
    if (offset !== expectedSize) throw new Error('Lecture SQLite interrompue.');
    const hash = bytesToHex(digest.digest());
    if (backupMember && hash !== backupMember.item.sha256) throw new Error('SHA-256 du membre ZIP incorrecte.');
    if (officialVersion && hash !== officialVersion.sqliteSha256) throw new Error('SHA-256 de la référence officielle incorrecte.');
    incoming = new pool.OpfsSAHPoolDb(path, 'r');
    incoming.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
    onProgress('Contrôle SQLite', 0, 0);
    verifySnapshot(incoming);
    return await use(incoming, hash);
  } finally {
    try { incoming?.close(); }
    finally { await pool.removeVfs(); }
  }
}

async function compareSQLite(dictionaryId, file, onProgress) {
  activeMerge = null;
  if (!await readInstallRecord(dictionaryId)) throw new Error('Installez le dictionnaire avant de comparer.');
  const { db: local, dictionary } = await openDictionary(dictionaryId);
  return withStagedSQLite(file, 'Lecture du fichier', onProgress, (incoming) => {
    local.exec('BEGIN');
    try {
      return previewDictionaryDiff(local, incoming, dictionary, (done, total) => onProgress('Comparaison', done, total));
    } finally { local.exec('ROLLBACK'); }
  });
}

async function compareBackupZip(file, onProgress) {
  activeMerge = null;
  const bundle = await openPersonalBackup(file);
  const results = [];
  try {
    for (const item of bundle.dictionaries) {
      try {
        if (!await readInstallRecord(item.id)) {
          results.push({id: item.id, status: 'absent'});
          continue;
        }
        const {db: local, dictionary} = await openDictionary(item.id);
        const progress = (label, done, total) => onProgress(dictionary.label + ' · ' + label, done, total);
        const report = await withStagedSQLite(null, 'Lecture du ZIP', progress, incoming => {
          local.exec('BEGIN');
          try {
            return previewDictionaryDiff(local, incoming, dictionary, (done, total) => progress('Comparaison', done, total));
          } finally { local.exec('ROLLBACK'); }
        }, null, {bundle, item});
        results.push({id: item.id, status: 'compared', counts: report.counts});
      } catch (error) {
        results.push({id: item.id, status: 'error', message: error.message});
      }
    }
    return results;
  } finally { await bundle.close(); }
}

function revision(db) {
  return [db.selectValue('PRAGMA data_version'), db.selectValue('SELECT total_changes()')].join(':');
}

function checkMerge(token) {
  const session = activeMerge;
  if (!session || session.token !== token || session.db !== activeDb || !activeDb.isOpen() ||
      revision(activeDb) !== session.revision) {
    throw new Error('Le dictionnaire local a changé ou a été fermé. Relancez la comparaison.');
  }
  return session;
}

async function prepareTextMerge(dictionaryId, file, referenceFile, onProgress) {
  activeMerge = null;
  const record = await readInstallRecord(dictionaryId);
  if (!record) throw new Error('Dictionnaire local introuvable.');
  const dictionaryVersion = installedDistribution(dictionaryFor(dictionaryId), record.sqliteSha256);
  if (!dictionaryVersion) throw new Error('Distribution locale d’origine inconnue.');
  const { db: local, dictionary } = await openDictionary(dictionaryId);
  const prepare = (reference, hash) => withStagedSQLite(file, 'Lecture de la version à fusionner', onProgress, (incoming, incomingSha256) => {
    if (reference && readExchangeOrigin(incoming, dictionaryId) !== hash && incomingSha256 !== hash) {
      throw new Error('La version importée doit être un export qui indique cette distribution d’origine.');
    }
    local.exec('BEGIN');
    const start = revision(local);
    let plan;
    try {
      plan = planTextMerge(local, incoming, reference, dictionary,
        (done, total) => onProgress('Analyse des intitulés et rubriques', done, total));
    } finally { local.exec('ROLLBACK'); }
    const token = crypto.randomUUID();
    activeMerge = {token, db: local, dictionary, plan, revision: start, incomingSha256, originSha256: hash ?? ''};
    checkMerge(token);
    return {token, ...plan};
  });
  return referenceFile
    ? withStagedSQLite(referenceFile, 'Lecture de la référence officielle', onProgress, prepare, dictionaryVersion)
    : prepare(null, null);
}

async function backupTextMerge(token, onProgress) {
  const session = checkMerge(token);
  const snapshot = await exportSnapshot(session.dictionary.id, onProgress);
  try { checkMerge(token); }
  catch (error) {
    const root = await rootDirectory();
    await root.removeEntry(snapshot.fileName).catch(() => {});
    throw error;
  }
  session.backup = {bytes: snapshot.bytes, sha256: snapshot.sha256};
  return snapshot;
}

async function commitTextMerge({token, selections, acceptCompatible, backup, additions, additionsOnly, trashEntries}, onProgress) {
  const session = checkMerge(token);
  if (!(backup instanceof Blob) || backup.size !== session.backup?.bytes) {
    throw new Error('Sélectionnez le fichier de sauvegarde préparé pour cette fusion.');
  }
  onProgress('Vérification de la sauvegarde', 0, 0);
  if (await hashFile(backup) !== session.backup.sha256) throw new Error('La sauvegarde sélectionnée a une empreinte différente.');
  const selection = resolveTextMerge(session.plan, selections, acceptCompatible, { additions, additionsOnly, trashEntries });
  const stats = applyTextMerge(session.db, session.dictionary, selection,
    { incomingSha256: session.incomingSha256, backupSha256: session.backup.sha256, originSha256: session.originSha256 }, () => checkMerge(token));
  activeValidation.entryCount += stats.created;
  activeMerge = null;
  return { ...stats, preserved: session.plan.preserved, unsupported: session.plan.unsupported, backupSha256: session.backup.sha256 };
}

async function restoreBackupMember(bundle, item, onProgress) {
  const dictionary = dictionaryFor(item.id);
  if (await readInstallRecord(item.id)) return 'installed';
  const root = await rootDirectory();
  const fileName = fileNameFor(item.id);
  try {
    await root.getFileHandle(fileName);
    return 'interrupted';
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
  }
  await ensureSQLite();
  const estimate = await navigator.storage?.estimate?.();
  if (estimate?.quota && item.bytes > estimate.quota - estimate.usage) throw new Error('Espace disponible insuffisant.');
  const importKey = crypto.randomUUID();
  const record = {
    id: item.id, fileName, importKey, bytes: item.bytes, sqliteSha256: item.originSha256,
    storage: 'pool', modified: true, installedAt: new Date().toISOString()
  };
  const path = logicalName(item.id, record, dictionary);
  const pool = await dictionaryPool(item.id);
  const stream = new TransformStream();
  const reader = stream.readable.getReader();
  const extraction = bundle.extract(item, stream.writable);
  // The consumer verifies the digest after the ZIP reader has checked its CRC.
  extraction.catch(() => {});
  let stored = false;
  try {
    let count = 0;
    const digest = sha256.create();
    await pool.importDb(path, async () => {
      const { done, value } = await reader.read();
      if (done) return undefined;
      count += value.length;
      if (count > (item.bytes ?? MAX_EXTERNAL_SQLITE_BYTES)) throw new Error('Le membre dépasse sa taille déclarée.');
      digest.update(value);
      onProgress(item.id, count, item.bytes ?? 0);
      return value;
    });
    await extraction;
    record.snapshotSha256 = bytesToHex(digest.digest());
    record.bytes = count;
    if ((item.bytes != null && count !== item.bytes) || (item.sha256 && record.snapshotSha256 !== item.sha256)) {
      throw new Error('SHA-256 ou taille de sauvegarde incorrecte.');
    }
    const db = new pool.OpfsSAHPoolDb(path, 'r');
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;');
      if (db.selectValue("SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger'")) {
        throw new Error('Cette sauvegarde contient des déclencheurs SQLite incompatibles.');
      }
      const declaredOrigin = readExchangeOrigin(db, item.id);
      if (item.originSha256 && declaredOrigin && item.originSha256 !== declaredOrigin) {
        throw new Error('La filiation SQLite diffère de celle du ZIP.');
      }
      record.sqliteSha256 = item.originSha256 ?? declaredOrigin;
      if (!installedDistribution(dictionary, record.sqliteSha256)) throw new Error('Distribution d’origine absente ou inconnue.');
      validateDictionaryDatabase(db, dictionary);
      verifySnapshot(db);
    } finally { db.close(); }
    await insertInstallRecord(record);
    stored = true;
    return 'restored';
  } finally {
    if (!stored) {
      await reader.cancel().catch(() => {});
      await extraction.catch(() => {});
      pool.unlink(path);
    }
    reader.releaseLock();
  }
}

async function restorePersonalBackup(file, onProgress) {
  const bundle = await openPersonalBackup(file);
  const results = [];
  try {
    for (const item of bundle.dictionaries) {
      try { results.push({id: item.id, status: await restoreBackupMember(bundle, item, onProgress)}); }
      catch (error) { results.push({id: item.id, status: 'error', message: error.message}); }
    }
    return results;
  } finally { await bundle.close(); }
}

async function execute(type, payload = {}, onProgress) {
  if (type === 'restorePersonalBackup') return restorePersonalBackup(payload.file, onProgress);
  if (type === 'restoreIndividualBackup') {
    const file = payload.file;
    if (!(file instanceof Blob) || file.size < 4 || file.size > MAX_EXTERNAL_SQLITE_BYTES) throw new Error('Taille de sauvegarde incompatible.');
    const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    const zstd = magic[0] === 0x28 && magic[1] === 0xb5 && magic[2] === 0x2f && magic[3] === 0xfd;
    if (!zstd && file.size < 100) throw new Error('Taille de sauvegarde incompatible.');
    const extract = async (_item, destination) => {
      if (!zstd) return file.stream().pipeTo(destination);
      const writer = destination.getWriter();
      try {
        await pumpZstdFile(file, {onOutputChunk: chunk => writer.write(chunk.slice())});
        await writer.close();
      } catch (error) {
        await writer.abort(error).catch(() => {});
        throw error;
      } finally { writer.releaseLock(); }
    };
    return restoreBackupMember({extract}, {id: payload.dictionaryId, bytes: zstd ? null : file.size}, onProgress);
  }
  if (type === 'prepareTextMerge') return prepareTextMerge(payload.dictionaryId, payload.file, payload.reference, onProgress);
  if (type === 'backupTextMerge') return backupTextMerge(payload.token, onProgress);
  if (type === 'commitTextMerge') return commitTextMerge(payload, onProgress);
  if (type === 'mergeHistory') {
    const {db} = await openDictionary(payload.dictionaryId);
    if (!db.selectValue("SELECT 1 FROM sqlite_schema WHERE name='climat_merge_history' AND type='table'")) return [];
    return db.selectObjects('SELECT merged_at, incoming_sha256, backup_sha256, origin_sha256, stats FROM climat_merge_history ORDER BY id DESC LIMIT 50');
  }
  if (type === 'cancelTextMerge') { activeMerge = null; return; }
  if (type === 'compareBackupZip') return compareBackupZip(payload.file, onProgress);
  if (type === 'compareSQLite') return compareSQLite(payload.dictionaryId, payload.file, onProgress);
  if (type === 'exportSnapshot') return exportSnapshot(payload.dictionaryId, onProgress, {zstd: payload.zstd === true});
  if (type === 'releaseStagingCopy') return releaseStagingCopy(payload.dictionaryId);
  if (type === 'deleteDictionary') return deleteDictionary(payload.dictionaryId);
  if (type === 'status') {
    const installed = await listInstalled();
    return {
      dictionaries: DICTIONARIES.map((d) => {
        const row = installed.find((x) => x.id === d.id);
        return { ...d, state: row ? 'available' : 'not-installed', installedBytes: row?.bytes ?? 0 };
      })
    };
  }
  if (type === 'listInstalled') return listInstalled();
  if (type === 'open' || type === 'verifyInstall') {
    const opened = await openDictionary(payload.dictionaryId, { preferPool: type === 'verifyInstall' });
    if (type === 'verifyInstall' && opened.db.selectValue('PRAGMA quick_check') !== 'ok') {
      await closeActive();
      throw new Error('Le contrôle d’intégrité SQLite a échoué.');
    }
    return { dictionary: opened.dictionary, entryCount: opened.validation.entryCount, bytes: opened.bytes, fileName: opened.fileName };
  }
  if (type === 'sizeReport') {
    const {db} = await openDictionary(payload.dictionaryId);
    const scalar = (sql) => db.selectValue(sql);
    const pageSize = scalar('PRAGMA page_size');
    const pageCount = scalar('PRAGMA page_count');
    const freePages = scalar('PRAGMA freelist_count');
    let objects = [], error = null;
    try { objects = db.exec({sql:'SELECT name, sum(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC LIMIT 30',rowMode:'object',returnValue:'resultRows'}); }
    catch(e) { error = String(e.message || e); }
    let metadata = [], metadataError = null;
    if (payload.dictionaryId === 'resolutions') {
      try {
        const columns = db.selectArrays('PRAGMA table_info(metadata)').map(r=>r[1]);
        const q = s => '"' + s.replaceAll('"','""') + '"';
        const key = columns.find(x=>['key','name','meta_key'].includes(x));
        const value = columns.find(x=>['value','value_json','meta_value'].includes(x));
        if (!key || !value) throw new Error('Colonnes : '+columns.join(', '));
        metadata = db.selectObjects('SELECT substr(CAST('+q(key)+' AS TEXT),1,120) AS key, length(CAST('+q(value)+' AS BLOB)) AS bytes FROM metadata ORDER BY bytes DESC LIMIT 15');
      } catch(e) { metadataError = String(e.message || e); }
    }
    return {pageSize,pageCount,freePages,objects,error,metadata,metadataError};
  }
  if (type === 'close') { await closeActive(); return { closed: true }; }
  if (type === 'search') return searchOne(payload.dictionaryId, payload.term || '', payload.limit, payload.offset);
  if (type === 'searchAll') return searchAll(payload.term || '', payload.limit);
  if (type === 'newEntryFields' || type === 'createEntry') {
    for (const relation of payload.relations ?? []) {
      if (!/^[1-9]\d{0,15}$/.test(relation.targetId) || !relation.type) throw new Error('Identifiant ou type de relation invalide.');
      if (!await readInstallRecord(relation.targetDictionary)) throw new Error('Installez le dictionnaire cible avant de créer la relation.');
      const target = await openDictionary(relation.targetDictionary);
      if (!getDictionaryEntry(target.db, target.dictionary, relation.targetId)) throw new Error('La fiche cible est introuvable.');
    }
    const { db, dictionary } = await openDictionary(payload.dictionaryId);
    if (type === 'newEntryFields') return getEntryFields(db, dictionary);
    const entry = createPersonalEntry(db, dictionary, payload.title, payload.values, payload.sources, payload.relations);
    activeValidation.entryCount++;
    return entry;
  }
  if (type === 'trashList' || type === 'trashEntry' || type === 'restoreEntry' || type === 'entryTrashed') {
    const { db, dictionary } = await openDictionary(payload.dictionaryId);
    if (type === 'trashList') return listTrashedEntries(db, dictionary);
    if (type === 'entryTrashed') return isEntryTrashed(db, payload.entryId);
    return setEntryTrashState(db, dictionary, payload.entryId, type === 'trashEntry');
  }
  if (type === 'entry') {
    const opened = await openDictionary(payload.dictionaryId);
    const result = getDictionaryEntry(opened.db, opened.dictionary, payload.entryId);
    if (!result) throw new Error('Fiche introuvable dans le dictionnaire indiqué.');
    return result;
  }
  if (type === 'sources') {
    const opened = await openDictionary(payload.dictionaryId);
    return getDictionarySources(opened.db, opened.dictionary, payload.entryId);
  }
  if (type === 'outgoing') {
    const opened = await openDictionary(payload.dictionaryId);
    return getOutgoingRelations(opened.db, opened.dictionary, payload.entryId);
  }
  if (type === 'incoming') return incomingAll(payload.dictionaryId, payload.entryId);
  if (type === 'editTitle') {
    const opened = await openDictionary(payload.dictionaryId);
    return editEntryTitle(opened.db, opened.dictionary, payload.entryId, payload.title);
  }
  if (type === 'editField') {
    const opened = await openDictionary(payload.dictionaryId);
    return editFieldValue(opened.db, opened.dictionary, payload.entryId, payload.fieldKey, payload.value);
  }
  throw new Error('Commande multibase inconnue : ' + type);
}

let requestQueue = Promise.resolve();
self.addEventListener('message', (event) => {
  const message = event.data || {};
  const task = requestQueue.then(async () => {
    let lastProgress = 0;
    const onProgress = (label, done, total) => {
      if (done !== total && Date.now() - lastProgress < 200) return;
      lastProgress = Date.now();
      self.postMessage({ id: message.id, progress: { label, done, total } });
    };
    try { self.postMessage({ id: message.id, result: await execute(message.type, message.payload || {}, onProgress) }); }
    catch (error) { self.postMessage({ id: message.id, error: String(error?.message || error), errorName: error?.name || 'Error' }); }
  });
  requestQueue = task.then(() => undefined, () => undefined);
});
