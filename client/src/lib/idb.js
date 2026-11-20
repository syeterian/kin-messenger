// Minimal promise wrapper around IndexedDB. Decrypted history lives only on this device.
const DB_NAME = 'kin';
let dbp;

function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('kv');
        const m = db.createObjectStore('messages', { keyPath: 'id' });
        m.createIndex('chatId', 'chatId');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}
const done = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export async function kvGet(key) {
  const db = await open();
  return done(db.transaction('kv').objectStore('kv').get(key));
}
export async function kvSet(key, val) {
  const db = await open();
  return done(db.transaction('kv', 'readwrite').objectStore('kv').put(val, key));
}
export async function putMessages(list) {
  if (!list.length) return;
  const db = await open();
  const t = db.transaction('messages', 'readwrite');
  const s = t.objectStore('messages');
  for (const m of list) s.put(m);
  return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
}
export async function deleteMessages(ids) {
  if (!ids.length) return;
  const db = await open();
  const t = db.transaction('messages', 'readwrite');
  for (const id of ids) t.objectStore('messages').delete(id);
  return new Promise((res) => { t.oncomplete = res; });
}
export async function allMessages() {
  const db = await open();
  return done(db.transaction('messages').objectStore('messages').getAll());
}
export async function wipe() {
  const db = await open();
  const t = db.transaction(['kv', 'messages'], 'readwrite');
  t.objectStore('kv').clear();
  t.objectStore('messages').clear();
  return new Promise((res) => { t.oncomplete = res; });
}
