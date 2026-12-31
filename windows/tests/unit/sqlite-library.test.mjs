import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import initializeSQLite from 'sql.js';
import { StateService } from '../../dist/services/state.js';
import { PlaybackCheckpoint } from '../../dist/services/sqlite-library.js';

test('playback SQLite distinguishes new storage from a cleared checkpoint and preserves previous data on failure', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bmfm-checkpoint-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const runtime = await initializeSQLite();
  const file = path.join(directory, 'playback.sqlite');
  const checkpoint = new PlaybackCheckpoint(runtime, file);
  assert.equal(checkpoint.read(), undefined);
  const point = { entryId: 'queue-entry', positionMs: 2200 };
  checkpoint.write(point);
  assert.deepEqual(new PlaybackCheckpoint(runtime, file).read(), point);
  assert.throws(() => checkpoint.write({ ...point, positionMs: -1 }));
  assert.deepEqual(checkpoint.read(), point);
  checkpoint.write(null);
  assert.equal(new PlaybackCheckpoint(runtime, file).read(), null);
});

test('SQLite disk failure preserves the committed state and allows retry after space is restored', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bmfm-sqlite-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const sqlite = await initializeSQLite();
  const service = new StateService(directory, sqlite);
  const track = { source: 'local', id: 'A' };
  const state = { liked: [track], accounts: { example: { token: 'test' } } };
  const payload = { schema: 1, state, baseRevision: 0, seq: 1, clientId: 'test' };
  assert.equal((await service.saveState(payload)).ok, true);
  const committedBytes = fs.readFileSync(service.storagePath);
  const committedState = service.loadState();
  const next = { ...payload, state: { liked: [] }, baseRevision: 1, seq: 2 };

  const rename = fs.renameSync;
  const fault = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === service.storagePath) throw Object.assign(new Error('simulated full disk'), { code: 'ENOSPC' });
    return rename(from, to);
  });
  try {
    assert.equal((await service.saveState(next)).ok, false);
    assert.deepEqual(service.loadState(), committedState);
    assert.deepEqual(fs.readFileSync(service.storagePath), committedBytes);
    assert.deepEqual(fs.readdirSync(service.dataDir), ['library.sqlite']);
    assert.deepEqual(new StateService(directory, sqlite).loadState(), committedState);
  } finally {
    fault.mock.restore();
  }

  assert.equal((await service.saveState(next)).ok, true);
  const reopened = new StateService(directory, sqlite).loadState();
  assert.deepEqual(reopened.state.liked, []);
  assert.deepEqual(reopened.accounts, state.accounts);
  assert.equal(reopened.revision, 2);
});

test('legacy migration and rollback snapshots can be restored in an isolated Windows library', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bmfm-recovery-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const runtime = await initializeSQLite();
  const legacy = new StateService(path.join(directory, 'source'));
  const a = { source: 'local', id: 'A' };
  const b = { source: 'local', id: 'B' };
  const queue = [a, b, a, { source: 'local', id: 'C' }];
  const original = { queue, queueIndex: 2, liked: [a], recent: [b], playlists: [] };
  const migrated = { ...original, queueEntryIds: ['legacy:0', 'legacy:1', 'legacy:2', 'legacy:3'], settings: { lyricOffsets: {} } };
  const save = (library, state) => library.saveState({
    schema: 1, state, baseRevision: library.loadState().revision, seq: 1, clientId: 'fixture',
  });
  assert.equal((await save(legacy, original)).ok, true);
  const legacyBytes = fs.readFileSync(legacy.statePath);
  const upgraded = new StateService(path.join(directory, 'source'), runtime);
  assert.deepEqual(upgraded.loadState().state, migrated);
  assert.equal(upgraded.migrationCopies().length, 1);

  const expanded = { ...migrated, liked: [a, b] };
  assert.equal((await upgraded.saveState({
    schema: 1, state: expanded, baseRevision: upgraded.loadState().revision, seq: 2, clientId: 'fixture',
  })).ok, true);
  const { LibraryBackups } = await import('../../dist/services/backups.js');
  const backups = new LibraryBackups(upgraded, '3.0.0');
  const expandedBackup = backups.read(await backups.create('manual'));
  const isolationPath = path.join(directory, 'isolation');
  const isolated = new StateService(isolationPath, runtime);
  assert.equal((await save(isolated, expandedBackup.state)).ok, true);
  assert.equal(isolated.createRollbackSnapshot().ok, true);
  assert.equal((await isolated.saveState({
    schema: 1, state: upgraded.migrationCopies()[0].state,
    baseRevision: isolated.loadState().revision, seq: 2, clientId: 'fixture',
  })).ok, true);
  assert.deepEqual(isolated.loadState().state, migrated);
  assert.equal(isolated.rollbackLastImport().ok, true);
  assert.deepEqual(new StateService(isolationPath, runtime).loadState().state, expanded);
  assert.deepEqual(upgraded.loadState().state, expanded);
  assert.deepEqual(fs.readFileSync(legacy.statePath), legacyBytes);
});

test('Windows adopts the legacy renderer checkpoint once and preserves a later explicit clear', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bmfm-checkpoint-migration-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const runtime = await initializeSQLite();
  const filename = path.join(directory, 'playback.sqlite');
  const point = { entryId: 'legacy:2', positionMs: 2200 };
  let legacyValue = JSON.stringify({ ...point, entryId: "" });
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key) => key === 'bmfm:player-checkpoint:v1' ? legacyValue : null },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else delete globalThis.localStorage;
  });
  const backend = (checkpoint) => ({
    readCheckpoint: async () => checkpoint.read(),
    saveCheckpoint: async (value) => checkpoint.write(value),
  });

  const invalid = await import('../../../src/js/core/storage/checkpoint.js?fixture=invalid');
  const empty = new PlaybackCheckpoint(runtime, filename);
  await invalid.useCheckpointRepository(backend(empty));
  assert.equal(invalid.readCheckpoint(), null);
  assert.equal(empty.read(), undefined);
  legacyValue = JSON.stringify(point);

  const first = await import('../../../src/js/core/storage/checkpoint.js?fixture=legacy');
  const checkpoint = new PlaybackCheckpoint(runtime, filename);
  await first.useCheckpointRepository(backend(checkpoint));
  assert.deepEqual(first.readCheckpoint(), point);
  assert.deepEqual(new PlaybackCheckpoint(runtime, filename).read(), point);
  first.saveCheckpoint(null, 0);
  const reopened = new PlaybackCheckpoint(runtime, filename);
  assert.equal(reopened.read(), null);

  const restarted = await import('../../../src/js/core/storage/checkpoint.js?fixture=restarted');
  await restarted.useCheckpointRepository(backend(reopened));
  assert.equal(restarted.readCheckpoint(), null);
  assert.equal(reopened.read(), null);
});

test('Windows skips broken backups and regenerates a damaged daily snapshot', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bmfm-backup-recovery-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const runtime = await initializeSQLite();
  const library = new StateService(directory, runtime);
  const state = { liked: [{ source: 'local', id: 'A' }] };
  assert.equal((await library.saveState({
    schema: 1, state, baseRevision: 0, seq: 1, clientId: 'fixture',
  })).ok, true);

  const { LibraryBackups } = await import('../../dist/services/backups.js');
  const { readBackupDocument } = await import('../../../src/js/core/storage/backup.js');
  const backups = new LibraryBackups(library, '3.0.0');
  const daily = await backups.create('daily');
  const manual = await backups.create('manual');
  const backupDir = path.join(library.dataDir, 'library-backups');
  const futureId = 'daily-2000-01-01.json';
  const future = { backupSchemaVersion: 99, createdAt: 1000, state };
  const dailyPath = path.join(backupDir, daily);
  fs.writeFileSync(dailyPath, JSON.stringify(future));
  await assert.rejects(backups.create('daily'), /当前应用不支持/);
  assert.equal(fs.readFileSync(dailyPath, 'utf8'), JSON.stringify(future));
  fs.writeFileSync(dailyPath, '{"backupSchemaVersion":');
  fs.writeFileSync(path.join(backupDir, futureId), JSON.stringify(future));

  assert.equal(backups.read(daily), null);
  assert.equal(backups.read(futureId), null);
  assert.throws(() => readBackupDocument(future), { code: 'UNKNOWN_BACKUP_SCHEMA' });
  assert.deepEqual(backups.list().map((entry) => entry.id), [manual]);
  assert.deepEqual(readBackupDocument(backups.read(manual)).liked, state.liked);
  assert.equal(await backups.create('daily'), daily);
  assert.deepEqual(backups.read(daily).state.liked, state.liked);
  assert.deepEqual(library.loadState().state.liked, state.liked);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(backupDir, futureId), 'utf8')), future);
});
