import assert from 'node:assert/strict';
import test from 'node:test';
import initSQLite from '@sqlite.org/sqlite-wasm';
import { applyTextMerge, planTextMerge, readExchangeOrigin, resolveTextMerge, writeExchangeOrigin } from '../src/multibase/text-merge.js';

const sqlite = await initSQLite();
const dictionary = { id: 'resolutions', entries: 2 };
const audit = { incomingSha256: 'a'.repeat(64), backupSha256: 'b'.repeat(64), originSha256: 'c'.repeat(64) };

function openFixture() {
  const db = new sqlite.oo1.DB(':memory:');
  db.exec(`
    CREATE TABLE dictionaries(code,name,position);
    CREATE TABLE entries(id INTEGER PRIMARY KEY,dictionary_code,title,normalized_title);
    CREATE TABLE field_definitions(dictionary_code,field_key,label,section,ordinal,field_kind);
    CREATE TABLE field_values(entry_id INTEGER,field_key TEXT,content TEXT);
    CREATE TABLE field_sources(entry_id,field_key,source_id,excerpt,consulted_at);
    CREATE TABLE sources(id,name,source_kind,url,bibliographic_reference);
    CREATE TABLE entry_links(entry_id,related_entry_id,relation_type,note);
    INSERT INTO dictionaries VALUES ('resolutions','Résolutions',1);
    INSERT INTO entries VALUES (1,'resolutions','Clé','clé'),(2,'resolutions','Clé','clé');
    INSERT INTO field_definitions VALUES
      ('resolutions','first','Première','Texte',1,'text'),('resolutions','second','Deuxième','Texte',2,'text'),
      ('resolutions','third','Troisième','Texte',3,'text'),('resolutions','empty','Rubrique vide','Texte',4,'text');
    INSERT INTO field_values VALUES (1,'first','Base 1'),(1,'second','Base 2'),(1,'third','Base 3'),(1,'empty',NULL);
    INSERT INTO sources VALUES (1,'Bibliographie','livre',NULL,'Vol. 1');
    INSERT INTO field_sources VALUES (1,'second',1,'Extrait',NULL);
    INSERT INTO entry_links VALUES (1,2,'documentaire','Justification');
  `);
  return db;
}

test('la référence commune permet de conserver les éditions locales et d’arbitrer chaque texte', () => {
  const [ours, incoming, base] = [openFixture(), openFixture(), openFixture()];
  try {
    ours.exec("UPDATE field_values SET content='Locale 1' WHERE field_key='first'; UPDATE field_values SET content='Locale 3' WHERE field_key='third'");
    incoming.exec("UPDATE field_values SET content='Import 2' WHERE field_key='second'; UPDATE field_values SET content='Import 3' WHERE field_key='third'; UPDATE field_values SET content='Import vide' WHERE field_key='empty'");
    const plan = planTextMerge(ours, incoming, base, dictionary);
    assert.equal(plan.preserved, 1);
    assert.deepEqual(Object.fromEntries(plan.actions.map(a => [a.field, a.kind])), {second:'automatic', third:'conflict', empty:'conflict'});
    const manual = plan.actions.find(a => a.field === 'third');
    const chosen = resolveTextMerge(plan, [{id:manual.id, choice:'manual', value:'Texte arbitré'}], true);
    assert.equal(chosen.deferred, 1);
    assert.equal(chosen.writes.length, 2);
    assert.equal(ours.selectValue("SELECT content FROM field_values WHERE field_key='second'"), 'Base 2');
    const result = applyTextMerge(ours, dictionary, chosen, audit);
    assert.equal(result.fields, 2);
    assert.equal(ours.selectValue("SELECT content FROM field_values WHERE field_key='first'"), 'Locale 1');
    assert.equal(ours.selectValue("SELECT content FROM field_values WHERE field_key='second'"), 'Import 2');
    assert.equal(ours.selectValue("SELECT content FROM field_values WHERE field_key='third'"), 'Texte arbitré');
    assert.equal(ours.selectValue("SELECT content FROM field_values WHERE field_key='empty'"), null);
    assert.equal(ours.selectValue('SELECT excerpt FROM field_sources'), 'Extrait');
    assert.equal(ours.selectValue('SELECT note FROM entry_links'), 'Justification');
    const repeat = planTextMerge(ours, incoming, base, dictionary);
    assert.equal(repeat.actions.some(a => a.kind === 'automatic'), false);
  } finally { [ours, incoming, base].forEach(db => db.close()); }
});

test('la transaction annule aussi les écritures et le journal précédant une erreur', () => {
  const db = openFixture();
  try {
    assert.throws(() => applyTextMerge(db, dictionary, {writes:[
      {entryId:'1', field:'first', value:'Édition valide'},
      {entryId:'1', field:'unknown', value:'Rubrique inconnue'}
    ], deferred:0, kept:0}, audit), /Rubrique introuvable/);
    assert.equal(db.selectValue("SELECT content FROM field_values WHERE field_key='first'"), 'Base 1');
    assert.equal(db.selectValue("SELECT COUNT(*) FROM sqlite_schema WHERE name='climat_user_edit_log'"), 0);
    assert.throws(() => applyTextMerge(db, dictionary, {writes:[], deferred:0, kept:0}, audit,
      () => { throw new Error('Révision périmée'); }), /Révision périmée/);
  } finally { db.close(); }
});

test('les suppressions et les collisions ne font pas partie des écritures de texte', () => {
  const [ours, incoming, base] = [openFixture(), openFixture(), openFixture()];
  try {
    ours.exec("CREATE TABLE climat_entry_trash(entry_id,state); INSERT INTO climat_entry_trash VALUES ('1','trashed');");
    incoming.exec("UPDATE entries SET title='Import sur fiche supprimée' WHERE id=1; INSERT INTO entries VALUES (3,'resolutions','Autre clé','autre');");
    assert.deepEqual(planTextMerge(ours, incoming, base, dictionary).actions, []);
    writeExchangeOrigin(incoming, dictionary.id, audit.originSha256);
    assert.equal(readExchangeOrigin(incoming, dictionary.id), audit.originSha256);
    assert.equal(readExchangeOrigin(incoming, 'anatomie'), null);
  } finally { [ours, incoming, base].forEach(db => db.close()); }
});

test('sans référence, les textes divergents restent soumis à une décision explicite', () => {
  const ours = openFixture(), incoming = openFixture();
  try {
    incoming.exec("UPDATE field_values SET content='Import 2' WHERE field_key='second'");
    const plan = planTextMerge(ours, incoming, null, dictionary);
    assert.equal(plan.verifiedReference, false);
    assert.equal(plan.actions[0].kind, 'conflict');
    assert.equal(resolveTextMerge(plan, [], true).writes.length, 0);
  } finally { ours.close(); incoming.close(); }
});

test('un changement de source empêche la mise à jour automatique du texte', () => {
  const [ours, incoming, base] = [openFixture(), openFixture(), openFixture()];
  try {
    incoming.exec("UPDATE field_values SET content='Import 2' WHERE field_key='second'; UPDATE sources SET name='Autre référence'");
    const plan = planTextMerge(ours, incoming, base, dictionary);
    assert.equal(plan.actions[0].kind, 'conflict');
    assert.equal(plan.actions[0].associationsDiffer, true);
  } finally { [ours, incoming, base].forEach(db => db.close()); }
});

test('ajout uniquement conserve l’UUID, les rubriques, la source et la relation sans retoucher les fiches locales', async () => {
  const {createPersonalEntry, getDictionaryEntry, getDictionarySources, getOutgoingRelations} = await import('../src/multibase/sqlite-adapters.js');
  const [ours, incoming, base] = [openFixture(), openFixture(), openFixture()];
  try {
    const created = createPersonalEntry(incoming, dictionary, 'Clé', {first:'Fiche personnelle'},
      [{name:'Référence personnelle', fieldKey:'first', excerpt:'Extrait personnel'}],
      [{targetDictionary:'resolutions', targetId:'1', type:'Témoin'}]);
    incoming.exec("UPDATE field_values SET content='Import 2' WHERE field_key='second'");
    const plan = planTextMerge(ours, incoming, base, dictionary);
    assert.deepEqual(plan.additions.map(entry => String(entry.id)), [created.id]);
    const selection = resolveTextMerge(plan, [], true, {additions:[created.uuid], additionsOnly:true});
    const result = applyTextMerge(ours, dictionary, selection, audit);
    assert.equal(result.created, 1);
    assert.equal(result.fields, 0);
    assert.equal(ours.selectValue("SELECT content FROM field_values WHERE field_key='second'"), 'Base 2');
    assert.equal(getDictionaryEntry(ours, dictionary, created.id).fields[0].content, 'Fiche personnelle');
    assert.equal(getDictionarySources(ours, dictionary, created.id)[0].excerpt, 'Extrait personnel');
    assert.equal(getOutgoingRelations(ours, dictionary, created.id)[0].targetId, '1');
    assert.equal(planTextMerge(ours, incoming, base, dictionary).additions.length, 0);
  } finally { [ours, incoming, base].forEach(db => db.close()); }
});

test('une suppression importée exige une sélection et conserve le contenu dans la corbeille', async () => {
  const { getDictionaryEntry, isEntryTrashed, setEntryTrashState } = await import('../src/multibase/sqlite-adapters.js');
  const [ours, incoming, base] = [openFixture(), openFixture(), openFixture()];
  try {
    ours.exec("UPDATE field_values SET content='Édition personnelle' WHERE field_key='first'");
    setEntryTrashState(incoming, dictionary, '1', true);
    const plan = planTextMerge(ours, incoming, base, dictionary);
    assert.deepEqual(plan.trashChanges.map(({entryId, trashed}) => [entryId, trashed]), [['1',true]]);
    assert.equal(resolveTextMerge(plan, [], true).trashChanges.length, 0);
    const result = applyTextMerge(ours, dictionary, resolveTextMerge(plan, [], true, {trashEntries:['1']}), audit);
    assert.equal(result.trashed, 1);
    assert.equal(isEntryTrashed(ours, '1'), true);
    assert.equal(planTextMerge(ours, base, base, dictionary).trashChanges.length, 0);
    setEntryTrashState(incoming, dictionary, '1', false);
    const restored = planTextMerge(ours, incoming, base, dictionary);
    assert.equal(applyTextMerge(ours, dictionary, resolveTextMerge(restored, [], true, {trashEntries:['1']}), audit).restored, 1);
    assert.equal(getDictionaryEntry(ours, dictionary, '1').fields[0].content, 'Édition personnelle');
    assert.equal(ours.selectValue('SELECT note FROM entry_links'), 'Justification');
  } finally { [ours, incoming, base].forEach(db => db.close()); }
});
