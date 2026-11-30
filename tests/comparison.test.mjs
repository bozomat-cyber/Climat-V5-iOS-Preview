import assert from 'node:assert/strict';
import test from 'node:test';
import { compareComponent, compareEntryIdentity } from '../src/multibase/comparison.js';

const present = (fingerprint) => ({ kind: 'present', fingerprint });
const absent = { kind: 'absent', fingerprint: 'absent' };
const empty = { kind: 'empty', fingerprint: 'empty' };
const removed = { kind: 'removed', fingerprint: 'removed' };
const reference = present('original');
const left = present('local edit');
const right = present('incoming edit');

for (const [label, local, incoming, base, expected] of [
  ['identique', left, left, reference, 'identical'],
  ['modification importée', reference, right, reference, 'update'],
  ['modification locale', left, reference, reference, 'preserve-local'],
  ['modifications concurrentes', left, right, reference, 'conflict'],
  ['divergence sans référence', left, right, undefined, 'conflict'],
  ['rubrique nouvellement renseignée', absent, right, absent, 'enrich'],
  ['valeur explicitement vidée sans référence', empty, right, undefined, 'conflict'],
  ['contenu importé vide', left, empty, reference, 'conflict'],
  ['rubrique manquante dans l’import', left, absent, reference, 'preserve-local'],
  ['suppression reçue', left, removed, reference, 'propose-removal'],
  ['suppression locale', removed, right, reference, 'preserve-removal']
]) {
  test(label, () => assert.equal(compareComponent({
    local, incoming, reference: base, verifiedReference: Boolean(base)
  }), expected));
}

test('Une collision UUID bloque la fiche concernée', () => {
  assert.equal(compareEntryIdentity({ local: { uuid: 'local' }, incoming: { uuid: 'externe' } }), 'identity-conflict');
});

test('Les marqueurs de suppression empêchent une réapparition automatique', () => {
  assert.equal(compareEntryIdentity({ incoming: {}, tombstone: true }), 'requires-restoration');
});
