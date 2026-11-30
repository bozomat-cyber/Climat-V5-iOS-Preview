import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import initSQLite from '@sqlite.org/sqlite-wasm';
import { backupDatabase, streamDatabaseFile } from '../src/multibase/sqlite-snapshot.js';

test('La sauvegarde WASM inclut les écritures récentes et se lit dans SQLite natif', async () => {
  const sqlite = await initSQLite();
  const temp = mkdtempSync(join(tmpdir(), 'climat-export-'));
  const sourceName = '/tmp/' + crypto.randomUUID() + '-source.sqlite';
  const copyName = '/tmp/' + crypto.randomUUID() + '-copy.sqlite';
  const file = join(temp, 'export.sqlite');
  const source = new sqlite.oo1.DB(sourceName, 'c');
  const copy = new sqlite.oo1.DB(copyName, 'c');
  try {
    source.exec('CREATE TABLE fiches(id INTEGER PRIMARY KEY, titre TEXT, payload BLOB)');
    source.exec("INSERT INTO fiches VALUES (4956,'Georges',zeroblob(2800000)), (19937,'Georges',NULL)");
    source.exec("UPDATE fiches SET titre='Georges édité' WHERE id=4956");
    const steps = [];
    backupDatabase(sqlite, source, copy, (done, total) => steps.push([done, total]));
    assert.equal(steps.at(-1)[0], steps.at(-1)[1]);
    const fd = openSync(file, 'wx');
    let chunks = 0;
    try {
      streamDatabaseFile(sqlite, copy, (chunk, offset) => {
        chunks++;
        assert.equal(writeSync(fd, chunk, 0, chunk.length, offset), chunk.length);
      });
    } finally { closeSync(fd); }
    assert(chunks >= 3);
    const native = new DatabaseSync(file, { readOnly: true });
    try {
      assert.equal(native.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      const rows = native.prepare('SELECT id, titre FROM fiches ORDER BY id').all();
      assert.deepEqual(rows.map((row) => [row.id, row.titre]), [[4956, 'Georges édité'], [19937, 'Georges']]);
    } finally { native.close(); }
  } finally {
    copy.close();
    source.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
