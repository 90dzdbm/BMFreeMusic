import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { atomicWriteVerified } from './atomic-file';
import type { StateFileDocument } from '../types';

type RecordData = Record<string, unknown>;
type Cell = string | number | null;
type Row = Cell[];
interface Statement {
  bind(values: Cell[]): void;
  step(): boolean;
  get(): Row;
  run(values: Cell[]): void;
  free(): void;
}
interface Engine {
  run(sql: string, values?: Cell[]): void;
  prepare(sql: string): Statement;
  export(): Uint8Array;
  close(): void;
}
interface SQLiteRuntime {
  Database: new (image?: Uint8Array) => Engine;
}
export interface RecoveryCopy {
  id: string;
  savedAt: number;
  state: RecordData;
}
interface StoredSnapshot {
  document: StateFileDocument;
  accounts: RecordData;
}

export function isRecord(value: unknown): value is RecordData {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const PRIVATE = /^(accounts?|cookies?|auth(orization)?|password|credentials|secret|(?:access|refresh)?token|pairing|preresolved|bloburl|downloadtasks|_sync)$/i;
export function withoutPrivateFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutPrivateFields);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !PRIVATE.test(key))
    .map(([key, nested]) => [key, withoutPrivateFields(nested)]));
}

const SCHEMA = 1;
const SQL = [
  'CREATE TABLE meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)',
  'CREATE TABLE accounts (provider TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)',
  'CREATE TABLE tracks (id TEXT PRIMARY KEY NOT NULL)',
  'CREATE TABLE playlists (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL UNIQUE, payload TEXT NOT NULL)',
  'CREATE TABLE playlist_items (playlist_id TEXT NOT NULL REFERENCES playlists(id), position INTEGER NOT NULL, track_id TEXT NOT NULL REFERENCES tracks(id), payload TEXT NOT NULL, PRIMARY KEY(playlist_id,position))',
  'CREATE TABLE favorites (position INTEGER PRIMARY KEY NOT NULL, track_id TEXT NOT NULL REFERENCES tracks(id), payload TEXT NOT NULL)',
  'CREATE TABLE history (position INTEGER PRIMARY KEY NOT NULL, played_at INTEGER NOT NULL, track_id TEXT NOT NULL REFERENCES tracks(id), payload TEXT NOT NULL)',
  'CREATE INDEX history_by_time ON history(played_at)',
  'CREATE TABLE queue_entries (id TEXT PRIMARY KEY NOT NULL, position INTEGER NOT NULL UNIQUE, track_id TEXT NOT NULL REFERENCES tracks(id), payload TEXT NOT NULL)',
  'CREATE TABLE player_snapshot (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)',
  'CREATE TABLE lyric_offsets (id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)',
  'CREATE TABLE sync_ops (op_id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)',
  'CREATE TABLE migration_backup (id TEXT PRIMARY KEY NOT NULL, saved_at INTEGER NOT NULL, payload TEXT NOT NULL)',
].join(';') + ';';

export async function initSQLiteRuntime(directory: string): Promise<SQLiteRuntime> {
  const initialize = require(path.join(directory, 'sql-wasm.js')) as (options: { wasmBinary: Buffer }) => Promise<SQLiteRuntime>;
  return initialize({ wasmBinary: fs.readFileSync(path.join(directory, 'sql-wasm.wasm')) });
}

export class PlaybackCheckpoint {
  constructor(private readonly runtime: SQLiteRuntime, private readonly filename: string) {}

  read(): unknown {
    if (!fs.existsSync(this.filename)) return undefined;
    const db = new this.runtime.Database(fs.readFileSync(this.filename));
    try {
      const row = db.prepare('SELECT payload FROM player_snapshot WHERE id = 1');
      try { return row.step() ? JSON.parse(String(row.get()[0])) : null; }
      finally { row.free(); }
    } finally { db.close(); }
  }

  write(value: unknown): void {
    if (value !== null) {
      if (!isRecord(value) || typeof value.entryId !== 'string' || !value.entryId ||
        value.entryId.length > 256 || typeof value.positionMs !== 'number' ||
        !Number.isFinite(value.positionMs) || value.positionMs < 0) {
        throw new Error('无效的播放进度');
      }
      value = { entryId: value.entryId, positionMs: value.positionMs };
    }
    const db = new this.runtime.Database();
    try {
      db.run('CREATE TABLE player_snapshot (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
      db.run('INSERT INTO player_snapshot VALUES (1, ?)', [JSON.stringify(value)]);
      const image = db.export();
      atomicWriteVerified(this.filename, image, (bytes) => {
        if (!bytes.equals(image)) throw new Error('播放进度文件回读不一致');
      });
    } finally { db.close(); }
  }
}

function objects(value: unknown): RecordData[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function normalizeState(state: RecordData): RecordData {
  const rawQueue = Array.isArray(state.queue) ? state.queue : [];
  const rawIds = Array.isArray(state.queueEntryIds) ? state.queueEntryIds : [];
  const requested = Number.isInteger(state.queueIndex) ? Number(state.queueIndex) : 0;
  const queue: RecordData[] = [];
  const queueEntryIds: string[] = [];
  const used = new Set<string>();
  let before = 0;
  rawQueue.forEach((track, index) => {
    if (!isRecord(track)) return;
    if (index < requested) before++;
    const original = rawIds[index];
    let id = typeof original === 'string' && original && !used.has(original) ? original : 'legacy:' + index;
    while (used.has(id)) id += ':';
    used.add(id);
    queue.push(track);
    queueEntryIds.push(id);
  });
  const playlists = objects(state.playlists).map((playlist) => ({ ...playlist, tracks: objects(playlist.tracks) }));
  const settings = isRecord(state.settings) ? state.settings : {};
  return {
    ...state, queue, queueEntryIds, queueIndex: queue.length ? Math.min(queue.length - 1, before) : -1,
    playlists, liked: objects(state.liked), recent: objects(state.recent).slice(0, 100),
    settings: { ...settings, lyricOffsets: isRecord(settings.lyricOffsets) ? settings.lyricOffsets : {} },
  };
}

export class SQLiteLibrary {
  readonly filename: string;
  private db: Engine;
  private committed: Uint8Array;
  private readonly runtime: SQLiteRuntime;

  constructor(runtime: SQLiteRuntime, filename: string) {
    this.runtime = runtime;
    this.filename = filename;
    const exists = fs.existsSync(filename);
    this.db = new runtime.Database(exists ? fs.readFileSync(filename) : undefined);
    try {
      if (!exists) {
        this.db.run(SQL);
        this.db.run('PRAGMA user_version = ' + SCHEMA);
      }
      this.check(this.db);
      this.committed = this.db.export();
      this.db.run('PRAGMA foreign_keys = ON');
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private readRows(db: Engine, sql: string, args: Cell[] = []): Row[] {
    const stmt = db.prepare(sql);
    try {
      stmt.bind(args);
      const rows = [];
      while (stmt.step()) rows.push(stmt.get());
      return rows;
    } finally { stmt.free(); }
  }

  private check(db: Engine): void {
    if (this.readRows(db, 'PRAGMA user_version')[0]?.[0] !== SCHEMA
        || this.readRows(db, 'PRAGMA quick_check')[0]?.[0] !== 'ok'
        || this.readRows(db, 'PRAGMA foreign_key_check').length) {
      throw new Error('曲库数据库格式不兼容或校验失败');
    }
  }

  read(): StoredSnapshot | null {
    const saved = this.readRows(this.db, "SELECT value FROM meta WHERE key = 'document'")[0];
    if (!saved) return null;
    const document = JSON.parse(String(saved[0])) as StateFileDocument;
    const rows = (table: string) => this.readRows(this.db, 'SELECT payload FROM ' + table + ' ORDER BY position')
      .map(([raw]) => JSON.parse(String(raw)));
    const members = new Map<Cell, RecordData[]>();
    for (const [id, raw] of this.readRows(this.db, 'SELECT playlist_id, payload FROM playlist_items ORDER BY playlist_id,position')) {
      const group = members.get(id) ?? [];
      group.push(JSON.parse(String(raw)) as RecordData);
      members.set(id, group);
    }
    const playlists = this.readRows(this.db, 'SELECT id,payload FROM playlists ORDER BY position')
      .map(([id, raw]) => ({ ...JSON.parse(String(raw)), tracks: members.get(id) ?? [] }));
    const queue = this.readRows(this.db, 'SELECT id,payload FROM queue_entries ORDER BY position');
    const settings = isRecord(document.state.settings) ? document.state.settings : {};
    document.state = {
      ...document.state, playlists, liked: rows('favorites'), recent: rows('history'),
      queue: queue.map(([, raw]) => JSON.parse(String(raw))), queueEntryIds: queue.map(([id]) => id),
      settings: {
        ...settings, lyricOffsets: Object.fromEntries(this.readRows(this.db, 'SELECT id,payload FROM lyric_offsets')
          .map(([key, raw]) => [key, JSON.parse(String(raw))])),
      },
    };
    if (isRecord(document.state._sync)) {
      document.state._sync = {
        ...document.state._sync,
        ops: this.readRows(this.db, 'SELECT payload FROM sync_ops ORDER BY op_id')
          .map(([raw]) => JSON.parse(String(raw))),
      };
    }
    const accounts = Object.fromEntries(this.readRows(this.db, 'SELECT provider,payload FROM accounts')
      .map(([provider, raw]) => [provider, JSON.parse(String(raw))]));
    return { document, accounts };
  }

  recoveryCopies(): RecoveryCopy[] {
    return this.readRows(this.db, 'SELECT id,saved_at,payload FROM migration_backup ORDER BY saved_at DESC,id')
      .map(([id, savedAt, raw]) => ({ id: String(id), savedAt: Number(savedAt), state: JSON.parse(String(raw)) }));
  }

  write(document: StateFileDocument, accounts: RecordData, copies: RecoveryCopy[] = []): void {
    const state = normalizeState(document.state);
    const { playlists, liked, recent, queue, queueEntryIds, settings, ...meta } = state;
    const { lyricOffsets, ...preferences } = settings as RecordData;
    const trackId = (item: RecordData) => JSON.stringify([item.source ?? '', item.id ?? item.key ?? '', item.variant ?? '']);
    const seen = new Set<string>();
    this.db.run('BEGIN IMMEDIATE');
    try {
      this.db.run('DELETE FROM playlist_items; DELETE FROM playlists; DELETE FROM favorites; DELETE FROM history; DELETE FROM queue_entries; DELETE FROM tracks; DELETE FROM accounts; DELETE FROM lyric_offsets');
      const journal = isRecord(meta._sync) ? meta._sync : null;
      if (journal) {
        const { ops, ...syncMeta } = journal;
        meta._sync = syncMeta;
        this.db.run('DELETE FROM sync_ops');
        for (const op of objects(ops)) {
          if (typeof op.opId !== 'string') throw new Error('无效的同步操作');
          this.db.run('INSERT INTO sync_ops VALUES (?,?)', [op.opId, JSON.stringify(op)]);
        }
      } else {
        this.db.run('DELETE FROM sync_ops');
      }
      const writeTracks = (sql: string, tracks: RecordData[], args: (i: number, track: RecordData) => Cell[]) => {
        const stmt = this.db.prepare(sql);
        try {
          tracks.forEach((track, i) => {
            const id = trackId(track);
            if (!seen.has(id)) {
              this.db.run('INSERT INTO tracks VALUES (?)', [id]);
              seen.add(id);
            }
            stmt.run([...args(i, track), id, JSON.stringify(track)]);
          });
        } finally { stmt.free(); }
      };
      const usedPlaylistIds = new Set<string>();
      objects(playlists).forEach((playlist, position) => {
        const { tracks, ...payload } = playlist;
        let id = typeof payload.id === 'string' && payload.id ? payload.id : 'legacy:' + position;
        while (usedPlaylistIds.has(id)) id += ':';
        usedPlaylistIds.add(id);
        this.db.run('INSERT INTO playlists VALUES (?,?,?)', [id, position, JSON.stringify(payload)]);
        writeTracks('INSERT INTO playlist_items VALUES (?,?,?,?)', objects(tracks), (i) => [id, i]);
      });
      writeTracks('INSERT INTO favorites VALUES (?,?,?)', objects(liked), (i) => [i]);
      writeTracks('INSERT INTO history VALUES (?,?,?,?)', objects(recent), (i, track) => [i, Number(track.playedAt) || 0]);
      writeTracks('INSERT INTO queue_entries VALUES (?,?,?,?)', objects(queue), (i) => [(queueEntryIds as string[])[i], i]);
      for (const [id, value] of Object.entries(lyricOffsets as RecordData)) {
        this.db.run('INSERT INTO lyric_offsets VALUES (?,?)', [id, JSON.stringify(value)]);
      }
      for (const [id, value] of Object.entries(accounts)) {
        this.db.run('INSERT INTO accounts VALUES (?,?)', [id, JSON.stringify(value)]);
      }
      this.db.run("INSERT OR REPLACE INTO meta VALUES ('document',?)", [
        JSON.stringify({ ...document, state: { ...meta, settings: preferences } }),
      ]);
      if (copies.length) {
        for (const copy of copies) {
          this.db.run('INSERT INTO migration_backup VALUES (?,?,?)', [
            copy.id, copy.savedAt, JSON.stringify(withoutPrivateFields(copy.state)),
          ]);
        }
        this.db.run("INSERT INTO meta VALUES ('migration','windows-json-schema-1')");
        if (!isDeepStrictEqual(this.read(), { document: { ...document, state }, accounts })) {
          throw new Error('旧曲库迁移核对失败');
        }
      }
      this.db.run('COMMIT');
      const image = this.db.export();
      this.db.run('PRAGMA foreign_keys = ON');
      atomicWriteVerified(this.filename, image, (bytes) => {
        if (!bytes.equals(image)) throw new Error('SQLite 临时文件回读不一致');
        if (copies.length) {
          const reopened = new this.runtime.Database(bytes);
          try { this.check(reopened); } finally { reopened.close(); }
        }
      });
      this.committed = image;
    } catch (error) {
      this.db.close();
      this.db = new this.runtime.Database(this.committed);
      this.db.run('PRAGMA foreign_keys = ON');
      throw error;
    }
  }
}
