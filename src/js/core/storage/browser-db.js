import { makeBackupDocument, readBackupDocument } from './backup.js';
import { uid } from '../util.js';

const NAME = 'bmfm-library';
const SCHEMA_VERSION = 1;
const metadata = 'metadata';
const collections = {
  playlists: 'playlists', liked: 'favorites', recent: 'history', queue: 'queue_entries',
};
const fixedTables = ['tracks', 'playlist_items', 'player_snapshot', 'lyric_offsets', 'sync_ops', 'migration_backup'];
const stateTables = [...Object.values(collections), 'tracks', 'playlist_items', 'lyric_offsets', metadata];

function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function completed(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted'));
  });
}

function safeTrackKey(track) {
  return JSON.stringify([track.source ?? '', track.id ?? track.key ?? '', track.variant ?? '']);
}

function stripCredentials(value) {
  if (Array.isArray(value)) return value.map(stripCredentials);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !/^(accounts?|authorization|cookies?|password|credentials|secret|token|accessToken|refreshToken)$/i.test(key))
      .map(([key, nested]) => [key, stripCredentials(nested)]));
  }
  return value;
}

function writeTrack(tx, track) {
  if (!track || typeof track !== 'object') throw new Error('Invalid track');
  const id = safeTrackKey(track);
  // The recording carries canonical identity. Each item keeps its imported presentation metadata.
  tx.objectStore('tracks').put({ id, source: track.source, trackId: track.id, variant: track.variant });
  return id;
}

function buildState(tx, state) {
  const {
    playlists = [], liked = [], recent = [], queue = [], queueEntryIds = [],
    settings = {}, ...rest
  } = state;
  const { lyricOffsets = {}, ...preferences } = settings;
  for (const name of stateTables) tx.objectStore(name).clear();

  playlists.forEach(({ tracks = [], ...playlist }, position) => {
    const id = String(playlist.id);
    tx.objectStore('playlists').add({ id, position, playlist });
    tracks.forEach((track, index) => {
      const trackRef = writeTrack(tx, track);
      tx.objectStore('playlist_items').add({ id: [id, index], playlistId: id, position: index, trackRef, track });
    });
  });
  liked.forEach((track, position) => {
    const trackRef = writeTrack(tx, track);
    tx.objectStore('favorites').add({ id: String(track.key ?? trackRef), position, trackRef, track });
  });
  recent.forEach((track, position) => {
    const trackRef = writeTrack(tx, track);
    tx.objectStore('history').add({ id: position, position, playedAt: Number(track.playedAt) || 0, trackRef, track });
  });
  queue.forEach((track, position) => {
    const id = queueEntryIds[position];
    if (typeof id !== 'string' || !id) throw new Error('Missing queue entry ID');
    const trackRef = writeTrack(tx, track);
    tx.objectStore('queue_entries').add({ id, position, trackRef, track });
  });
  for (const [id, offsetMs] of Object.entries(lyricOffsets)) {
    tx.objectStore('lyric_offsets').add({ id, offsetMs });
  }
  tx.objectStore(metadata).put({ id: 'state', value: { ...rest, settings: preferences } });
}

export async function openBrowserLibrary(factory = globalThis.indexedDB) {
  const request = factory.open(NAME, SCHEMA_VERSION);
  request.onupgradeneeded = () => {
    const db = request.result;
    for (const name of [...stateTables, ...fixedTables.filter((table) => !stateTables.includes(table))]) {
      db.createObjectStore(name, { keyPath: 'id' });
    }
    const tx = request.transaction;
    tx.objectStore('playlist_items').createIndex('by_playlist_position', ['playlistId', 'position']);
    tx.objectStore('history').createIndex('by_time', 'playedAt');
  };
  const db = await result(request);
  db.onversionchange = () => db.close();
  let lastRevision;

  async function write(state, legacy) {
    const tables = legacy ? [...stateTables, 'migration_backup'] : stateTables;
    const tx = db.transaction(tables, 'readwrite');
    const done = completed(tx);
    try {
      const prior = await result(tx.objectStore(metadata).get('state'));
      if (legacy) {
        if (prior) { await done; return false; }
        tx.objectStore('migration_backup').add({ id: 'localstorage:v1', value: stripCredentials(legacy) });
      } else if (prior?.value._savedAt !== lastRevision) {
        throw new Error('Library was updated in another browser tab');
      }
      buildState(tx, state);
    } catch (error) {
      try { tx.abort(); } catch { /* already settled */ }
      try { await done; } catch { /* report the originating error */ }
      throw error;
    }
    await done;
    lastRevision = state._savedAt;
    return true;
  }

  return {
    close: () => db.close(),
    async read({ adoptRevision = true } = {}) {
      const tx = db.transaction(stateTables, 'readonly');
      const get = (table) => result(tx.objectStore(table).getAll());
      const sorted = (rows) => rows.sort((a, b) => a.position - b.position);
      const [meta, playlists, items, favorites, recent, queue, offsets] = await Promise.all([
        result(tx.objectStore(metadata).get('state')), get('playlists'), get('playlist_items'),
        get('favorites'), get('history'), get('queue_entries'), get('lyric_offsets'),
      ]);
      if (!meta) return null;
      if (adoptRevision) lastRevision = meta.value._savedAt;
      const playlistItems = new Map();
      for (const item of sorted(items)) {
        const tracks = playlistItems.get(item.playlistId) || [];
        tracks.push(item.track);
        playlistItems.set(item.playlistId, tracks);
      }
      return {
        ...meta.value,
        settings: { ...meta.value.settings, lyricOffsets: Object.fromEntries(offsets.map((row) => [row.id, row.offsetMs])) },
        playlists: sorted(playlists).map(({ id, playlist }) => ({ ...playlist, tracks: playlistItems.get(id) || [] })),
        liked: sorted(favorites).map((row) => row.track),
        recent: sorted(recent).map((row) => row.track),
        queue: sorted(queue).map((row) => row.track),
        queueEntryIds: queue.map((row) => row.id),
      };
    },
    save: (state) => write(state),
    migrate: (state, legacy) => write(state, legacy),
    readCheckpoint() {
      const store = db.transaction('player_snapshot').objectStore('player_snapshot');
      return result(store.get('active')).then((row) => row?.value);
    },
    async saveCheckpoint(value) {
      const tx = db.transaction('player_snapshot', 'readwrite');
      const done = completed(tx);
      const store = tx.objectStore('player_snapshot');
      store.put({ id: 'active', value });
      await done;
    },
    async createBackup(reason) {
      if (!['daily', 'restore', 'manual'].includes(reason)) throw new Error('Unknown backup reason');
      const state = await this.read({ adoptRevision: false });
      if (!state) throw new Error('曲库尚未保存。');
      const now = new Date();
      const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
      const id = reason === 'daily' ? 'backup:daily-' + day : 'backup:' + uid(reason);
      const tx = db.transaction('migration_backup', 'readwrite');
      const done = completed(tx);
      const table = tx.objectStore('migration_backup');
      try {
        if (reason === 'daily' && await result(table.get(id))) { await done; return id; }
        const value = makeBackupDocument(state);
        table.put({ id, reason, value });
        const verified = await result(table.get(id));
        if (!readBackupDocument(verified?.value)) throw new Error('备份写入校验失败。');
        const limit = reason === 'daily' ? 7 : reason === 'restore' ? 5 : null;
        if (limit) {
          const sameKind = (await result(table.getAll())).filter((row) => row.reason === reason)
            .sort((a, b) => b.value.createdAt - a.value.createdAt || b.id.localeCompare(a.id));
          for (const older of sameKind.slice(limit)) table.delete(older.id);
        }
      } catch (error) {
        try { tx.abort(); } catch { /* already settled */ }
        try { await done; } catch { /* report the originating error */ }
        throw error;
      }
      await done;
      return id;
    },
    async listBackups() {
      const store = db.transaction('migration_backup').objectStore('migration_backup');
      const records = await result(store.getAll());
      return records.filter((row) => row.reason).sort((a, b) => b.value.createdAt - a.value.createdAt)
        .map(({ id, reason, value }) => ({
          id, kind: reason, createdAt: value.createdAt, size: new Blob([JSON.stringify(value)]).size,
          version: value.appVersion,
        }));
    },
    async readBackup(id) {
      const store = db.transaction('migration_backup').objectStore('migration_backup');
      const record = await result(store.get(id));
      if (!record?.reason || !readBackupDocument(record.value)) throw new Error('找不到可读取的备份。');
      return record.value;
    },
  };
}

