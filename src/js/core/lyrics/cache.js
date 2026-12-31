const memory = new Map();
const memoryLimit = 128;
export const lyricCacheLimit = 8 * 1024 * 1024;
const life = 30 * 60 * 1000;
let opened;
let generation = 0;

function database() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  return opened ||= new Promise((resolve) => {
    const request = indexedDB.open('bmfm-resource-cache', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('lyrics', { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

async function transaction(mode, action) {
  const db = await database();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('lyrics', mode);
    let value;
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(tx.error || new Error('CACHE_WRITE'));
    action(tx.objectStore('lyrics'), (result) => { value = result; });
  });
}

function remember(key, row) {
  memory.delete(key);
  memory.set(key, row);
  if (memory.size > memoryLimit) memory.delete(memory.keys().next().value);
}

export function lyricCacheGeneration() { return generation; }

export async function cachedLyric(key) {
  const start = generation;
  const hot = memory.get(key);
  if (hot && hot.expires > Date.now()) {
    remember(key, hot);
    return hot.value;
  }
  memory.delete(key);
  try {
    const row = await transaction('readwrite', (store, finish) => {
      const request = store.get(key);
      request.onsuccess = () => {
        const saved = request.result;
        if (!saved) return;
        if (saved.expires <= Date.now()) store.delete(key);
        else if (generation === start) {
          store.put({ ...saved, used: Date.now() });
          finish(saved);
        }
      };
    });
    if (!row || generation !== start) return null;
    remember(key, row);
    return row.value;
  } catch { return null; }
}

export function cacheLyric(key, value, start = generation) {
  if (start !== generation) return;
  const now = Date.now();
  const row = { key, value, used: now, expires: now + (value.lrc ? life : 8 * 60 * 1000),
    bytes: new Blob([JSON.stringify([key, value])]).size };
  if (row.bytes > 512 * 1024) return;
  remember(key, row);
  if (!value.lrc) return;
  void transaction('readwrite', (store) => {
    if (start !== generation) return;
    const request = store.getAll();
    request.onsuccess = () => {
      if (start !== generation) return;
      let total = row.bytes;
      for (const candidate of request.result.sort((a, b) => b.used - a.used)) {
        if (candidate.key === key) continue;
        if (candidate.expires <= now || total + candidate.bytes > lyricCacheLimit) store.delete(candidate.key);
        else total += candidate.bytes;
      }
      store.put(row);
    };
  }).catch(() => {});
}

export async function lyricCacheUsage() {
  return transaction('readonly', (store, finish) => {
    const request = store.getAll();
    request.onsuccess = () => finish(request.result.reduce((sum, row) => sum + row.bytes, 0));
  });
}

export async function clearLyricCache() {
  generation++;
  memory.clear();
  await transaction('readwrite', (store) => { store.clear(); });
}
