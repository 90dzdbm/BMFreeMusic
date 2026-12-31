import assert from 'node:assert/strict';
import test from 'node:test';
import { captureLibrary, newJournal, reconcileLibrary, resolveConflict } from '../src/js/core/sync/journal.js';
import { checkConditionalWrites, readReplica, syncReplica } from '../src/js/core/sync/webdav.js';
import { makeBackupDocument } from '../src/js/core/storage/backup.js';

const categories = ['liked', 'playlists', 'recent', 'preferences'];
const track = (id) => ({ source: 'fixture', id, name: id, extra: { token: 'test-secret', filePath: 'X:/local.wav' } });
const library = () => ({
  liked: [track('old')], playlists: [{ id: 'fixture-1', name: 'Fixture', tracks: [track('old')] }], recent: [],
  settings: { theme: 'light', volume: 0.42 }, accounts: { fixture: { token: 'test-secret' } },
});

function replica() {
  const files = new Map();
  const writes = [];
  let revision = 0;
  let queued;
  let breakStatus;
  let ignoresConditions = false;
  const request = async (method, name, opts = {}) => {
    if (breakStatus) return { status: breakStatus };
    if (method === 'MKCOL') return { status: 201 };
    if (method === 'DELETE') { files.delete(name); return { status: 204 }; }
    if (method === 'GET') return files.get(name) || { status: 404 };
    writes.push({ name, opts });
    if (name === 'manifest.json' && queued) {
      const run = queued;
      queued = null;
      await run();
    }
    const prior = files.get(name);
    if (!ignoresConditions && ((opts.ifNoneMatch === '*' && prior) ||
      (opts.ifMatch && opts.ifMatch !== prior?.etag))) return { status: 412 };
    files.set(name, { status: 200, etag: `"${++revision}"`, body: opts.body });
    return { status: prior ? 204 : 201 };
  };
  return { request, files, writes, race: (run) => { queued = run; },
    fail: (status) => { breakStatus = status; }, ignoreConditions: () => { ignoresConditions = true; } };
}

function device(id, initial = library()) {
  let state = initial;
  let journal = newJournal(id);
  return {
    get state() { return state; },
    get journal() { return journal; },
    edit(change) { change(state); journal = captureLibrary(state, journal, categories); },
    async sync(remote, overrides) {
      journal = captureLibrary(state, journal, categories);
      return syncReplica(remote.request, {
        readLocal: async () => journal,
        canWrite: true,
        acceptRemote: async (ops, manifest) => {
          const merged = reconcileLibrary(state, journal, ops, categories);
          state = merged.state;
          journal = { ...merged.journal, remote: manifest };
          return merged;
        },
        ...overrides,
      });
    },
    resolve(entity, opId) {
      journal = resolveConflict(journal, entity, opId);
      const result = reconcileLibrary(state, journal, [], categories);
      state = result.state;
      journal = result.journal;
    },
  };
}

test('WebDAV 竞争写入重试并收敛，墓碑、并发改名和成员新增均保留', async () => {
  const remote = replica();
  assert.equal(await checkConditionalWrites(remote.request), true);
  assert.equal(remote.files.size, 0);
  const first = device('fixture-a');
  const second = device('fixture-b');
  await first.sync(remote);
  await second.sync(remote);
  await first.sync(remote);
  first.edit((state) => {
    state.liked = [track('A')];
    state.playlists[0].name = '改名 A';
    state.playlists[0].tracks.push({ ...track('A'), syncMemberId: 'member-a' });
  });
  second.edit((state) => {
    state.liked.push(track('B'));
    state.playlists[0].name = '改名 B';
    state.playlists[0].tracks.push({ ...track('B'), syncMemberId: 'member-b' });
  });
  remote.race(() => second.sync(remote));
  const result = await first.sync(remote);
  assert.deepEqual(first.state.liked.map((item) => item.id).sort(), ['A', 'B']);
  assert.deepEqual(first.state.playlists[0].tracks.map((item) => item.id).sort(), ['A', 'B', 'old']);
  const conflict = result.conflicts.find(({ entityId }) => JSON.parse(entityId)[2] === 'name');
  assert.ok(conflict);
  assert.deepEqual(conflict.options.map(({ value }) => value.name).sort(), ['改名 A', '改名 B']);
  first.resolve(conflict.entityId, conflict.options.find(({ value }) => value.name === '改名 B').opId);
  await first.sync(remote);
  await second.sync(remote);
  assert.equal(second.state.playlists[0].name, '改名 B');
  assert.deepEqual(second.state.liked.map((item) => item.id).sort(), ['A', 'B']);
  const manifestBefore = remote.files.get('manifest.json');
  for (let i = 0; i < 3; i++) {
    assert.equal((await first.sync(remote)).uploaded, 0);
    assert.equal((await second.sync(remote)).uploaded, 0);
  }
  assert.equal(remote.files.get('manifest.json'), manifestBefore);
  assert.ok(remote.writes.some((entry) => entry.name === 'manifest.json' && entry.opts.ifMatch));
  for (const { body } of remote.files.values()) {
    assert.doesNotMatch(body, /test-secret|X:\/local|accounts|volume|filePath/);
  }
  assert.ok(!('_sync' in makeBackupDocument({ ...first.state, _sync: first.journal }).state));
});

test('WebDAV 条件写入失效时只读，认证、空间不足、取消和损坏清单保留曲库', async () => {
  const remote = replica();
  const local = device('fixture-c');
  await local.sync(remote);
  const before = JSON.stringify(local.state);
  remote.fail(401);
  await assert.rejects(local.sync(remote), { code: 'AUTH' });
  remote.fail(507);
  await assert.rejects(local.sync(remote), { code: 'REMOTE_FULL' });
  remote.fail(0);
  const manifest = remote.files.get('manifest.json');
  remote.files.set('manifest.json', { ...manifest, body: 'invalid' });
  await assert.rejects(local.sync(remote), { code: 'INVALID_MANIFEST' });
  remote.files.set('manifest.json', { ...manifest, body: '{"schema":99}' });
  await assert.rejects(local.sync(remote), { code: 'UNKNOWN_SCHEMA' });
  remote.files.delete('manifest.json');
  await assert.rejects(local.sync(remote), { code: 'REMOTE_MISSING' });
  assert.equal(JSON.stringify(local.state), before);
  remote.files.set('manifest.json', manifest);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(local.sync(remote, { signal: cancelled.signal }), { code: 'CANCELLED' });
  remote.ignoreConditions();
  assert.equal(await checkConditionalWrites(remote.request), false);
  local.edit((state) => { state.liked.push(track('pending')); });
  const readOnly = await local.sync(remote, { canWrite: false });
  assert.equal(readOnly.readOnly, true);
  assert.equal(readOnly.uploaded, 0);
  assert.ok(local.state.liked.some(({ id }) => id === 'pending'));
  const authoritative = await readReplica(remote.request, local.journal.remote);
  assert.ok(!authoritative.ops.some(({ value }) => value?.id === 'pending'));
});

test('暂停等待已开始的同步提交并保留最终日志', async () => {
  const { createSyncController } = await import('../src/js/core/sync/controller.js');
  const remote = replica();
  const endpoint = 'https://fixture.invalid/dav/';
  const journal = { ...newJournal('pause-fixture'), endpoint, categories, enabled: true, readOnly: true };
  const state = { ...library(), _sync: captureLibrary(library(), journal, categories) };
  let entered;
  let finish;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { finish = resolve; });
  const store = {
    state,
    on() {},
    async flush() { return { status: 'saved' }; },
    async commitSyncLibrary(next, nextJournal) {
      if (nextJournal.enabled) {
        entered();
        await gate;
      }
      this.state = { ...next, _sync: nextJournal };
      return true;
    },
  };
  const service = createSyncController(store, { ...remote, status: () => ({ configured: true, endpoint }) });
  const syncing = service.synchronize();
  await Promise.race([started, syncing.then(() => assert.fail('Missing local commit'))]);
  const paused = service.pause();
  assert.equal(service.pause(), paused);
  await assert.rejects(service.synchronize(), { code: 'BUSY' });
  finish();
  await Promise.all([syncing, paused]);
  assert.equal(store.state._sync.enabled, false);
  assert.equal(store.state._sync.needsPreview, true);
  assert.deepEqual(store.state._sync.ops, state._sync.ops);
  assert.deepEqual(store.state.liked.map(({ id }) => id), state.liked.map(({ id }) => id));
});

test('暂停同步会中止正在进行的远端读取并保留本机操作', async () => {
  const { createSyncController } = await import('../src/js/core/sync/controller.js');
  const endpoint = 'https://fixture.invalid/dav/';
  const initial = library();
  const journal = captureLibrary(initial, { ...newJournal('abort-fixture'), endpoint, categories, enabled: true }, categories);
  const store = {
    state: { ...initial, _sync: journal },
    on() {},
    async flush() { return { status: 'saved' }; },
    async commitSyncLibrary(state, nextJournal) {
      this.state = { ...state, _sync: nextJournal };
      return true;
    },
  };
  let notify;
  const started = new Promise((resolve) => { notify = resolve; });
  const methods = [];
  const service = createSyncController(store, {
    status: () => ({ configured: true, endpoint }),
    request(method, name, _options, signal) {
      methods.push([method, name]);
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('Cancelled'), { code: 'CANCELLED' })), { once: true });
        notify(signal);
      });
    },
  });

  const running = service.synchronize();
  const cancelled = assert.rejects(running, { code: 'CANCELLED' });
  const signal = await Promise.race([started, running.then(() => assert.fail('Missing remote request'))]);
  await Promise.all([service.pause(), cancelled]);
  assert.equal(signal.aborted, true);
  assert.deepEqual(methods, [['GET', 'manifest.json']]);
  assert.deepEqual(store.state._sync, { ...journal, enabled: false, needsPreview: true });
  assert.deepEqual(store.state.liked, initial.liked);
});

test('已记录的认证或远端空间错误阻止后台同步重新调度', async (t) => {
  const { createSyncController } = await import('../src/js/core/sync/controller.js');
  const timer = t.mock.method(globalThis, 'setTimeout', () => {});
  const store = { state: { _sync: { enabled: true } }, on() {} };
  const service = createSyncController(store, { request() {} });
  for (const code of ['AUTH', 'REMOTE_FULL', 'INVALID_MANIFEST']) {
    store.state._sync.lastError = { code };
    service.schedule();
  }
  assert.equal(timer.mock.callCount(), 0);
  store.state._sync.lastError = { code: 'NETWORK' };
  service.schedule();
  assert.equal(timer.mock.callCount(), 1);
});

test('手动同步遇到认证错误后保存错误并阻止后台重试', async (t) => {
  const { createSyncController } = await import('../src/js/core/sync/controller.js');
  const endpoint = 'https://fixture.invalid/dav/';
  const state = library();
  const journal = captureLibrary(state, { ...newJournal('manual-error'), endpoint, categories, enabled: true }, categories);
  const store = {
    state: { ...state, _sync: journal },
    on() {},
    async flush() { return { status: 'saved' }; },
    async commitSyncLibrary(data, nextJournal) {
      this.state = { ...data, _sync: nextJournal };
      return true;
    },
  };
  const service = createSyncController(store, {
    status: () => ({ configured: true, endpoint }),
    request: async () => ({ status: 401 }),
  });
  await assert.rejects(service.synchronize(), { code: 'AUTH' });
  assert.equal(store.state._sync.lastError.code, 'AUTH');
  assert.deepEqual(store.state._sync.ops, journal.ops);
  const timer = t.mock.method(globalThis, 'setTimeout', () => {});
  service.schedule();
  assert.equal(timer.mock.callCount(), 0);
});

test('设备时钟相差一小时仍能合并离线变更并保留并发改名', async (t) => {
  const remote = replica();
  const early = device('clock-early');
  const late = device('clock-late', { liked: [], playlists: [], recent: [], settings: {} });
  const epoch = Date.UTC(2025, 0, 1);
  let clock = epoch;
  t.mock.method(Date, 'now', () => clock);

  await early.sync(remote);
  clock += 3600000;
  await late.sync(remote);
  late.edit((state) => {
    state.playlists[0].name = '晚一小时的设备';
    state.liked.push(track('late-favorite'));
  });
  clock = epoch;
  early.edit((state) => {
    state.playlists[0].name = '早一小时的设备';
    state.liked = [];
  });
  await early.sync(remote);
  clock += 3600000;
  const merge = await late.sync(remote);
  assert.ok(merge.conflicts.some(({ options }) =>
    options.map(({ value }) => value?.name).sort().join('|') === '早一小时的设备|晚一小时的设备'));
  const stableManifest = remote.files.get('manifest.json');
  for (let round = 0; round < 3; round++) {
    clock = epoch;
    assert.equal((await early.sync(remote)).uploaded, 0);
    clock = epoch + 3600000;
    assert.equal((await late.sync(remote)).uploaded, 0);
  }
  assert.deepEqual(early.state.liked.map(({ id }) => id), ['late-favorite']);
  assert.deepEqual(late.state.liked.map(({ id }) => id), ['late-favorite']);
  assert.equal(early.state.playlists[0].name, late.state.playlists[0].name);
  assert.equal(remote.files.get('manifest.json'), stableManifest);
});

test('清单已提交但响应丢失时，重试读取已提交操作且不重复上传', async () => {
  const remote = replica();
  const local = device('lost-response');
  await local.sync(remote);
  local.edit((state) => { state.liked.push(track('pending-after-disconnect')); });
  const pending = structuredClone(local.journal.ops);
  const oldManifest = local.journal.remote;
  const interrupted = {
    async request(method, name, opts) {
      const result = await remote.request(method, name, opts);
      if (method === 'PUT' && name === 'manifest.json') {
        assert.equal(result.status, 204);
        throw Object.assign(new Error('Response lost after commit'), { code: 'NETWORK' });
      }
      return result;
    },
  };
  await assert.rejects(local.sync(interrupted), { code: 'NETWORK' });
  assert.deepEqual(local.journal.ops, pending);
  assert.deepEqual(local.journal.remote, oldManifest);
  const writes = remote.writes.length;
  const retried = await local.sync(remote);
  assert.equal(retried.uploaded, 0);
  assert.equal(remote.writes.length, writes);
  assert.equal(local.journal.remote.blocks.length, oldManifest.blocks.length + 1);
  assert.equal(local.state.liked.filter(({ id }) => id === 'pending-after-disconnect').length, 1);
});

test('数据块已上传但清单未提交时，其他设备只能看到已提交的操作', async () => {
  const remote = replica();
  const writer = device('interrupted-writer');
  const reader = device('interrupted-reader', { liked: [], playlists: [], recent: [], settings: {} });
  await writer.sync(remote);
  await reader.sync(remote);
  const committed = remote.files.get('manifest.json');
  writer.edit((state) => { state.liked.push(track('uncommitted')); });
  const pending = structuredClone(writer.journal.ops);
  let uploaded = 0;
  const interrupted = {
    async request(method, name, options) {
      if (method === 'PUT' && name === 'manifest.json') {
        throw Object.assign(new Error('Connection lost before commit'), { code: 'NETWORK' });
      }
      const result = await remote.request(method, name, options);
      if (method === 'PUT' && name.startsWith('b-')) uploaded++;
      return result;
    },
  };
  await assert.rejects(writer.sync(interrupted), { code: 'NETWORK' });
  assert.equal(uploaded, 1);
  assert.equal(remote.files.get('manifest.json'), committed);
  assert.deepEqual(writer.journal.ops, pending);
  await reader.sync(remote);
  assert.ok(!reader.state.liked.some(({ id }) => id === 'uncommitted'));

  assert.equal((await writer.sync(remote)).uploaded, 1);
  await reader.sync(remote);
  assert.equal(reader.state.liked.filter(({ id }) => id === 'uncommitted').length, 1);
  assert.equal((await writer.sync(remote)).uploaded, 0);
});
