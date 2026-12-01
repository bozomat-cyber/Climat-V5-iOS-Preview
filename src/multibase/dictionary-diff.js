import { compareEntryIdentity } from './comparison.js';
import {
  getDictionarySources, getEntryFields, getOutgoingRelations, prepareOutgoingLookup, validateDictionaryDatabase
} from './sqlite-adapters.js';

const MAX_DETAILS_PER_CATEGORY = 50;
const PAGE_SIZE = 200;

function canonical(value) {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
}

function isEmptyField(row, kind) {
  let value = row?.content;
  if (kind === 'pathologies' && row) {
    value = row.content_json;
    try { value = JSON.parse(value); } catch { /* Retain the original value. */ }
  }
  return value == null || value === '' || (Array.isArray(value) && value.length === 0);
}

export function* dictionaryEntries(db, validation) {
  const personal = validation.tables.includes('climat_personal_entries');
  const trash = validation.tables.includes('climat_entry_trash');
  const fieldKey = validation.kind === 'pathologies' ? 'field_id' : 'field_key';
  let cursor = 0;
  while (true) {
    const rows = db.selectObjects(
      'SELECT e.*,' + (personal ? '(SELECT p.uuid FROM climat_personal_entries p WHERE p.entry_id=e.id)' : 'NULL') + ' AS local_uuid,' +
      (trash ? "(SELECT t.state FROM climat_entry_trash t WHERE t.entry_id=CAST(e.id AS TEXT))" : 'NULL') + ' AS local_state ' +
      'FROM entries e WHERE e.dictionary_code=? AND e.id>? ORDER BY e.id LIMIT ?', [validation.code, cursor, PAGE_SIZE]
    );
    if (!rows.length) return;
    const fields = db.selectObjects(
      'SELECT v.* FROM field_values v JOIN entries e ON e.id=v.entry_id WHERE e.dictionary_code=? AND v.entry_id>? AND v.entry_id<=? ORDER BY v.entry_id,v.' + fieldKey,
      [validation.code, cursor, rows.at(-1).id]
    );
    const perEntry = new Map();
    for (const { entry_id, ...row } of fields) {
      if (!perEntry.has(entry_id)) perEntry.set(entry_id, new Map());
      perEntry.get(entry_id).set(String(row[fieldKey]), row);
    }
    for (const row of rows) {
      if (!Number.isSafeInteger(row.id)) throw new Error('Identifiant de fiche hors limites.');
      const { id, title, local_uuid, local_state, ...metadata } = row;
      yield { id, title, uuid: local_uuid ?? null, state: local_state, deleted: local_state === 'trashed',
        metadata, fields: perEntry.get(id) ?? new Map() };
    }
    cursor = rows.at(-1).id;
  }
}

function relationKeys(rows) {
  return rows.map(({ sourceDictionary, targetDictionary, sourceId, targetId, relation_type, note }) =>
    canonical([sourceDictionary, sourceId, targetDictionary, targetId, relation_type, note])
  ).sort();
}

function sourceKeys(rows) {
  return rows.map(({ source_id, entry_id, ordinal, ...entry }) => canonical(entry)).sort();
}

export function previewDictionaryDiff(local, incoming, dictionary, progress = () => {}) {
  const a = validateDictionaryDatabase(local, dictionary, { allowDifferentCount: true });
  const b = validateDictionaryDatabase(incoming, dictionary, { allowDifferentCount: true });
  const names = new Map([...getEntryFields(local, dictionary), ...getEntryFields(incoming, dictionary)]
    .map(field => [String(field.field_key), field.label]));
  const sourceTables = new Set(a.tables);
  const incomingTables = new Set(b.tables);
  const sourceRelations = prepareOutgoingLookup(local, dictionary, sourceTables);
  const incomingRelations = prepareOutgoingLookup(incoming, dictionary, incomingTables);
  const counts = {};
  const details = {};
  const record = (category, entry, components = []) => {
    counts[category] = (counts[category] ?? 0) + 1;
    details[category] ??= [];
    if (details[category].length < MAX_DETAILS_PER_CATEGORY) {
      details[category].push({ id: String(entry.id), title: entry.title, components: components.map(key => names.get(key) || key) });
    }
  };
  const measure = (before, after) => {
    if (before.title !== after.title) return true;
    return canonical(before.metadata) !== canonical(after.metadata);
  };
  const first = dictionaryEntries(local, a);
  const second = dictionaryEntries(incoming, b);
  let before = first.next().value;
  let after = second.next().value;
  let compared = 0;
  while (before || after) {
    if (!after || (before && before.id < after.id)) {
      record('localOnly', before);
      before = first.next().value;
      compared++;
    } else if (!before || after.id < before.id) {
      record(after.deleted ? 'incomingDeletion' : 'newEntry', after, [...after.fields.keys()]);
      after = second.next().value;
      compared++;
    } else {
      const identity = compareEntryIdentity({local: before, incoming: after, tombstone: before.deleted && !after.deleted});
      if (identity === 'identity-conflict') record('identityConflict', after);
      else if (identity === 'requires-restoration') record('localDeletion', before);
      else if (identity === 'propose-removal' && !before.deleted) record('incomingDeletion', after);
      else if (before.deleted && after.deleted) record('identical', before);
      else {
        const enrichments = [];
        const differences = [];
        if (measure(before, after)) differences.push('Intitulé ou métadonnées');
        for (const key of new Set([...before.fields.keys(), ...after.fields.keys()])) {
          const left = before.fields.get(key);
          const right = after.fields.get(key);
          if (canonical(left) === canonical(right)) continue;
          if (!left && right && !isEmptyField(right, a.kind)) enrichments.push(key);
          else differences.push(key);
        }
        const localSources = sourceKeys(getDictionarySources(local, dictionary, before.id, sourceTables));
        const incomingSources = sourceKeys(getDictionarySources(incoming, dictionary, after.id, incomingTables));
        if (canonical(localSources) !== canonical(incomingSources)) differences.push('Sources');
        const localRelations = relationKeys(getOutgoingRelations(local, dictionary, before.id, sourceRelations));
        const importedRelations = relationKeys(getOutgoingRelations(incoming, dictionary, after.id, incomingRelations));
        if (canonical(localRelations) !== canonical(importedRelations)) differences.push('Relations');
        if (enrichments.length) record('enriched', after, enrichments);
        if (differences.length) record('different', after, differences);
        if (!differences.length && !enrichments.length) record('identical', before);
      }
      before = first.next().value;
      after = second.next().value;
      compared += 2;
    }
    if (compared % 200 < 2) progress(compared, a.entryCount + b.entryCount);
  }
  progress(compared, a.entryCount + b.entryCount);
  return { counts, details, detailLimit: MAX_DETAILS_PER_CATEGORY };
}
