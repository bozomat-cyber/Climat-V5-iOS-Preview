import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const output = new URL('../dist/', import.meta.url);

test('Le manifeste de précache référence les ressources distribuées', () => {
  const assets = JSON.parse(readFileSync(new URL('precache-manifest.json', output), 'utf8'));
  for (const asset of assets) {
    assert(existsSync(new URL(asset, output)), asset + ' absent du build');
    assert(!/\.(sqlite|sqlite3|db|zst)$/.test(asset), asset + ' ne doit pas être précaché');
  }
  assert.equal(new Set(assets).size, assets.length);
  assert(assets.includes('pocket.html'));
  assert(assets.some((asset) => /^assets\/multibase\.worker-.*\.js$/.test(asset)));
  assert(assets.some((asset) => asset.endsWith('.wasm')));
});
