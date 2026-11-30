import { BlobReader, BlobWriter, TextWriter, ZipReader } from '@zip.js/zip.js/index-native.js';
import { DICTIONARIES, TOTAL_ARCHIVE_BYTES } from './catalog.js';

export const OFFICIAL_FORMAT = 'climat-v5-distribution-zip-v1';
export const manifestName = 'manifest.json';
const manifestLimit = 64 * 1024;
const maximumFileBytes = TOTAL_ARCHIVE_BYTES + 2 * manifestLimit;

export function officialMember(dictionary) {
  return dictionary.id + '.sqlite.zst';
}

export async function openOfficialPackage(file) {
  if (file.size > maximumFileBytes) throw new Error('Paquet officiel trop volumineux.');
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const entries = new Map();
    const allowed = new Set([manifestName, ...DICTIONARIES.map(officialMember)]);
    for await (const entry of zip.getEntriesGenerator()) {
      if (!allowed.has(entry.filename) || entries.has(entry.filename) || entry.directory || entry.encrypted) {
        throw new Error('Membre ZIP non autorisé : ' + entry.filename);
      }
      entries.set(entry.filename, entry);
    }
    const header = entries.get(manifestName);
    // The official bundle stores already-compressed assets without recompressing.
    const isStored = (entry, bytes) => entry.compressionMethod === 0 &&
      entry.uncompressedSize === bytes && entry.compressedSize === bytes;
    if (entries.size !== allowed.size || !header ||
        header.uncompressedSize > manifestLimit || !isStored(header, header.uncompressedSize)) {
      throw new Error('Paquet officiel incomplet ou manifeste invalide.');
    }
    const manifest = JSON.parse(await header.getData(new TextWriter(), { checkSignature: true }));
    if (manifest.format !== OFFICIAL_FORMAT || !Array.isArray(manifest.dictionaries) ||
        manifest.dictionaries.length !== DICTIONARIES.length) {
      throw new Error('Format de distribution incompatible.');
    }
    for (const dictionary of DICTIONARIES) {
      const fileName = officialMember(dictionary);
      const record = manifest.dictionaries.find((item) => item?.id === dictionary.id);
      if (record?.file !== fileName || record.entries !== dictionary.entries ||
          record.sqliteBytes !== dictionary.sqliteBytes || record.sqliteSha256 !== dictionary.sqliteSha256 ||
          record.archiveBytes !== dictionary.archiveBytes || record.archiveSha256 !== dictionary.archiveSha256 ||
          !isStored(entries.get(fileName), dictionary.archiveBytes)) {
        throw new Error('Distribution incompatible avec le catalogue : ' + dictionary.label);
      }
    }
    return {
      async readMember(dictionary) {
        return entries.get(officialMember(dictionary)).getData(new BlobWriter(), { checkSignature: true });
      },
      close: () => zip.close()
    };
  } catch (error) {
    await zip.close();
    throw error;
  }
}
