import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import sqliteWasmUrl from '@sqlite.org/sqlite-wasm/sqlite3.wasm?url';
import { inspectWasmResponse } from '../wasm-response.js';
import { DICTIONARIES, installedDistribution } from './catalog.js';
import { readInstallRecord } from './install-records.js';
import {
  editEntryTitle, editFieldValue, findIncomingFromDictionary, getDictionaryEntry,
  getDictionarySources, getOutgoingRelations, searchDictionary, validateDictionaryDatabase
} from './sqlite-adapters.js';

let sqliteReady;
let sqlite3;
let activeDb = null;
let activeId = null;
let activeFile = null;
let resolutionPool;
let lettersPool;
let memoiresPool;
let emotionsPool;
let conflitsPool;
let anatomiePool;
const additionalPools = new Map();
const additionalIds = ['pathologies','prenoms','manifestes'];
const additionalPoolName = id => 'climat-' + id + '-pocket-v1';
async function additionalPool(id) {
  if (!additionalPools.has(id)) {
    const name = additionalPoolName(id);
    additionalPools.set(id, await sqlite3.installOpfsSAHPoolVfs({name,directory:'.'+name,initialCapacity:4}));
  }
  return additionalPools.get(id);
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

async function openDictionary(dictionaryId) {
  const dictionary = dictionaryFor(dictionaryId);
  const fileName = fileNameFor(dictionaryId);
  if (activeId === dictionaryId && activeDb?.isOpen()) return { db: activeDb, dictionary, fileName, validation: activeValidation, bytes: activeBytes };
  await closeActive();
  const root = await rootDirectory();
  const handle = await root.getFileHandle(fileName);
  const file = await handle.getFile();
  if (file.size < 100) throw new Error('Le fichier installé est incomplet ou trop petit.');
  const header = new TextDecoder().decode(await file.slice(0, 16).arrayBuffer());
  if (header !== 'SQLite format 3\u0000') throw new Error('L’en-tête du fichier ne correspond pas à SQLite.');
  await ensureSQLite();
  let db;
  if (typeof sqlite3.oo1.OpfsDb === 'function') {
    db = new sqlite3.oo1.OpfsDb('/' + fileName, 'w');
  } else {
    if (!['resolutions','lettres','memoires-transgenerationnelles','emotions','conflits','anatomie',...additionalIds].includes(dictionaryId)) throw new Error('SAHPOOL non activé pour ce dictionnaire.');
    if (typeof sqlite3.installOpfsSAHPoolVfs !== 'function') throw new Error('SAHPOOL indisponible.');
    const record = dictionary.previousDistributions ? await readInstallRecord(dictionaryId) : null;
    const version = record?.fileName === fileName ? installedDistribution(dictionary, record.sqliteSha256) : dictionary;
    if (!version || file.size !== version.sqliteBytes) throw new Error('SQLite incomplète ou version locale inconnue.');
    const pool = dictionaryId === 'resolutions'
      ? (resolutionPool ??= await sqlite3.installOpfsSAHPoolVfs({name:'climat-resolutions-pilot-v1',directory:'.climat-resolutions-pilot-v1',initialCapacity:4}))
      : dictionaryId === 'lettres' ? (lettersPool ??= await sqlite3.installOpfsSAHPoolVfs({name:'climat-lettres-pocket-v1',directory:'.climat-lettres-pocket-v1',initialCapacity:4}))
      : dictionaryId === 'memoires-transgenerationnelles' ? (memoiresPool ??= await sqlite3.installOpfsSAHPoolVfs({name:'climat-memoires-pocket-v1',directory:'.climat-memoires-pocket-v1',initialCapacity:4}))
      : dictionaryId === 'emotions' ? (emotionsPool ??= await sqlite3.installOpfsSAHPoolVfs({name:'climat-emotions-pocket-v1',directory:'.climat-emotions-pocket-v1',initialCapacity:4}))
      : dictionaryId === 'conflits' ? (conflitsPool ??= await sqlite3.installOpfsSAHPoolVfs({name:'climat-conflits-pocket-v1',directory:'.climat-conflits-pocket-v1',initialCapacity:4}))
      : additionalIds.includes(dictionaryId) ? await additionalPool(dictionaryId)
      : (anatomiePool ??= await sqlite3.installOpfsSAHPoolVfs({name:'climat-anatomie-pocket-v1',directory:'.climat-anatomie-pocket-v1',initialCapacity:4}));
    const logical = '/' + dictionaryId + '-' + version.sqliteSha256 + '.sqlite';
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
  try {
    const validation = validateDictionaryDatabase(db, dictionary);
    activeDb = db; activeId = dictionaryId; activeFile = fileName; activeValidation = validation; activeBytes = file.size;
    return { db, dictionary, fileName, validation, bytes: file.size };
  } catch (error) {
    try { db.close(); } catch { /* close failed database */ }
    throw error;
  }
}

async function listInstalled() {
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
    installed.set(dictionaryId, { id: dictionaryId, bytes: file.size, lastModified: file.lastModified, fileName: name });
  }
  return [...installed.values()];
}

async function searchOne(dictionaryId, term, limit, offset = 0) {
  const { db, dictionary } = await openDictionary(dictionaryId);
  return searchDictionary(db, dictionary, term, limit, offset);
}

async function searchAll(term, limit = 50) {
  const installed = await listInstalled();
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
  const installed = await listInstalled();
  const relations = [];
  for (const source of installed) {
    try {
      const { db, dictionary } = await openDictionary(source.id);
      relations.push(...findIncomingFromDictionary(db, dictionary, target, entryId));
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
  const poolName = dictionaryId === 'resolutions' ? '.climat-resolutions-pilot-v1' : dictionaryId === 'lettres' ? '.climat-lettres-pocket-v1' : dictionaryId === 'memoires-transgenerationnelles' ? '.climat-memoires-pocket-v1' : dictionaryId === 'emotions' ? '.climat-emotions-pocket-v1' : dictionaryId === 'conflits' ? '.climat-conflits-pocket-v1' : dictionaryId === 'anatomie' ? '.climat-anatomie-pocket-v1' : additionalIds.includes(dictionaryId) ? '.' + additionalPoolName(dictionaryId) : null;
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
  if (dictionaryId === 'resolutions') {
    // Dedicated pool contains only Resolutions. Release its access handles before removal.
    if (resolutionPool) {
      await resolutionPool.removeVfs();
      resolutionPool = undefined;
    }
    await remove('.climat-resolutions-pilot-v1', true);
  }
  if (dictionaryId === 'memoires-transgenerationnelles') {
    if (memoiresPool) { await memoiresPool.removeVfs(); memoiresPool = undefined; }
    await remove('.climat-memoires-pocket-v1', true);
  }
  if (dictionaryId === 'lettres') {
    if (lettersPool) { await lettersPool.removeVfs(); lettersPool = undefined; }
    await remove('.climat-lettres-pocket-v1', true);
  }
  if (dictionaryId === 'emotions') {
    if (emotionsPool) { await emotionsPool.removeVfs(); emotionsPool = undefined; }
    await remove('.climat-emotions-pocket-v1', true);
  }
  if (dictionaryId === 'conflits') {
    if (conflitsPool) { await conflitsPool.removeVfs(); conflitsPool = undefined; }
    await remove('.climat-conflits-pocket-v1', true);
  }
  if (dictionaryId === 'anatomie') {
    if (anatomiePool) { await anatomiePool.removeVfs(); anatomiePool = undefined; }
    await remove('.climat-anatomie-pocket-v1', true);
  }
  if (additionalIds.includes(dictionaryId)) {
    const pool = additionalPools.get(dictionaryId);
    if (pool) { await pool.removeVfs(); additionalPools.delete(dictionaryId); }
    await remove('.' + additionalPoolName(dictionaryId), true);
  }
  for (const name of targets) await remove(name);
  const afterBytes = await measure(root);
  for await (const [name] of root.entries()) {
    if (targets.has(name) || name === poolName) throw new Error('Fichier résiduel : ' + name);
  }
  return {deleted: true, beforeBytes, afterBytes, removedBytes: beforeBytes - afterBytes};
}
async function execute(type, payload = {}) {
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
    try { self.postMessage({ id: message.id, result: await execute(message.type, message.payload || {}) }); }
    catch (error) { self.postMessage({ id: message.id, error: String(error?.message || error), errorName: error?.name || 'Error' }); }
  });
  requestQueue = task.then(() => undefined, () => undefined);
});
