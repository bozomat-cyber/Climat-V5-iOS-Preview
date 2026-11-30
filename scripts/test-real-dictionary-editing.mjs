import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { getDictionary } from '../src/multibase/catalog.js';
import {
  createPersonalEntry, editEntryTitle, editFieldValue, findIncomingFromDictionary,
  getDictionaryEntry, getDictionarySources, getEntryFields, getOutgoingRelations, listTrashedEntries,
  searchDictionary, setEntryTrashState, validateDictionaryDatabase
} from '../src/multibase/sqlite-adapters.js';

const [id, file] = process.argv.slice(2);
const dictionary = getDictionary(id);
assert(dictionary && file, 'Provide a catalogue identifier and a disposable copy of a dictionary.');

function open() {
  const native = new DatabaseSync(file);
  return {
    close: () => native.close(),
    selectArrays: (sql, params = []) => native.prepare(sql).all(...params).map(Object.values),
    selectObjects: (sql, params = []) => native.prepare(sql).all(...params),
    selectObject: (sql, params = []) => native.prepare(sql).get(...params) ?? null,
    selectValues: (sql, params = []) => native.prepare(sql).all(...params).map(row => Object.values(row)[0]),
    selectValue: (sql, params = []) => Object.values(native.prepare(sql).get(...params) ?? {})[0],
    exec: (sql) => native.exec(sql),
    prepare: (sql) => {
      const statement = native.prepare(sql);
      let bound;
      return { bind: (params) => { bound = params; }, step: () => statement.run(...bound), finalize() {} };
    },
    transaction: (run) => {
      native.exec('BEGIN');
      try { run(); native.exec('COMMIT'); }
      catch (error) { native.exec('ROLLBACK'); throw error; }
    }
  };
}

let db = open();
try {
  assert.equal(validateDictionaryDatabase(db, dictionary).entryCount, dictionary.entries);
  const target = searchDictionary(db, dictionary).rows[0];
  const fields = getEntryFields(db, dictionary);
  assert(fields.length > 0);
  const values = Object.fromEntries(fields.map((field) => [field.field_key, 'Valeur de test']));
  const source = { name: 'Source de test', fieldKey: String(fields[0].field_key), url: 'https://example.com/', reference: 'Test, p. 10', excerpt: 'Témoin' };
  const existing = createPersonalEntry(db, dictionary, target.title, values, [source], [
    { targetDictionary: id, targetId: target.id, type: 'Témoin', note: 'Lien de test' }
  ]);
  assert.match(existing.uuid, /^[a-f0-9-]{36}$/);
  assert.notEqual(existing.id, target.id);
  assert.equal(validateDictionaryDatabase(db, dictionary).entryCount, dictionary.entries + 1);
  db.close();
  db = open();
  assert.equal(getDictionaryEntry(db, dictionary, existing.id).entry.title, target.title);
  assert(getDictionaryEntry(db, dictionary, existing.id).fields.every((field) => field.content === 'Valeur de test'));
  assert(getDictionarySources(db, dictionary, existing.id).some((row) => row.name === source.name));
  assert(getOutgoingRelations(db, dictionary, existing.id).some((row) => row.targetId === target.id));
  assert(findIncomingFromDictionary(db, dictionary, dictionary, target.id).some((row) => row.sourceId === existing.id));
  editEntryTitle(db, dictionary, existing.id, 'Fiche personnelle test 20261130');
  editFieldValue(db, dictionary, existing.id, fields[0].field_key, 'Rubrique modifiée');
  assert(searchDictionary(db, dictionary, 'Fiche personnelle test 20261130').rows.some((row) => row.id === existing.id));
  setEntryTrashState(db, dictionary, existing.id, true);
  assert.equal(searchDictionary(db, dictionary, 'Fiche personnelle test 20261130').rows.length, 0);
  assert(listTrashedEntries(db, dictionary).some((row) => row.id === existing.id));
  setEntryTrashState(db, dictionary, existing.id, false);
  assert.equal(getDictionaryEntry(db, dictionary, existing.id).fields[0].content, 'Rubrique modifiée');
  assert(getOutgoingRelations(db, dictionary, existing.id).some((row) => row.targetId === target.id));
  assert.equal(db.selectValue('PRAGMA integrity_check'), 'ok');
  console.log(id, dictionary.entries, 'fiches d’origine · création, source, relation, édition, corbeille et restauration validées');
} finally { db.close(); }
