import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js/index-native.js';
import { DICTIONARIES, getDictionary, installedDistribution } from './catalog.js';

export const BACKUP_FORMAT = 'climat-v5-backup-zip-v1';
export const MAX_SQLITE_BYTES = 1024 ** 3;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_ZIP_BYTES = 2 * 1024 ** 3;
const digest = /^[a-f0-9]{64}$/;

export async function openPersonalBackup(file) {
  if (!(file instanceof Blob) || file.size > MAX_ZIP_BYTES) throw new Error('Taille de sauvegarde ZIP incompatible.');
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const files = new Map();
    const allowed = new Set(['manifest.json', ...DICTIONARIES.map(({id}) => id + '.sqlite')]);
    for await (const entry of zip.getEntriesGenerator()) {
      if (!allowed.has(entry.filename) || files.has(entry.filename) || entry.directory || entry.encrypted ||
          ![0, 8].includes(entry.compressionMethod) ||
          (entry.compressionMethod === 0 && entry.uncompressedSize !== entry.compressedSize)) {
        throw new Error('Membre de sauvegarde ZIP incompatible : ' + entry.filename);
      }
      files.set(entry.filename, entry);
    }
    const header = files.get('manifest.json');
    if (!header || header.compressionMethod !== 0 || header.uncompressedSize > MAX_MANIFEST_BYTES) throw new Error('Manifeste de sauvegarde introuvable ou trop volumineux.');
    const manifest = JSON.parse(await header.getData(new TextWriter(), { checkSignature: true }));
    if (manifest.format !== BACKUP_FORMAT || !Array.isArray(manifest.dictionaries) || !Array.isArray(manifest.missing) ||
        manifest.dictionaries.length === 0 || files.size !== manifest.dictionaries.length + 1) {
      throw new Error('Manifeste de sauvegarde incompatible.');
    }
    const seen = new Set();
    for (const record of manifest.dictionaries) {
      const dictionary = record && getDictionary(record.id);
      if (!dictionary || seen.has(record.id) || record.file !== record.id + '.sqlite' ||
          !Number.isSafeInteger(record.bytes) || record.bytes < 100 || record.bytes > MAX_SQLITE_BYTES ||
          files.get(record.file)?.uncompressedSize !== record.bytes || !digest.test(record.sha256) ||
          !installedDistribution(dictionary, record.originSha256)) throw new Error('Fichier de sauvegarde ou version documentaire incompatible.');
      seen.add(record.id);
    }
    const missing = DICTIONARIES.filter(({id}) => !seen.has(id)).map(({id}) => id);
    if (manifest.partial !== Boolean(missing.length) || new Set(manifest.missing).size !== missing.length ||
        manifest.missing.length !== missing.length || missing.some((id) => !manifest.missing.includes(id))) {
      throw new Error('La liste des dictionnaires absents est incohérente.');
    }
    return {
      dictionaries: manifest.dictionaries,
      extract(record, writable) { return files.get(record.file).getData(writable, { checkSignature: true }); },
      close: () => zip.close()
    };
  } catch (error) {
    await zip.close();
    throw error;
  }
}
