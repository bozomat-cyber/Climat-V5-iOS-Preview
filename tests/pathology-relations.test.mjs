import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { getDictionary, installedDistribution } from '../src/multibase/catalog.js';
import {
  findIncomingFromDictionary, getDictionaryEntry, getOutgoingRelations, validateDictionaryDatabase
} from '../src/multibase/sqlite-adapters.js';

function open(path) {
  const database = new DatabaseSync(path, { readOnly: true });
  return {
    close: () => database.close(),
    selectObjects: (sql, params = []) => database.prepare(sql).all(...params),
    selectObject: (sql, params = []) => database.prepare(sql).get(...params),
    selectValues: (sql, params = []) => database.prepare(sql).all(...params).map(row => Object.values(row)[0]),
    selectValue: (sql, params = []) => Object.values(database.prepare(sql).get(...params) ?? {})[0],
    selectArrays: (sql, params = []) => database.prepare(sql).all(...params).map(Object.values)
  };
}

const pathologies = getDictionary('pathologies');

test('Les deux versions vérifiées de Pathologies gardent leur identité de stockage', () => {
  assert.equal(installedDistribution(pathologies, pathologies.sqliteSha256), pathologies);
  const [previous] = pathologies.previousDistributions;
  assert.equal(installedDistribution(pathologies, previous.sqliteSha256), previous);
  assert.equal(installedDistribution(pathologies, 'inconnue'), undefined);
  assert.equal(installedDistribution(getDictionary('conflits'), 'inconnue'), undefined);
});

test('Les renvois documentaires utilisent les mêmes identifiants dans les deux sens', {
  skip: !process.env.CLIMAT_RELATIONS_DB_DIR
}, () => {
  const directory = process.env.CLIMAT_RELATIONS_DB_DIR;
  const db = open(directory + '/pathologies-relations.sqlite');
  try {
    assert.equal(validateDictionaryDatabase(db, pathologies).entryCount, 1019);
    const cases = [
      [1740, 'conflits', 54277, 8, 'Angor', 'Perte du territoire et dépossession'],
      [1797, 'conflits', 54339, 8, 'Bruxisme', 'Garder le secret'],
      [1798, 'conflits', 54339, 8, 'Bruxisme nocturne', 'Garder le secret'],
      [2362, 'emotions', 54391, 6, null, 'Regret'],
      [2172, 'memoires-transgenerationnelles', 54421, 9, 'Kyste ovarien fonctionnel', 'Placement d’un enfant hors de son foyer']
    ];
    for (const [source, targetDictionary, target, fieldId, sourceTitle, targetTitle] of cases) {
      const dictionary = getDictionary(targetDictionary);
      const targetDb = open(directory + '/' + (targetDictionary === 'memoires-transgenerationnelles' ? 'memoires' : targetDictionary) + '-pocket.sqlite');
      try {
        assert.equal(getDictionaryEntry(targetDb, dictionary, target).entry.title, targetTitle);
        const rows = getOutgoingRelations(db, pathologies, source).filter(row =>
          row.targetDictionary === targetDictionary && row.targetId === String(target)
        );
        assert.equal(rows.length, 1);
        const [relation] = rows;
        assert.equal(relation.fieldId, fieldId);
        assert.equal(relation.targetTitle, targetTitle);
        assert.equal(relation.sourceTitle, sourceTitle ?? getDictionaryEntry(db, pathologies, source).entry.title);
        const inbound = findIncomingFromDictionary(db, pathologies, dictionary, target);
        assert.deepEqual(inbound.filter(row => row.sourceId === String(source)), [relation]);
      } finally {
        targetDb.close();
      }
    }
  } finally {
    db.close();
  }
});


test('Les renvois historiques de Conflits vers Anatomie ne sont pas affichés comme des liens internes', {
  skip: !process.env.CLIMAT_RELATIONS_DB_DIR
}, () => {
  const db = open(process.env.CLIMAT_RELATIONS_DB_DIR + '/conflits-pocket.sqlite');
  try {
    const conflicts = getDictionary('conflits');
    const anatomy = getDictionary('anatomie');
    const incoming = findIncomingFromDictionary(db, conflicts, anatomy, 28);
    for (const entryId of [54150, 54151]) {
      const outgoing = getOutgoingRelations(db, conflicts, entryId);
      assert.deepEqual(outgoing, incoming.filter(row => row.sourceId === String(entryId)));
      assert.equal(outgoing.length, 1);
      assert.equal(outgoing[0].targetDictionary, 'anatomie');
      assert.equal(outgoing[0].targetId, '28');
    }
  } finally {
    db.close();
  }
});
