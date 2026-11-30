import assert from 'node:assert/strict';
import test from 'node:test';
import initSQLite from '@sqlite.org/sqlite-wasm';
import { previewDictionaryDiff } from '../src/multibase/dictionary-diff.js';

test('La comparaison SQLite distingue les nouveautés, les enrichissements et les modifications locales', async () => {
  const sqlite = await initSQLite();
  const local = new sqlite.oo1.DB(':memory:');
  const imported = new sqlite.oo1.DB(':memory:');
  try {
    for (const db of [local, imported]) db.exec(`
      CREATE TABLE dictionaries(code,name,position);
      CREATE TABLE entries(id INTEGER PRIMARY KEY,dictionary_code,title,normalized_title);
      CREATE TABLE field_definitions(dictionary_code,field_key,label,section,ordinal,field_kind);
      CREATE TABLE field_values(entry_id,field_key,content);
      CREATE TABLE field_sources(entry_id,field_key,source_id,excerpt,consulted_at);
      CREATE TABLE sources(id,name,source_kind,url,bibliographic_reference);
      CREATE TABLE entry_links(entry_id,related_entry_id,relation_type,note);
      INSERT INTO dictionaries VALUES ('resolutions','Résolutions',1);
      INSERT INTO entries VALUES (1,'resolutions','Clé','clé'),(2,'resolutions','Clé','clé');
    `);
    local.exec("INSERT INTO entries VALUES (4,'resolutions','Local','local'); INSERT INTO field_values VALUES (1,'contexte','Version locale');");
    imported.exec("INSERT INTO entries VALUES (3,'resolutions','Import','import'); INSERT INTO field_values VALUES (1,'contexte','Version importée'),(1,'detail','Nouveau'); INSERT INTO entry_links VALUES (1,3,'exemple','relation');");
    const result = previewDictionaryDiff(local, imported, {id: 'resolutions'});
    assert.deepEqual(result.counts, { enriched: 1, different: 1, identical: 1, newEntry: 1, localOnly: 1 });
    assert.deepEqual(result.details.different, [{id: '1', title: 'Clé', components: ['contexte','Relations']}]);
    assert.equal(local.selectValue('SELECT content FROM field_values WHERE entry_id=1'), 'Version locale');
  } finally { local.close(); imported.close(); }
});
