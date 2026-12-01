import assert from 'node:assert/strict';
import test from 'node:test';
import { BlobReader, BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js/index-native.js';
import { DICTIONARIES } from '../src/multibase/catalog.js';
import { BACKUP_FORMAT, openPersonalBackup } from '../src/multibase/personal-backup.js';

async function backup(override = {}, level = 0) {
  const dictionary = DICTIONARIES.find((item) => item.id === 'resolutions');
  const content = new Uint8Array(128).fill(42);
  const manifest = {
    format: BACKUP_FORMAT, partial: true,
    missing: DICTIONARIES.filter((item) => item.id !== dictionary.id).map((item) => item.id),
    dictionaries: [
      { id: dictionary.id, file: 'resolutions.sqlite', originSha256: dictionary.sqliteSha256,
        sha256: 'a'.repeat(64), bytes: content.length }
    ],
    ...override
  };
  const zip = new ZipWriter(new BlobWriter(), {useWebWorkers: false});
  await zip.add('resolutions.sqlite', new BlobReader(new Blob([content])), {level});
  await zip.add('manifest.json', new TextReader(JSON.stringify(manifest)), {level: 0});
  return { file: await zip.close(), content };
}

test('Une sauvegarde partielle se valide et son membre peut être lu progressivement', async () => {
  const {file, content} = await backup();
  const bundle = await openPersonalBackup(file);
  const chunks = [];
  try {
    assert.equal(bundle.dictionaries[0].id, 'resolutions');
    await bundle.extract(bundle.dictionaries[0], new WritableStream({ write: (chunk) => chunks.push(chunk) }));
    assert.deepEqual(new Uint8Array(await new Blob(chunks).arrayBuffer()), content);
  } finally { await bundle.close(); }
});

test('Une sauvegarde partielle ne peut se déclarer complète', async () => {
  const {file} = await backup({partial: false});
  await assert.rejects(openPersonalBackup(file), /absents est incohérente/);
});

test('Une sauvegarde compressée restitue les octets SQLite', async () => {
  const {file, content} = await backup({}, 6);
  const bundle = await openPersonalBackup(file);
  const chunks = [];
  try {
    await bundle.extract(bundle.dictionaries[0], new WritableStream({write: chunk => chunks.push(chunk)}));
    assert.deepEqual(new Uint8Array(await new Blob(chunks).arrayBuffer()), content);
  } finally { await bundle.close(); }
});
