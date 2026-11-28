export const MULTIBASE_VERSION = 'climat-v5-multibase-contract-v1.0';

export const DICTIONARIES = Object.freeze([
  { id: 'anatomie', label: 'Anatomie', entries: 1683, sqliteBytes: 1102479360, archiveBytes: 16250949, sqliteSha256: '7d5a8da8c2a1db62deb1f2be21a4f9a19433a5a82ca6568f4c104983f65ec18f', archiveSha256: 'e114c1eba2f7de84977b5a1f2a6775faf514f22e8d3e978748c33d84e53cca84', downloadUrl: 'https://github.com/bozomat-cyber/CliMat-V5-Automatisation/releases/download/climat-v5-sqlite-anatomie-candidate-20261126/anatomie-v1.0-interne.sqlite.zst' },
  { id: 'resolutions', label: 'Résolutions', entries: 2, sqliteBytes: 233472, archiveBytes: 32063, sqliteSha256: 'c8ebe29a0ff02d8e1aec9658fe0ee6219dd883860a9bca8030cbf18dcebac645', archiveSha256: '52a9814083d58d90b1b9ebb8fdef529e3ddc0d97c6122f441a1a0edc937f8a76', downloadUrl: 'https://github.com/bozomat-cyber/CliMat-V5-Automatisation/releases/download/climat-v5-resolutions-pocket-editorial-v2-20261128/resolutions-pocket.sqlite.zst', source: { sqliteBytes: 1677242368, archiveBytes: 282356930, sqliteSha256: '54a5f288bc217b0682c9a9e2a8117a380c26c0a9c47f3b8ffb72ed737724cb4b', archiveSha256: '0d73943affc9e1472ceacfa48e6701dc96dd30dd74b34bc4e925c3072c419fc8' } },
  { id: 'lettres', label: 'Lettres', entries: 38, sqliteBytes: 507904, archiveBytes: 38819, sqliteSha256: '8a92cc6ae8a7f170a594e20cc8da06d7dc2f6263514609a7ddc00da481877661', archiveSha256: '2ef5ed6adc51a478c1b00bbe054c96d04004c0571b74fd151520ebf0e3952f83', downloadUrl: 'https://github.com/bozomat-cyber/CliMat-V5-Automatisation/releases/download/climat-v5-lettres-pocket-positive-candidate-20261128/lettres-pocket.sqlite.zst', source: { sqliteBytes: 1677426688, archiveBytes: 282375028, sqliteSha256: 'd00ee3d5529b33b69c4c61201d57d278ee147a12d4802e8bec9f8c2d78d5f6c2', archiveSha256: '999c0999f4efd13ab8b6080101a313710f73bc5ec86c9a65fbe95dd0cdd4a00e' }, distributionRelease: 'climat-v5-lettres-pocket-positive-candidate-20261128' },
  { id: 'memoires-transgenerationnelles', label: 'Mémoires transgénérationnelles', entries: 63, sqliteBytes: 320102400, archiveBytes: 156745758, sqliteSha256: 'b42d86dd85a5eff4a98549c413327ca226e5c7aa60fd8b4e85f36e64a3f26d43', archiveSha256: '1d68e15ac3a86393a0db9efa9ec23815116f7c504523b499e60b7210ef2c75fe', downloadUrl: 'https://github.com/bozomat-cyber/CliMat-V5-Automatisation/releases/download/climat-v5-memoires-transgenerationnelles-ios-optimized-v1.0-safe1/memoires-transgenerationnelles.sqlite.zst', source: { sqliteBytes: 1677529088, archiveBytes: 282369428, sqliteSha256: '157d1ada39f53b094f93b250605b22fe95b73ff20643f6ee2287cc4a7ebf1dc3', archiveSha256: '012c034b3ac50faa0e7c9f58c8a83a4503fe68fc6a134f4dfea5e7631323aa3c' }, distributionRelease: 'climat-v5-memoires-transgenerationnelles-ios-optimized-v1.0-safe1' },
  { id: 'emotions', label: 'Émotions', entries: 67, sqliteBytes: 320147456, archiveBytes: 156760933, sqliteSha256: 'dfed3cf15cd4a173e3ac0ffa0caab12eb15765c8a61a13322c1684decef94bb1', archiveSha256: 'db71612d460a9fc43010e5597a18150ad3f3568109658ba5a7f8075020cc9b8e', downloadUrl: 'https://github.com/bozomat-cyber/CliMat-V5-Automatisation/releases/download/climat-v5-emotions-ios-optimized-v1.0-safe1/emotions.sqlite.zst', source: { sqliteBytes: 1677574144, archiveBytes: 282381458, sqliteSha256: '729cdb8d765054802ff2fda48957e7268b82010b7bc3a4dc2c81472b7b8049bf', archiveSha256: '98be0c23cc4ac0eaf9235710b267e074654f99be4ce8dc3d46caf81687a8e8d3' }, distributionRelease: 'climat-v5-emotions-ios-optimized-v1.0-safe1' },
  { id: 'conflits', label: 'Conflits', entries: 196, sqliteBytes: 320671744, archiveBytes: 156801940, sqliteSha256: '7af455c742883ddf93c27dae134b4538961631fecf0a91f3ea0155183bc6ab55', archiveSha256: '7a93c1e0d6fac8e40485aa4d81dccf49313dd492b8ebdf6cffa02f2fd0a24606', downloadUrl: 'https://github.com/bozomat-cyber/CliMat-V5-Automatisation/releases/download/climat-v5-conflits-ios-optimized-v1.0-safe1/conflits.sqlite.zst', source: { sqliteBytes: 1678098432, archiveBytes: 282366721, sqliteSha256: '7229aee8b98a8762f874d3cad4d2af6c158c92bf961b6e0deef0b32d2b98944a', archiveSha256: 'b2573e6cb272d3e8ae87f791080c6bb044967ad5cd86e45cceb4ca3ef8d415c5' }, distributionRelease: 'climat-v5-conflits-ios-optimized-v1.0-safe1' },
  { id: 'pathologies', label: 'Pathologies & symptômes', entries: 1019, sqliteBytes: 1860599808, archiveBytes: 258078305, sqliteSha256: '4ad9c12716dec2a89da166be6790304c1a5e0d5061735d672c667d8717553372', archiveSha256: '81c402ad33ebfdc5700fc0ff73626e8cc7deab00456ed6856f7878998c4989b0', downloadUrl: 'https://github.com/bozomat-cyber/CliMat-V5-Automatisation/releases/download/climat-v5-sqlite-pathologies-candidate-20261126/pathologies-v1.0-interne.sqlite.zst' },
  { id: 'prenoms', label: 'Prénoms', entries: 49163, sqliteBytes: 3646472192, archiveBytes: 349742031, sqliteSha256: '73d7d0526dd981a98881336c61f6f1708cff2e83981caab7aef16a76e2153561', archiveSha256: 'fea43ef4b48b4e81061fa6f0d92f44cc1d686a7f4ecae4c99a80abf77ea7a12d', downloadUrl: 'https://github.com/bozomat-cyber/CliMat-V5-Automatisation/releases/download/prenoms-v1.0-interne/prenoms-v1.0-interne.sqlite.zst' },
  { id: 'manifestes', label: 'Manifestés', entries: 880, sqliteBytes: 322342912, archiveBytes: 157090389, sqliteSha256: '90a84f7b0e747377ec36e9ffc92038feac1a920668f26430b67a090246238fe1', archiveSha256: '5d622a572a42492ade404fac89ff92cceb068608fbc93f222157b21e9c5006c1', downloadUrl: 'https://github.com/bozomat-cyber/CliMat-V5-Automatisation/releases/download/climat-v5-manifestes-ios-optimized-v1.0-safe1/manifestes.sqlite.zst', source: { sqliteBytes: 1680232448, archiveBytes: 283393535, sqliteSha256: 'ef2040a94b791d5ec72989f4db7b8809f96ab89365322020375a98baa26c813d', archiveSha256: '08fee6a6712a1bcfbc73e9cb0dc3e71e3dea27582462908576e3e3ee619d6476' }, distributionRelease: 'climat-v5-manifestes-ios-optimized-v1.0-safe1' },
]);

export const TOTAL_SQLITE_BYTES = DICTIONARIES.reduce((sum, item) => sum + item.sqliteBytes, 0);
export const ORIGINAL_TOTAL_SQLITE_BYTES = DICTIONARIES.reduce((sum, item) => sum + (item.source?.sqliteBytes ?? item.sqliteBytes), 0);
export const TOTAL_ARCHIVE_BYTES = DICTIONARIES.reduce((sum, item) => sum + item.archiveBytes, 0);
export const ORIGINAL_TOTAL_ARCHIVE_BYTES = DICTIONARIES.reduce((sum, item) => sum + (item.source?.archiveBytes ?? item.archiveBytes), 0);

export function getDictionary(id) {
  return DICTIONARIES.find((item) => item.id === id) ?? null;
}

export function verifyDictionaryManifest(manifest, id) {
  const expected = getDictionary(id);
  if (!expected) throw new Error('Dictionnaire CliMat inconnu: ' + id);
  const frozen = expected.source || expected;
  const actual = manifest?.dictionaries?.find((item) => item.id === id);
  if (!actual) throw new Error('Le manifeste ne contient pas le dictionnaire ' + id + '.');
  if (Number(actual.entries) !== expected.entries) throw new Error('Le nombre d’entrées du manifeste ne correspond pas.');
  if (Number(actual.sqlite_bytes) !== frozen.sqliteBytes) throw new Error('La taille SQLite du manifeste ne correspond pas.');
  if (actual.sqlite_sha256 !== frozen.sqliteSha256) throw new Error('L’empreinte SQLite du manifeste ne correspond pas.');
  if (Number(actual.archive_bytes) !== frozen.archiveBytes) throw new Error('La taille de l’archive du manifeste ne correspond pas.');
  if (actual.archive_sha256 !== frozen.archiveSha256) throw new Error('L’empreinte de l’archive du manifeste ne correspond pas.');
  return expected;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['octets', 'Kio', 'Mio', 'Gio', 'Tio'];
  const unit = bytes < 1024 ? 0 : Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: unit ? 2 : 0 }).format(bytes / 1024 ** unit) + ' ' + units[unit];
}
