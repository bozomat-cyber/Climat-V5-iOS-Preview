import assert from 'node:assert/strict';
import test from 'node:test';
import initSQLite from '@sqlite.org/sqlite-wasm';
import { getDictionaryEntry, listTrashedEntries, searchDictionary, setEntryTrashState } from '../src/multibase/sqlite-adapters.js';

test('La corbeille conserve les rubriques et les relations et distingue les homonymes', async () => {
  const sqlite = await initSQLite();
  const file = '/tmp/' + crypto.randomUUID() + '.sqlite';
  const dictionary = { id: 'prenoms', label: 'Prénoms' };
  let db = new sqlite.oo1.DB(file, 'c');
  try {
    db.exec(`
      CREATE TABLE entries(id INTEGER PRIMARY KEY,dictionary_code TEXT,title TEXT,normalized_title TEXT);
      CREATE TABLE field_definitions(dictionary_code TEXT,field_key TEXT,label TEXT,section TEXT,ordinal INTEGER,field_kind TEXT);
      CREATE TABLE field_values(entry_id INTEGER,field_key TEXT,content TEXT);
      CREATE TABLE entry_links(entry_id INTEGER,related_entry_id INTEGER);
      INSERT INTO entries VALUES (4956,'prenoms','Georges','georges'),(19937,'prenoms','Georges','georges');
      INSERT INTO field_definitions VALUES ('prenoms','origine','Origine','Principale',1,'texte');
      INSERT INTO field_values VALUES (4956,'origine','Contenu personnel');
      INSERT INTO entry_links VALUES (19937,4956);
    `);
    setEntryTrashState(db, dictionary, 4956, true);
    db.close();
    db = new sqlite.oo1.DB(file, 'w');
    assert.equal(getDictionaryEntry(db, dictionary, 4956), null);
    assert.deepEqual(searchDictionary(db, dictionary, 'Georges').rows.map((entry) => entry.id), ['19937']);
    assert.deepEqual(listTrashedEntries(db, dictionary).map((entry) => entry.id), ['4956']);
    assert.equal(db.selectValue('SELECT related_entry_id FROM entry_links'), 4956);
    setEntryTrashState(db, dictionary, 4956, false);
    assert.deepEqual(listTrashedEntries(db, dictionary), []);
    assert.deepEqual(searchDictionary(db, dictionary, 'Georges').rows.map((entry) => entry.id), ['4956', '19937']);
    assert.equal(getDictionaryEntry(db, dictionary, 4956).fields[0].content, 'Contenu personnel');
    assert.deepEqual(db.selectValues("SELECT new_value_json FROM climat_user_edit_log WHERE field_key='__trash__' ORDER BY id"), ['true', 'false']);
  } finally { db.close(); }
});
