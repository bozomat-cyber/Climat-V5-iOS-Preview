import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js/index-native.js';
import { openOfficialPackage } from '../src/multibase/official-package.js';
import { TOTAL_ARCHIVE_BYTES } from '../src/multibase/catalog.js';

async function zipWith(names) {
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  for (const name of names) await zip.add(name, new TextReader('{}'), { level: 0 });
  return zip.close();
}

test('Le ZIP doit contenir exactement les membres du catalogue', async () => {
  await assert.rejects(openOfficialPackage(await zipWith(['manifest.json'])), /incomplet/);
});

test('Les chemins étrangers, y compris les chemins relatifs sortants, sont refusés', async () => {
  await assert.rejects(openOfficialPackage(await zipWith(['manifest.json', '../prenoms.sqlite.zst'])), /non autorisé|Unsafe filename/);
});

test('Une archive trop volumineuse est refusée avant toute lecture', async () => {
  await assert.rejects(openOfficialPackage({size: TOTAL_ARCHIVE_BYTES + 1024 * 1024}), /trop volumineux/);
});
