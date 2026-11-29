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
