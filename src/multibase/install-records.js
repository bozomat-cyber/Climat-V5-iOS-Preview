let database;

export function installRecordsDb() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('climat-v5-ios-preview-data', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('dictionaries', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

export async function readInstallRecord(dictionaryId) {
  const db = await installRecordsDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction('dictionaries', 'readonly').objectStore('dictionaries').get(dictionaryId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function insertInstallRecord(record) {
  const db = await installRecordsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('dictionaries', 'readwrite');
    tx.objectStore('dictionaries').add(record);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error('Une installation existe déjà pour ce dictionnaire.'));
  });
}

export async function markInstallStoredInPool(record) {
  const db = await installRecordsDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('dictionaries', 'readwrite');
    const store = tx.objectStore('dictionaries');
    const request = store.get(record.id);
    request.onsuccess = () => {
      const current = request.result;
      if (!current || current.installedAt !== record.installedAt || current.sqliteSha256 !== record.sqliteSha256) {
        tx.abort();
        return;
      }
      store.put({ ...current, storage: 'pool' });
    };
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error('L’installation locale a changé.'));
    tx.onerror = () => reject(tx.error);
  });
}
