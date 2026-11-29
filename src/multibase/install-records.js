let database;

async function registry() {
  database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('climat-v5-ios-preview-data', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('dictionaries', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

export async function readInstallRecords() {
  const db = await registry();
  return new Promise((resolve, reject) => {
    const request = db.transaction('dictionaries').objectStore('dictionaries').getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function writeRecord(write) {
  const db = await registry();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('dictionaries', 'readwrite');
    write(tx.objectStore('dictionaries'));
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('Écriture du registre interrompue.'));
  });
}

export const saveInstallRecord = (record) => writeRecord((store) => store.put(record));
export const deleteInstallRecord = (id) => writeRecord((store) => store.delete(id));
