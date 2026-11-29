import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import sqliteWasmUrl from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url';
import { inspectWasmResponse } from '../wasm-response.js';
import { DICTIONARIES } from './catalog.js';
import { deleteInstallRecord, readInstallRecords, saveInstallRecord } from './install-records.js';
import {
  editDictionaryEntry, findIncomingFromDictionary, getDictionaryEntry,
  getDictionarySources, getOutgoingRelations, searchDictionary, validateDictionaryDatabase
} from './sqlite-adapters.js';

let sqliteReady;
let sqlite3;
let activeDb = null;
let activeId = null;
let activeFile = null;
const pools = new Map();
let activePool;
const legacyPools = {
  resolutions: 'climat-resolutions-pilot-v1',
  lettres: 'climat-lettres-pocket-v1',
  'memoires-transgenerationnelles': 'climat-memoires-pocket-v1',
  emotions: 'climat-emotions-pocket-v1',
  conflits: 'climat-conflits-pocket-v1',
  anatomie: 'climat-anatomie-pocket-v1'
};
const poolNameFor = (id) => 'climat-' + id + '-editorial-v2';
const logicalNameFor = (id, sha) => '/' + id + '-' + sha + '.sqlite';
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

async function rootDirectory() {
  if (!navigator.storage?.getDirectory) throw new Error('OPFS n’est pas disponible dans ce navigateur.');
  return navigator.storage.getDirectory();
}

async function getPool(name) {
  await ensureSQLite();
  if (!pools.has(name)) {
    const pool = await sqlite3.installOpfsSAHPoolVfs({ name, directory: '.' + name, initialCapacity: 4 });
    pools.set(name, pool);
  }
  return pools.get(name).unpauseVfs();
}

async function closeActive() {
  if (activeDb?.isOpen()) activeDb.close();
  activeDb = null;
  activeId = null;
  activeFile = null;
  if (activePool) activePool.pauseVfs();
  activePool = null;
}

async function removeFile(root, name, options) {
  try { await root.removeEntry(name, options); }
  catch (error) { if (error.name !== 'NotFoundError') throw error; }
}

async function readFile(root, name) {
  return (await root.getFileHandle(name)).getFile();
}

async function importFile(pool, logical, file) {
  let offset = 0;
  await pool.importDb(logical, async () => {
    if (offset >= file.size) return undefined;
    const end = Math.min(file.size, offset + 1024 * 1024);
    const chunk = new Uint8Array(await file.slice(offset, end).arrayBuffer());
    offset = end;
    return chunk;
  });
  if (offset !== file.size) throw new Error('Import progressif incomplet.');
}

async function commitInstallation(dictionaryId, stageName) {
  const dictionary = dictionaryFor(dictionaryId);
  await closeActive();
  if ((await readInstallRecords()).some((r) => r.id === dictionaryId)) {
    throw new Error('Une installation locale est déjà enregistrée.');
  }
  const root = await rootDirectory();
  const file = await readFile(root, stageName);
  if (file.size !== dictionary.sqliteBytes) throw new Error('SQLite incomplète.');
  const pool = await getPool(poolNameFor(dictionaryId));
  const logical = logicalNameFor(dictionaryId, dictionary.sqliteSha256);
  try {
    // With no committed record this slot can only be a previous interrupted import.
    await importFile(pool, logical, file);
    const db = new pool.OpfsSAHPoolDb(logical, 'w');
    try { validateDictionaryDatabase(db, dictionary); }
    finally { db.close(); }
    await saveInstallRecord({
      id: dictionaryId, fileName: logical, bytes: file.size, sqliteSha256: dictionary.sqliteSha256,
      storage: 'sahpool', stageName, installedAt: new Date().toISOString(), modified: false
    });
  } catch (error) {
    pool.unlink(logical);
    throw error;
  } finally { pool.pauseVfs(); }
  try { await removeFile(root, stageName); } catch (error) { console.warn(error); }
}

async function openDictionary(dictionaryId) {
  const dictionary = dictionaryFor(dictionaryId);
  if (activeId === dictionaryId && activeDb?.isOpen()) {
    return { db: activeDb, dictionary, fileName: activeFile, validation: activeValidation, bytes: activeBytes };
  }
  await closeActive();
  const record = (await readInstallRecords()).find((r) => r.id === dictionaryId);
  if (!record) throw new Error('Ce dictionnaire n’est pas installé.');
  const root = await rootDirectory();
  let db;
  let bytes = record.bytes;
  try {
    await ensureSQLite();
    if (record.storage === 'sahpool') {
      activePool = await getPool(poolNameFor(dictionaryId));
      db = new activePool.OpfsSAHPoolDb(record.fileName, 'w');
    } else {
      const file = await readFile(root, record.fileName);
      bytes = file.size;
      if (typeof sqlite3.oo1.OpfsDb === 'function') {
        db = new sqlite3.oo1.OpfsDb('/' + record.fileName, 'w');
      } else {
        activePool = await getPool(legacyPools[dictionaryId] || poolNameFor(dictionaryId));
        const logical = logicalNameFor(dictionaryId, record.sqliteSha256);
        if (!activePool.getFileNames().includes(logical)) await importFile(activePool, logical, file);
        db = new activePool.OpfsSAHPoolDb(logical, 'w');
      }
    }
    const validation = validateDictionaryDatabase(db, dictionary);
    activeDb = db;
    activeId = dictionaryId;
    activeFile = record.fileName;
    activeValidation = validation;
    activeBytes = bytes;
    return { db, dictionary, fileName: activeFile, validation, bytes };
  } catch (error) {
    if (db?.isOpen()) db.close();
    await closeActive();
    throw error;
  }
}

async function listInstalled() {
  const root = await rootDirectory();
  const installed = [];
  for (const record of await readInstallRecords()) {
    if (record.storage === 'sahpool') {
      try { await root.getDirectoryHandle('.' + poolNameFor(record.id)); }
      catch (error) { if (error.name === 'NotFoundError') continue; throw error; }
      if (record.stageName) {
        try { await removeFile(root, record.stageName); } catch (error) { console.warn(error); }
      }
      installed.push(record);
    } else {
      try {
        const file = await readFile(root, record.fileName);
        installed.push({ ...record, bytes: file.size });
      } catch (error) { if (error.name !== 'NotFoundError') throw error; }
    }
  }
  return installed;
}

async function listPartial() {
  const root = await rootDirectory();
  const names = new Set();
  for await (const name of root.keys()) names.add(name);
  return DICTIONARIES.filter((d) => names.has(stageNameFor(d)) || names.has(fileNameFor(d.id))).map((d) => d.id);
}

function stageNameFor(dictionary) {
  return fileNameFor(dictionary.id) + '.' + dictionary.sqliteSha256 + '.part';
}

async function searchOne(dictionaryId, term, limit, offset = 0) {
  const { db, dictionary } = await openDictionary(dictionaryId);
  return searchDictionary(db, dictionary, term, limit, offset);
}

async function searchAll(term, limit = 50) {
  const installed = await listInstalled();
  const collected = [];
  let more = false;
  for (const item of installed) {
    try {
      const result = await searchOne(item.id, term, limit);
      collected.push(...result.rows);
      more ||= result.more;
    } finally {
      await closeActive();
    }
  }
  collected.sort((a, b) => String(a.title).localeCompare(String(b.title), 'fr') || a.dictionaryName.localeCompare(b.dictionaryName, 'fr') || a.id.localeCompare(b.id));
  return { rows: collected.slice(0, limit), more: more || collected.length > limit, installed: installed.map((x) => x.id), totalScanned: collected.length };
}

async function incomingAll(dictionaryId, entryId) {
  const target = dictionaryFor(dictionaryId);
  const installed = await listInstalled();
  const relations = [];
  for (const source of installed) {
    try {
      const { db, dictionary } = await openDictionary(source.id);
      relations.push(...findIncomingFromDictionary(db, dictionary, target, entryId));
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
  const dictionary = dictionaryFor(dictionaryId);
  await closeActive();
  const root = await rootDirectory();
  const names = [fileNameFor(dictionaryId)];
  if (dictionaryId === 'resolutions') names.push('climat-v5-ios-preview-dict-resolutions.sqlite');
  const targets = new Set(names.flatMap((name) => ['', '-journal', '-wal', '-shm'].map((suffix) => name + suffix)));
  for await (const name of root.keys()) {
    if (name.startsWith(fileNameFor(dictionaryId) + '.') && name.endsWith('.part')) targets.add(name);
  }
  const dirs = [poolNameFor(dictionary.id), legacyPools[dictionary.id]].filter(Boolean);
  async function measure(dir, scoped = false) {
    let bytes = 0;
    for await (const [name, handle] of dir.entries()) {
      if (!scoped && !targets.has(name) && !dirs.includes(name.slice(1))) continue;
      bytes += handle.kind === 'file' ? (await handle.getFile()).size : await measure(handle, true);
    }
    return bytes;
  }
  const beforeBytes = await measure(root);
  for (const name of dirs) {
    if (pools.has(name)) {
      const pool = await getPool(name);
      await pool.removeVfs();
      pools.delete(name);
    }
    await removeFile(root, '.' + name, { recursive: true });
  }
  for (const name of targets) await removeFile(root, name);
  await deleteInstallRecord(dictionaryId);
  return { deleted: true, removedBytes: beforeBytes - await measure(root) };
}
async function execute(type, payload = {}) {
  if (type === 'deleteDictionary') return deleteDictionary(payload.dictionaryId);
  if (type === 'commitInstallation') {
    const dictionary = dictionaryFor(payload.dictionaryId);
    return commitInstallation(dictionary.id, stageNameFor(dictionary));
  }
  if (type === 'listPartial') return listPartial();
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
  if (type === 'open') {
    const opened = await openDictionary(payload.dictionaryId);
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
  if (type === 'editEntry') {
    const opened = await openDictionary(payload.dictionaryId);
    const record = (await readInstallRecords()).find((r) => r.id === payload.dictionaryId);
    // Set the protection marker before any durable change to the database.
    if (!record.modified) await saveInstallRecord({ ...record, modified: true });
    return editDictionaryEntry(opened.db, opened.dictionary, payload);
  }
  throw new Error('Commande multibase inconnue : ' + type);
}

let requestQueue = Promise.resolve();
self.addEventListener('message', (event) => {
  const message = event.data || {};
  const task = requestQueue.then(async () => {
    try {
      const run = async () => {
        try { return await execute(message.type, message.payload || {}); }
        finally { await closeActive(); }
      };
      const result = await (navigator.locks ? navigator.locks.request('climat-v5-sqlite', run) : run());
      self.postMessage({ id: message.id, result });
    }
    catch (error) { self.postMessage({ id: message.id, error: String(error?.message || error), errorName: error?.name || 'Error' }); }
  });
  requestQueue = task.then(() => undefined, () => undefined);
});
