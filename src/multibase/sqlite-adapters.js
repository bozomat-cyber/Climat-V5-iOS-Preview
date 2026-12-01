const COMMON = new Set(['resolutions', 'lettres', 'memoires-transgenerationnelles', 'emotions', 'conflits', 'prenoms', 'manifestes']);
const DICTIONARY_CODE = Object.freeze({ 'memoires-transgenerationnelles': 'memoires', manifestes: 'manifestes' });

const REQUIRED = Object.freeze({
  common: {
    dictionaries: ['code', 'name', 'position'],
    entries: ['id', 'dictionary_code', 'title', 'normalized_title'],
    field_definitions: ['dictionary_code', 'field_key', 'label', 'section', 'ordinal', 'field_kind'],
    field_values: ['entry_id', 'field_key', 'content'],
    field_sources: ['entry_id', 'field_key', 'source_id', 'excerpt', 'consulted_at'],
    sources: ['id', 'name', 'source_kind', 'url', 'bibliographic_reference'],
    entry_links: ['entry_id', 'related_entry_id', 'relation_type', 'note'],
    field_values_payload: []
  },
  anatomie: {
    entries: ['id', 'dictionary_code', 'title', 'normalized_title', 'payload_json'],
    field_definitions: ['dictionary_code', 'field_key', 'label', 'section', 'ordinal', 'field_kind', 'payload_json'],
    field_values: ['entry_id', 'field_key', 'content', 'payload_json'],
    relations: ['direction', 'owner_entry_id', 'entry_id', 'related_entry_id', 'relation_type', 'note', 'payload_json'],
    source_associations: ['entry_id', 'field_key', 'ordinal', 'source_id', 'excerpt', 'consulted_at', 'payload_json'],
    source_catalog: ['source_id', 'source_name', 'source_kind', 'source_url', 'bibliographic_reference', 'payload_json']
  },
  pathologies: {
    entries: ['id', 'dictionary_code', 'title', 'status', 'source_entry_json'],
    field_definitions: ['field_id', 'label'],
    field_values: ['entry_id', 'field_id', 'content_json', 'notes', 'research_status', 'source_refs_json'],
    field_sources: ['entry_id', 'field_id', 'ordinal', 'source_ref_json', 'source_id'],
    source_catalog: ['source_id', 'source_json'],
    relations: ['source_dictionary', 'source_entry_id', 'target_dictionary', 'target_entry_id', 'relation_type', 'direction', 'relation_json', 'provenance']
  }
});

const normalizeCode = (value) => value === 'memoires' ? 'memoires-transgenerationnelles' : value;
const id = (value) => String(value);
const quote = (name) => '"' + String(name).replaceAll('"', '""') + '"';

function tableColumns(db, table) {
  return new Set(db.selectArrays('PRAGMA table_info(' + quote(table) + ')').map((row) => Array.isArray(row) ? row[1] : row.name));
}

function inspectTables(db) {
  return new Set(db.selectValues("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"));
}

export function validateDictionaryDatabase(db, dictionary, { allowDifferentCount = false } = {}) {
  const tables = inspectTables(db);
  const kind = dictionary.id === 'anatomie' ? 'anatomie' : dictionary.id === 'pathologies' ? 'pathologies' : COMMON.has(dictionary.id) ? 'common' : '';
  if (!kind) throw new Error('Identifiant dictionnaire inconnu : ' + dictionary.id);
  const contract = REQUIRED[kind];
  const expectedColumns = { ...contract };
  delete expectedColumns.field_values_payload;
  for (const [table, required] of Object.entries(expectedColumns)) {
    if (!tables.has(table)) throw new Error('Table attendue absente : ' + table);
    const missing = required.filter((column) => !tableColumns(db, table).has(column));
    if (missing.length) throw new Error('Colonnes attendues absentes dans ' + table + ' : ' + missing.join(', '));
  }
  const userVersion = Number(db.selectValue('PRAGMA user_version') || 0);
  if (userVersion !== 0) throw new Error('Version SQLite inattendue pour le dictionnaire gelé.');
  const code = DICTIONARY_CODE[dictionary.id] || dictionary.id;
  const dictionaryRow = kind !== 'common'
    ? db.selectObject('SELECT dictionary_code AS code FROM entries WHERE dictionary_code=? LIMIT 1', [code])
    : db.selectObject('SELECT code FROM dictionaries WHERE code=? LIMIT 1', [code]);
  if (!dictionaryRow) throw new Error('La SQLite ne correspond pas au dictionnaire ' + dictionary.id + '.');
  const entryCount = Number(db.selectValue('SELECT COUNT(*) FROM entries WHERE dictionary_code=?', [code]) || 0);
  const personalCount = tables.has('climat_personal_entries') ? Number(db.selectValue(
    'SELECT COUNT(*) FROM climat_personal_entries p JOIN entries e ON e.id=p.entry_id WHERE e.dictionary_code=?', [code]
  ) || 0) : 0;
  if (!allowDifferentCount && entryCount !== dictionary.entries + personalCount) throw new Error('Effectif d’entrées inattendu : ' + entryCount + ' / ' + (dictionary.entries + personalCount));
  return { dictionaryId: dictionary.id, code, kind, entryCount, tables: [...tables] };
}

function decodeJson(value) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

const hasTrash = (db) => Boolean(db.selectValue(
  "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='climat_entry_trash'"
));
const visibleEntry = "NOT EXISTS (SELECT 1 FROM climat_entry_trash t WHERE t.entry_id=CAST(e.id AS TEXT) AND t.state='trashed')";

export function isEntryTrashed(db, entryId) {
  return hasTrash(db) && Boolean(db.selectValue(
    "SELECT 1 FROM climat_entry_trash WHERE entry_id=? AND state='trashed'", [id(entryId)]
  ));
}

export function listTrashedEntries(db, dictionary) {
  if (!hasTrash(db)) return [];
  const code = DICTIONARY_CODE[dictionary.id] || dictionary.id;
  return db.selectObjects(
    "SELECT t.entry_id AS id,e.title,t.changed_at FROM climat_entry_trash t JOIN entries e ON CAST(e.id AS TEXT)=t.entry_id WHERE t.state='trashed' AND e.dictionary_code=? ORDER BY t.changed_at DESC", [code]
  );
}

export function setEntryTrashState(db, dictionary, entryId, trashed, { inTransaction = false } = {}) {
  const code = DICTIONARY_CODE[dictionary.id] || dictionary.id;
  writeEdit(db, inTransaction, () => {
    if (!db.selectValue('SELECT 1 FROM entries WHERE id=? AND dictionary_code=?', [entryId, code])) {
      throw new Error('Fiche introuvable.');
    }
    const previouslyTrashed = isEntryTrashed(db, entryId);
    if (previouslyTrashed === trashed) return;
    db.exec(`CREATE TABLE IF NOT EXISTS climat_entry_trash (
      entry_id TEXT PRIMARY KEY NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('trashed','restored')),
      changed_at TEXT NOT NULL
    )`);
    runPrepared(db, 'INSERT INTO climat_entry_trash(entry_id,state,changed_at) VALUES(?,?,?) ON CONFLICT(entry_id) DO UPDATE SET state=excluded.state,changed_at=excluded.changed_at',
      [id(entryId), trashed ? 'trashed' : 'restored', new Date().toISOString()]);
    recordUserEdit(db, dictionary, entryId, '__trash__', previouslyTrashed, trashed);
  });
  return { trashed };
}

export function searchDictionary(db, dictionary, term = '', limit = 50, offset = 0) {
  const code = DICTIONARY_CODE[dictionary.id] || dictionary.id;
  const q = String(term || '').trim();
  const size = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 50)));
  const start = Math.max(0, Math.trunc(Number(offset) || 0));
  const columns = tableColumns(db, 'field_values');
  const valueColumn = columns.has('content') ? 'content' : 'content_json';
  const normalized = tableColumns(db, 'entries').has('normalized_title') ? 'e.normalized_title' : 'e.title';
  const clauses = ['e.dictionary_code=?'];
  if (hasTrash(db)) clauses.push(visibleEntry);
  const bind = [code];
  if (q) {
    const pattern = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
    clauses.push('(e.title LIKE ? ESCAPE \'\\\' OR ' + normalized + ' LIKE ? ESCAPE \'\\\' OR EXISTS (SELECT 1 FROM field_values v WHERE v.entry_id=e.id AND CAST(v.' + quote(valueColumn) + ' AS TEXT) LIKE ? ESCAPE \'\\\'))');
    bind.push(pattern, '%' + q.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLocaleLowerCase('fr-FR').replace(/[\\%_]/g, '\\$&') + '%', pattern);
  }
  const rows = db.selectObjects(
    'SELECT e.id,e.title,' + normalized + ' AS normalized_title,e.dictionary_code FROM entries e WHERE ' + clauses.join(' AND ') +
    ' ORDER BY ' + normalized + ' COLLATE NOCASE,e.title COLLATE NOCASE,e.id LIMIT ? OFFSET ?',
    [...bind, size + 1, start]
  );
  return { rows: rows.slice(0, size).map((row) => ({ ...row, id: id(row.id), dictionaryCode: dictionary.id, dictionaryName: dictionary.label })), more: rows.length > size, offset: start, limit: size };
}

export function getDictionaryEntry(db, dictionary, entryId) {
  if (isEntryTrashed(db, entryId)) return null;
  const code = DICTIONARY_CODE[dictionary.id] || dictionary.id;
  const entry = db.selectObject('SELECT * FROM entries WHERE id=? AND dictionary_code=? LIMIT 1', [entryId, code]);
  if (!entry) return null;
  return { entry: { ...entry, id: id(entry.id), dictionary_code: dictionary.id }, fields: getEntryFields(db, dictionary, entryId) };
}

export function getEntryFields(db, dictionary, entryId = null) {
  const code = DICTIONARY_CODE[dictionary.id] || dictionary.id;
  const kind = dictionary.id === 'anatomie' ? 'anatomie' : dictionary.id === 'pathologies' ? 'pathologies' : 'common';
  let fields;
  if (kind === 'pathologies') {
    fields = db.selectObjects(
      'SELECT d.field_id AS field_key,d.label AS label,v.content_json AS content,v.notes,v.research_status,v.source_refs_json,CASE WHEN v.entry_id IS NULL THEN 0 ELSE 1 END AS has_row FROM field_definitions d LEFT JOIN field_values v ON v.field_id=d.field_id AND v.entry_id=? ORDER BY d.field_id',
      [entryId]
    ).map((field) => ({ ...field, content: decodeJson(field.content), hasRow: Boolean(field.has_row) }));
  } else {
    fields = db.selectObjects(
      'SELECT d.field_key,d.label,d.section,d.ordinal,d.field_kind,v.content,CASE WHEN v.entry_id IS NULL THEN 0 ELSE 1 END AS has_row FROM field_definitions d LEFT JOIN field_values v ON v.field_key=d.field_key AND v.entry_id=? WHERE d.dictionary_code=? ORDER BY d.ordinal',
      [entryId, code]
    ).map((field) => ({ ...field, hasRow: Boolean(field.has_row) }));
  }
  if (dictionary.id === 'emotions') {
    fields = fields.map(field => field.field_key === 'definition' ? { ...field, label: 'Décodage' } : field);
  }
  return fields;
}


function runPrepared(db, sql, values) {
  const statement = db.prepare(sql);
  try {
    statement.bind(values);
    statement.step();
  } finally {
    statement.finalize();
  }
}

function recordUserEdit(db, dictionary, entryId, fieldKey, oldValue, newValue) {
  db.exec(`CREATE TABLE IF NOT EXISTS climat_user_edit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dictionary_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    field_key TEXT NOT NULL,
    old_value_json TEXT,
    new_value_json TEXT,
    changed_at TEXT NOT NULL
  )`);
  runPrepared(db,
    'INSERT INTO climat_user_edit_log(dictionary_id,entry_id,field_key,old_value_json,new_value_json,changed_at) VALUES(?,?,?,?,?,?)',
    [dictionary.id, id(entryId), fieldKey, JSON.stringify(oldValue ?? null), JSON.stringify(newValue ?? null), new Date().toISOString()]
  );
}

const normalizeTitle = (title) => title.normalize('NFD').replace(/\p{Mark}/gu, '').toLocaleLowerCase('fr-FR');

function personalTitleKey(db, code, entryId, title, uuid) {
  const normalized = normalizeTitle(title);
  if (!db.selectValue('SELECT 1 FROM entries WHERE dictionary_code=? AND normalized_title=? AND id<>?', [code, normalized, entryId])) {
    return normalized;
  }
  return normalized + ' ' + uuid;
}

function insertField(db, dictionary, entryId, field, content) {
  if (dictionary.id === 'pathologies') {
    runPrepared(db, "INSERT INTO field_values(entry_id,field_id,content_json,source_refs_json) VALUES(?,?,?,'[]')",
      [entryId, field, JSON.stringify(content)]);
  } else if (dictionary.id === 'anatomie') {
    runPrepared(db, "INSERT INTO field_values(entry_id,field_key,content,payload_json) VALUES(?,?,?,'{}')",
      [entryId, field, content]);
  } else {
    runPrepared(db, 'INSERT INTO field_values(entry_id,field_key,content) VALUES(?,?,?)', [entryId, field, content]);
  }
}

export const isPersonalUuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);

function insertPersonalSources(db, dictionary, entryId, sources) {
  if (!sources.length) return;
  db.exec(`CREATE TABLE IF NOT EXISTS climat_personal_sources (
    uuid TEXT PRIMARY KEY NOT NULL,
    entry_id INTEGER NOT NULL REFERENCES entries(id),
    field_key TEXT,
    name TEXT NOT NULL,
    url TEXT,
    bibliographic_reference TEXT,
    excerpt TEXT
  );
  CREATE INDEX IF NOT EXISTS climat_personal_sources_entry ON climat_personal_sources(entry_id)`);
  for (const source of sources) {
    const uuid = source.uuid ?? crypto.randomUUID();
    runPrepared(db, 'INSERT INTO climat_personal_sources VALUES(?,?,?,?,?,?,?)',
      [uuid, entryId, source.fieldKey || null, source.name, source.url || null, source.reference || null, source.excerpt || null]);
    recordUserEdit(db, dictionary, entryId, '__source__', null, { uuid, ...source });
  }
}

function insertPersonalRelations(db, dictionary, entryId, relations) {
  if (!relations.length) return;
  db.exec(`CREATE TABLE IF NOT EXISTS climat_personal_relations (
    entry_id INTEGER NOT NULL REFERENCES entries(id),
    target_dictionary TEXT NOT NULL,
    target_id TEXT NOT NULL,
    relation_type TEXT NOT NULL,
    note TEXT,
    PRIMARY KEY(entry_id,target_dictionary,target_id,relation_type)
  );
  CREATE INDEX IF NOT EXISTS climat_personal_relations_target ON climat_personal_relations(target_dictionary,target_id)`);
  for (const relation of relations) {
    runPrepared(db, 'INSERT INTO climat_personal_relations VALUES(?,?,?,?,?)',
      [entryId, relation.targetDictionary, relation.targetId, relation.type, relation.note || null]);
    recordUserEdit(db, dictionary, entryId, '__relation__', null, relation);
  }
}

export function createPersonalEntry(db, dictionary, title, values = {}, sources = [], relations = [], { identity, inTransaction = false } = {}) {
  const next = String(title ?? '').trim();
  if (!next) throw new Error('L’intitulé ne peut pas être vide.');
  const definitions = getEntryFields(db, dictionary);
  const knownFields = new Set(definitions.map((field) => String(field.field_key)));
  const fields = Object.entries(values);
  if (fields.some(([key, value]) => !knownFields.has(key) || typeof value !== 'string')) {
    throw new Error('Une rubrique est incompatible avec ce dictionnaire.');
  }
  for (const source of sources) {
    if (!source.name || (source.fieldKey && !knownFields.has(source.fieldKey))) throw new Error('Source ou rubrique de source incomplète.');
    if (source.url && !/^https?:\/\//i.test(source.url)) throw new Error('L’URL de la source doit commencer par https:// ou http://.');
  }
  const code = DICTIONARY_CODE[dictionary.id] || dictionary.id;
  const uuid = identity?.uuid ?? crypto.randomUUID();
  let entryId = identity?.id;
  if (identity && (!Number.isSafeInteger(entryId) || entryId < 2 ** 52 || !isPersonalUuid(uuid))) {
    throw new Error('Identité de fiche personnelle invalide.');
  }
  writeEdit(db, inTransaction, () => {
    if (identity && db.selectValue('SELECT 1 FROM entries WHERE id=?', [entryId])) {
      throw new Error('Identifiant de fiche déjà présent.');
    }
    while (!entryId || (!identity && db.selectValue('SELECT 1 FROM entries WHERE id=?', [entryId]))) {
      const entropy = crypto.getRandomValues(new Uint32Array(2));
      // Reserve the upper half of the 53-bit safe integer range on both platforms.
      entryId = 2 ** 52 + (entropy[0] & 0xFFFFF) * 2 ** 32 + entropy[1];
    }
    db.exec(`CREATE TABLE IF NOT EXISTS climat_personal_entries (
      entry_id INTEGER PRIMARY KEY REFERENCES entries(id),
      uuid TEXT UNIQUE NOT NULL
    )`);
    if (dictionary.id === 'pathologies') {
      runPrepared(db, "INSERT INTO entries(id,dictionary_code,title,status) VALUES(?,?,?,'personnel')",
        [entryId, code, next]);
    } else {
      const key = personalTitleKey(db, code, entryId, next, uuid);
      if (dictionary.id === 'anatomie') {
        runPrepared(db, "INSERT INTO entries(id,dictionary_code,title,normalized_title,payload_json) VALUES(?,?,?,?,'{}')",
          [entryId, code, next, key]);
      } else {
        runPrepared(db, 'INSERT INTO entries(id,dictionary_code,title,normalized_title) VALUES(?,?,?,?)',
          [entryId, code, next, key]);
      }
    }
    runPrepared(db, 'INSERT INTO climat_personal_entries(entry_id,uuid) VALUES(?,?)', [entryId, uuid]);
    recordUserEdit(db, dictionary, entryId, '__create__', null, { uuid, title: next });
    for (const [field, content] of fields) {
      insertField(db, dictionary, entryId, field, content);
      recordUserEdit(db, dictionary, entryId, field, undefined, content);
    }
    insertPersonalSources(db, dictionary, entryId, sources);
    insertPersonalRelations(db, dictionary, entryId, relations);
  });
  return { id: id(entryId), uuid, title: next };
}

function writeEdit(db, inTransaction, edit) {
  if (inTransaction) edit();
  else db.transaction(edit);
}

export function editEntryTitle(db, dictionary, entryId, title, { inTransaction = false } = {}) {
  const next = String(title ?? '').trim();
  if (!next) throw new Error('L’intitulé ne peut pas être vide.');
  const code = DICTIONARY_CODE[dictionary.id] || dictionary.id;
  const current = db.selectObject('SELECT title FROM entries WHERE id=? AND dictionary_code=?', [entryId, code]);
  if (!current) throw new Error('Fiche introuvable dans le dictionnaire concerné.');
  writeEdit(db, inTransaction, () => {
    if (tableColumns(db, 'entries').has('normalized_title')) {
      const personal = inspectTables(db).has('climat_personal_entries') &&
        db.selectValue('SELECT uuid FROM climat_personal_entries WHERE entry_id=?', [entryId]);
      const key = personal ? personalTitleKey(db, code, entryId, next, personal) : normalizeTitle(next);
      runPrepared(db, 'UPDATE entries SET title=?,normalized_title=? WHERE id=? AND dictionary_code=?',
        [next, key, entryId, code]);
    } else {
      runPrepared(db, 'UPDATE entries SET title=? WHERE id=? AND dictionary_code=?', [next, entryId, code]);
    }
    recordUserEdit(db, dictionary, entryId, '__title__', current.title, next);
  });
  return { saved: true, entryId: id(entryId), title: next };
}

export function editFieldValue(db, dictionary, entryId, fieldKey, value, { inTransaction = false } = {}) {
  const field = String(fieldKey);
  const code = DICTIONARY_CODE[dictionary.id] || dictionary.id;
  const raw = String(value ?? '');
  let current;
  if (dictionary.id === 'pathologies') {
    const definition = db.selectObject('SELECT field_id FROM field_definitions WHERE field_id=?', [field]);
    if (!definition) throw new Error('Rubrique introuvable.');
    current = db.selectObject('SELECT content_json FROM field_values WHERE entry_id=? AND field_id=?', [entryId, field]);
    const exists = current != null;
    const oldValue = exists ? decodeJson(current.content_json) : undefined;
    const encoded = JSON.stringify(raw);
    writeEdit(db, inTransaction, () => {
      if (exists) runPrepared(db, 'UPDATE field_values SET content_json=? WHERE entry_id=? AND field_id=?', [encoded, entryId, field]);
      else insertField(db, dictionary, entryId, field, raw);
      recordUserEdit(db, dictionary, entryId, field, oldValue, raw);
    });
    return { saved: true, entryId: id(entryId), fieldKey: field, value: raw };
  }
  const existsField = dictionary.id === 'anatomie'
    ? db.selectObject('SELECT field_key FROM field_definitions WHERE dictionary_code=? AND field_key=?', [code, field])
    : db.selectObject('SELECT field_key FROM field_definitions WHERE dictionary_code=? AND field_key=?', [code, field]);
  if (!existsField) throw new Error('Rubrique introuvable dans le dictionnaire concerné.');
  current = db.selectObject('SELECT content FROM field_values WHERE entry_id=? AND field_key=?', [entryId, field]);
  const exists = current != null;
  const oldValue = exists ? current.content : undefined;
  writeEdit(db, inTransaction, () => {
    if (exists) runPrepared(db, 'UPDATE field_values SET content=? WHERE entry_id=? AND field_key=?', [raw, entryId, field]);
    else insertField(db, dictionary, entryId, field, raw);
    recordUserEdit(db, dictionary, entryId, field, oldValue, raw);
  });
  return { saved: true, entryId: id(entryId), fieldKey: field, value: raw };
}

export function getDictionarySources(db, dictionary, entryId, tables = inspectTables(db)) {
  const rows = getDocumentarySources(db, dictionary, entryId, tables);
  if (tables.has('climat_personal_sources')) {
    rows.push(...db.selectObjects("SELECT uuid AS source_id,field_key,name,'Source personnelle' AS source_kind,url,bibliographic_reference,excerpt FROM climat_personal_sources WHERE entry_id=? ORDER BY name,uuid", [entryId]));
  }
  return rows;
}

function getDocumentarySources(db, dictionary, entryId, tables) {
  if (dictionary.id === 'pathologies') {
    return db.selectObjects('SELECT fs.entry_id,fs.field_id AS field_key,fs.ordinal,fs.source_ref_json,fs.source_id,sc.source_json FROM field_sources fs LEFT JOIN source_catalog sc ON sc.source_id=fs.source_id WHERE fs.entry_id=? ORDER BY fs.field_id,fs.ordinal', [entryId]);
  }
  if (dictionary.id === 'anatomie') {
    return db.selectObjects('SELECT a.entry_id,a.field_key,a.ordinal,a.source_id,a.excerpt,a.consulted_at,json_extract(a.payload_json,\'$.name\') AS source_name,json_extract(a.payload_json,\'$.source_kind\') AS source_kind,json_extract(a.payload_json,\'$.url\') AS source_url,json_extract(a.payload_json,\'$.bibliographic_reference\') AS bibliographic_reference,a.payload_json FROM source_associations a WHERE a.entry_id=? ORDER BY a.field_key,a.ordinal', [entryId]);
  }
  const sources = db.selectObjects('SELECT fs.entry_id,fs.field_key,fs.source_id,fs.excerpt,fs.consulted_at,s.name,s.source_kind,s.url,s.bibliographic_reference FROM field_sources fs LEFT JOIN sources s ON s.id=fs.source_id WHERE fs.entry_id=? ORDER BY fs.field_key,fs.source_id', [entryId]);
  if (dictionary.id === 'prenoms' && tables.has('prenoms_documentary_notes')) {
    sources.push(...db.selectObjects("SELECT field_key,note AS excerpt,'Note documentaire' AS name FROM prenoms_documentary_notes WHERE entry_id=? ORDER BY field_key", [entryId]));
  }
  return sources;
}

// The pocket databases retain the original entry_links alongside the resolved cross-dictionary rows.
const unclassifiedEntryLink = " AND NOT EXISTS (SELECT 1 FROM multibase_external_relations e WHERE e.source_table='entry_links' AND e.source_entry_id=entry_links.entry_id AND e.target_entry_id=entry_links.related_entry_id AND e.relation_type IS entry_links.relation_type AND e.note IS entry_links.note)";

const anatomyTarget = (type) => ({pathologies:'pathologies',emotions:'emotions',emotion:'emotions',memoires:'memoires-transgenerationnelles',memoire:'memoires-transgenerationnelles',conflits:'conflits',conflit:'conflits','conflit_associé':'conflits',prenoms:'prenoms',prenoms_rechercher:'prenoms'})[type] || 'unknown';
function anatomyRelation(row) {
  return {...row,sourceDictionary:row.direction==='out'?'anatomie':'unknown',targetDictionary:row.direction==='out'?anatomyTarget(row.relation_type):'anatomie',sourceId:id(row.entry_id),targetId:id(row.related_entry_id)};
}

function pathologyRelation(row) {
  const evidence = decodeJson(row.relation_json);
  const fieldByType = { emotions: 6, conflits: 8, memoires: 9 };
  return {
    ...row,
    sourceDictionary: normalizeCode(row.source_dictionary),
    targetDictionary: normalizeCode(row.target_dictionary),
    sourceId: id(row.source_entry_id),
    targetId: id(row.target_entry_id),
    sourceTitle: evidence?.source_title,
    targetTitle: evidence?.target_title,
    note: evidence?.note,
    fieldId: fieldByType[row.relation_type]
  };
}

function personalRelation(row, sourceDictionary) {
  return {
    sourceDictionary, sourceId: id(row.entry_id),
    targetDictionary: row.target_dictionary, targetId: row.target_id,
    relation_type: row.relation_type, note: row.note, sourceTable: 'climat_personal_relations'
  };
}

export function getOutgoingRelations(db, dictionary, entryId, options = {}) {
  const tables = options.tables ?? inspectTables(db);
  const rows = getDocumentaryOutgoing(db, dictionary, entryId, tables, options);
  if (tables.has('climat_personal_relations')) {
    rows.push(...db.selectObjects('SELECT * FROM climat_personal_relations WHERE entry_id=? ORDER BY target_dictionary,target_id,relation_type', [entryId])
      .map(row => personalRelation(row, dictionary.id)));
  }
  return rows;
}

function decodeArchivedOutgoing(db, dictionary) {
  if (!['prenoms', 'manifestes'].includes(dictionary.id)) return [];
  return db.selectObjects('SELECT record_json FROM external_relation_archive').flatMap(({ record_json }) => {
    const record = decodeJson(record_json);
    return Array.isArray(record) ? record : record ? [record] : [];
  });
}

export function prepareOutgoingLookup(db, dictionary, tables) {
  const archive = new Map();
  for (const row of decodeArchivedOutgoing(db, dictionary)) {
    const key = id(row.source_entry_id);
    if (!archive.has(key)) archive.set(key, []);
    archive.get(key).push(row);
  }
  return { tables, archive, hasDirection: tables.has('entry_links') && tableColumns(db, 'entry_links').has('direction') };
}

function getDocumentaryOutgoing(db, dictionary, entryId, tables, options) {
  if (dictionary.id === 'pathologies') {
    return db.selectObjects('SELECT * FROM relations WHERE source_dictionary=? AND source_entry_id=? AND target_entry_id IS NOT NULL ORDER BY target_dictionary,target_entry_id,relation_type', [dictionary.id, entryId])
      .map(pathologyRelation);
  }
  if (dictionary.id === 'anatomie') {
    return db.selectObjects('SELECT * FROM relations WHERE direction=\'out\' AND (owner_entry_id=? OR entry_id=?) ORDER BY ordinal', [entryId, entryId])
      .map(anatomyRelation);
  }
  const hasExternal = tables.has('multibase_external_relations');
  const internal = db.selectObjects('SELECT entry_id AS source_entry_id,related_entry_id AS target_entry_id,relation_type,' + ((options.hasDirection ?? tableColumns(db, 'entry_links').has('direction')) ? 'direction' : 'NULL AS direction') + ',note FROM entry_links WHERE entry_id=?' + (hasExternal ? unclassifiedEntryLink : '') + ' ORDER BY relation_type,related_entry_id', [entryId])
    .map((row) => ({ ...row, sourceDictionary: dictionary.id, targetDictionary: dictionary.id, sourceId: id(row.source_entry_id), targetId: id(row.target_entry_id), sourceTable: 'entry_links' }));
  const external = hasExternal
    ? db.selectObjects('SELECT * FROM multibase_external_relations WHERE source_dictionary_code=? AND source_entry_id=? ORDER BY target_dictionary_code,target_entry_id,relation_type', [dictionary.id, entryId])
      .map((row) => ({ ...row, sourceDictionary: normalizeCode(row.source_dictionary_code), targetDictionary: normalizeCode(row.target_dictionary_code), sourceId: id(row.source_entry_id), targetId: id(row.target_entry_id), sourceTable: row.source_table || 'multibase_external_relations' }))
    : [];
  const archived = options.archive ? options.archive.get(id(entryId)) ?? [] :
    decodeArchivedOutgoing(db, dictionary).filter(row => id(row.source_entry_id) === id(entryId));
  return [...internal, ...external, ...archived];
}

export function findIncomingFromDictionary(db, sourceDictionary, targetDictionary, targetId) {
  const rows = findDocumentaryIncoming(db, sourceDictionary, targetDictionary, targetId);
  if (inspectTables(db).has('climat_personal_relations')) {
    rows.push(...db.selectObjects('SELECT * FROM climat_personal_relations WHERE target_dictionary=? AND target_id=? ORDER BY entry_id,relation_type', [targetDictionary.id, id(targetId)])
      .map(row => personalRelation(row, sourceDictionary.id)));
  }
  return rows;
}

function findDocumentaryIncoming(db, sourceDictionary, targetDictionary, targetId) {
  const sourceCode = DICTIONARY_CODE[sourceDictionary.id] || sourceDictionary.id;
  const targetCode = DICTIONARY_CODE[targetDictionary.id] || targetDictionary.id;
  if (sourceDictionary.id === 'pathologies') {
    return db.selectObjects('SELECT * FROM relations WHERE target_dictionary IN (?,?) AND target_entry_id=? AND source_entry_id IS NOT NULL ORDER BY source_entry_id', [targetCode, targetDictionary.id, targetId])
      .map(pathologyRelation);
  }
  if (sourceDictionary.id === 'anatomie') {
    if (targetDictionary.id === 'anatomie') return getIncomingRelations(db, sourceDictionary, targetId);
    return db.selectObjects('SELECT * FROM relations WHERE direction=\'out\' AND related_entry_id=?', [targetId]).map(anatomyRelation).filter(row => row.targetDictionary === targetDictionary.id);
  }
  const rows = [];
  const hasExternal = inspectTables(db).has('multibase_external_relations');
  if (sourceDictionary.id === targetDictionary.id) {
    rows.push(...db.selectObjects('SELECT entry_id AS source_entry_id,related_entry_id AS target_entry_id,relation_type,' + (tableColumns(db, 'entry_links').has('direction') ? 'direction' : 'NULL AS direction') + ',note FROM entry_links WHERE related_entry_id=?' + (hasExternal ? unclassifiedEntryLink : '') + ' ORDER BY entry_id', [targetId])
      .map((row) => ({ ...row, sourceDictionary: sourceDictionary.id, targetDictionary: targetDictionary.id, sourceId: id(row.source_entry_id), targetId: id(row.target_entry_id), sourceTable: 'entry_links' })));
  }
  if (hasExternal) {
    rows.push(...db.selectObjects('SELECT * FROM multibase_external_relations WHERE target_dictionary_code=? AND target_entry_id=? ORDER BY source_entry_id,relation_type', [targetCode, targetId])
      .map((row) => ({ ...row, sourceDictionary: normalizeCode(row.source_dictionary_code), targetDictionary: normalizeCode(row.target_dictionary_code), sourceId: id(row.source_entry_id), targetId: id(row.target_entry_id), sourceTable: row.source_table || 'multibase_external_relations' })));
  }
  if (['prenoms', 'manifestes'].includes(sourceDictionary.id)) {
    for (const row of db.selectObjects('SELECT source_dictionary,target_dictionary,record_json FROM external_relation_archive')) {
      const record = decodeJson(row.record_json);
      for (const relation of (Array.isArray(record) ? record : [record])) {
        if (!relation) continue;
        const sourceId = relation.source_entry_id ?? (sourceDictionary.id === 'prenoms' ? relation.entry_id : null);
        const relatedId = relation.target_entry_id ?? (sourceDictionary.id === 'prenoms' ? relation.related_entry_id : null);
        if (sourceId != null && relatedId != null && normalizeCode(relation.target_dictionary || row.target_dictionary) === targetDictionary.id && id(relatedId) === id(targetId)) {
          rows.push({ ...relation, sourceDictionary: normalizeCode(relation.source_dictionary || row.source_dictionary), targetDictionary: targetDictionary.id, sourceId: id(sourceId), targetId: id(relatedId), sourceTable: 'external_relation_archive' });
        }
      }
    }
  }
  return rows;
}

export function getIncomingRelations(db, dictionary, entryId) {
  if (dictionary.id === 'pathologies') {
    return db.selectObjects('SELECT * FROM relations WHERE target_dictionary=? AND target_entry_id=? ORDER BY source_dictionary,source_entry_id', [dictionary.id, entryId])
      .map((row) => ({ ...row, sourceDictionary: normalizeCode(row.source_dictionary), targetDictionary: dictionary.id, sourceId: id(row.source_entry_id), targetId: id(row.target_entry_id) }));
  }
  if (dictionary.id === 'anatomie') {
    return db.selectObjects('SELECT * FROM relations WHERE direction=\'in\' AND related_entry_id=? ORDER BY owner_entry_id,ordinal', [entryId])
      .map(anatomyRelation);
  }
  return db.selectObjects('SELECT entry_id AS source_entry_id,related_entry_id AS target_entry_id,relation_type,' + (tableColumns(db, 'entry_links').has('direction') ? 'direction' : 'NULL AS direction') + ',note FROM entry_links WHERE related_entry_id=? ORDER BY entry_id', [entryId])
    .map((row) => ({ ...row, sourceDictionary: dictionary.id, targetDictionary: dictionary.id, sourceId: id(row.source_entry_id), targetId: id(row.target_entry_id), sourceTable: 'entry_links' }));
}
