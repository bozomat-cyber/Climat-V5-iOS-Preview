import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DICTIONARIES } from '../src/multibase/catalog.js';
import { manifestName, officialMember, OFFICIAL_FORMAT } from '../src/multibase/official-package.js';

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node scripts/build-official-package.mjs ARCHIVES_DIR OUTPUT_DIR');

const manifest = {
  format: OFFICIAL_FORMAT,
  dictionaries: DICTIONARIES.map((dictionary) => ({
    ...Object.fromEntries(['id', 'entries', 'sqliteBytes', 'sqliteSha256', 'archiveBytes', 'archiveSha256']
      .map((key) => [key, dictionary[key]])),
    distributionRelease: dictionary.distributionRelease ?? dictionary.downloadUrl.split('/').at(-2),
    file: officialMember(dictionary)
  }))
};

await mkdir(output, { recursive: true });
const stagingManifest = resolve(output, '.catalogue.json');
await writeFile(stagingManifest, JSON.stringify(manifest), { flag: 'wx' });
try {
  const script = new URL('./verify-and-package.py', import.meta.url);
  const { fileURLToPath } = await import('node:url');
  const result = spawnSync('python3', [fileURLToPath(script), resolve(input), resolve(output), stagingManifest, manifestName],
    { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Contrôle ou assemblage du paquet officiel interrompu.');
} finally {
  const { unlink } = await import('node:fs/promises');
  await unlink(stagingManifest);
}
