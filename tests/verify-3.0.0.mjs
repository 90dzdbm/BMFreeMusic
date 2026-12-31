import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { legacyFixture } from './fixtures-v3.mjs';
import { readQueue } from '../src/js/core/storage/queue.js';
import { createPlaybackSession } from '../src/js/core/player/session.js';
import { precheckMode, precheckPolicy } from '../src/js/core/precheck-policy.js';
import { currentLyricLine, lyricClock, parseLyricTimeline } from '../src/js/core/lyrics/timeline.js';
import { makeBackupDocument, readBackupDocument } from '../src/js/core/storage/backup.js';
import { createSharedRequests } from '../src/js/core/shared-requests.js';

const read = (name) => readFile(new URL('../' + name, import.meta.url), 'utf8');

test('仅设置页显示赞助入口', async () => {
  const views = await readdir(new URL('../src/js/views/', import.meta.url));
  const links = [];
  for (const name of views) {
    const source = await read('src/js/views/' + name);
    if (source.includes('href="#/sponsor"')) links.push(name);
  }
  assert.deepEqual(links, ['settings.js']);
  assert.doesNotMatch(await read('src/js/views/discover.js'), /sponsorTimer|sponsor-entry/);
  assert.doesNotMatch(await read('index.html'), /#\/sponsor/);
});

test('赞助页合计平台搜索音源和洛雪解析链路', async () => {
  const { render } = await import('../src/js/views/sponsor.js');
  const root = { querySelector: () => null, querySelectorAll: () => [] };
  globalThis.window = { BMFMAndroid: {} };
  try {
    await render(root);
    assert.match(root.innerHTML, /class="sponsor-fact__num">28</);
    globalThis.window = { bmfmDesktop: {} };
    await render(root);
    assert.match(root.innerHTML, /class="sponsor-fact__num">25</);
  } finally {
    delete globalThis.window;
  }
});
test('旧队列重复曲目保留独立 ID，修正索引且可重复迁移', () => {
  const old = legacyFixture();
  const migrated = readQueue(old);
  assert.equal(migrated.queueIndex, 2);
  assert.equal(migrated.queue[0].key, migrated.queue[2].key);
  assert.notEqual(migrated.queueEntryIds[0], migrated.queueEntryIds[2]);
  assert.deepEqual(readQueue(migrated), migrated);
  assert.equal(readQueue({ queue: [null, ...old.queue], queueIndex: 3 }).queueIndex, 2);
  assert.equal(readQueue({ queue: [], queueIndex: 44 }).queueIndex, -1);
});

test('备份保留曲库和导入歌词，移除凭据、配对材料和试听缓存', () => {
  const state = legacyFixture(4);
  state.accounts = { fixture: { cookie: 'fixture' } };
  state.settings = { pairing: ['fixture'], importedLyrics: { fixture: '[00:01]Synthetic' } };
  state.queue[0].extra = { preResolved: { url: 'https://fixture.invalid/preview' }, title: 'Fixture' };
  const document = makeBackupDocument(state);
  const loaded = readBackupDocument(document);
  assert.equal(loaded.queue[0].extra.title, 'Fixture');
  assert.equal(loaded.settings.importedLyrics.fixture, '[00:01]Synthetic');
  assert.ok(!('accounts' in loaded) && !('pairing' in loaded.settings) && !('preResolved' in loaded.queue[0].extra));
  assert.ok(state.accounts.fixture.cookie);
  assert.throws(() => readBackupDocument({ ...document, backupSchemaVersion: 999 }), { code: 'UNKNOWN_BACKUP_SCHEMA' });
});

test('预检继承旧设置，省流量、后台和未知 Wi-Fi 正确限制自动任务', () => {
  assert.equal(precheckMode({ precheckEnabled: false }), 'off');
  assert.equal(precheckMode({ precheckEnabled: true }), 'smart');
  assert.equal(precheckPolicy({ precheckMode: 'wifi' }).enabled, false);
  assert.deepEqual(precheckPolicy({ precheckMode: 'wifi' }, { wifi: true }), {
    enabled: true, all: false, concurrency: 3,
  });
  assert.equal(precheckPolicy({ precheckMode: 'all' }, { hidden: true }).enabled, false);
  assert.equal(precheckPolicy({ precheckMode: 'all' }, { connection: { saveData: true } }).enabled, false);
  assert.equal(precheckPolicy({ precheckMode: 'off', precheckSaveData: true }, { manual: true }).enabled, true);
});

test('共享请求取消单个订阅时保留上游，最后一个订阅取消时中止上游', async () => {
  const request = createSharedRequests();
  const first = new AbortController();
  const last = new AbortController();
  let calls = 0;
  let upstream;
  let finish;
  const start = (signal) => {
    calls++;
    upstream = signal;
    return new Promise((resolve) => { finish = resolve; });
  };
  const ignored = request('fixture', start, first.signal);
  const retained = request('fixture', start, last.signal);
  await Promise.resolve();
  first.abort();
  await assert.rejects(ignored, { name: 'AbortError' });
  assert.equal(upstream.aborted, false);
  finish(['fixture']);
  assert.deepEqual(await retained, ['fixture']);
  assert.equal(calls, 1);
  const remaining = request('fixture', start, last.signal);
  await Promise.resolve();
  last.abort();
  await assert.rejects(remaining, { name: 'AbortError' });
  assert.equal(upstream.aborted, true);
  assert.deepEqual(await request('fixture', () => []), []);
});

test('增强 LRC 与 YRC 按实际字词时间生成时间轴，正偏移使高亮延后', () => {
  const lines = parseLyricTimeline([
    '[12300,600](12300,200,0)Synthetic(12500,400,0) line',
    '[00:10.00]<00:10.00>Fixture <00:10.50>words',
    '[00:10.00]duplicate',
    '[00:72.00]invalid',
    '[00:16.00]Plain row',
  ].join('\n'));
  assert.deepEqual(lines.map((line) => line.startMs), [10000, 12300, 16000]);
  assert.deepEqual(lines[0].words.map((word) => [word.startMs, word.endMs]), [[10000, 10500], [10500, 12300]]);
  assert.deepEqual(lines[1].words.map((word) => word.text), ['Synthetic', ' line']);
  assert.deepEqual(lines[2].words, []);
  assert.equal(lines[2].endMs, null);
  assert.equal(currentLyricLine(lines, lyricClock(10499, 500)), -1);
  assert.equal(currentLyricLine(lines, lyricClock(10500, 500)), 0);
  assert.equal(currentLyricLine(lines, lyricClock(16501, 500)), 2);
  assert.equal(currentLyricLine(lines, lyricClock(10000, 0)), 0);
});

test('过期命令拒绝，重复切歌一次，销毁释放订阅', async () => {
  const state = readQueue(legacyFixture());
  const engine = { state: 'paused', audio: { currentTime: 2, duration: NaN }, playbackIntent: 'pause' };
  const listeners = new Map();
  const on = (event, fn) => {
    listeners.set(event, fn);
    return () => listeners.delete(event);
  };
  engine.on = on;
  engine.next = () => {
    state.queueIndex++;
    listeners.get('queueindex')();
  };
  const playback = createPlaybackSession(engine, { state, on }, () => 42);
  const initial = playback.getSnapshot();
  assert.equal(initial.positionMs, 2000);
  assert.equal(initial.durationMs, null);
  const states = [];
  playback.subscribe((snapshot) => states.push(snapshot));
  const cmd = { type: 'next', commandId: 'next1', sessionId: initial.sessionId, entryId: initial.entryId };
  assert.equal((await playback.dispatch({ ...cmd, sessionId: 'other' })).accepted, false);
  await Promise.all([playback.dispatch(cmd), playback.dispatch(cmd)]);
  assert.equal(state.queueIndex, 3);
  assert.equal(states.length, 2);
  assert.equal((await playback.dispatch({ ...cmd, commandId: 'stale' })).accepted, false);
  playback.dispose();
  assert.equal(listeners.size, 0);
});

test('保存配额失败保留 100 条历史和收藏，允许重试', async () => {
  const saved = new Map();
  globalThis.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: () => { throw new Error('QuotaExceededError'); },
  };
  const { Store } = await import('../src/js/core/store.js');
  const store = new Store();
  Object.assign(store.state, legacyFixture());
  assert.equal((await store.flush()).status, 'failed');
  assert.equal(store.dirty, true);
  assert.equal(store.state.recent.length, 100);
  assert.equal(store.state.liked.length, 1000);
  localStorage.setItem = (key, value) => saved.set(key, value);
  assert.equal((await store.flush()).status, 'saved');
  assert.equal(store.dirty, false);
  assert.equal(new Store().state.recent.length, 100);
});

test('启动脚本等待桥接，兼容资源错误时提供诊断且不循环回退', async () => {
  const code = await read('src/js/boot.js');
  const nodes = new Map();
  const window = { location: { search: '?host=android&compat=1', pathname: '/index.html', hash: '' }, addEventListener() {} };
  const timers = [];
  let entry;
  const document = {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, { hidden: true, focus() {} });
      return nodes.get(id);
    },
    createElement: () => ({}),
    head: { appendChild(node) { entry = node; } },
  };
  runInNewContext(code, {
    window, document, setTimeout(fn, ms) { timers.push({ fn, ms }); }, clearTimeout() {},
  });
  assert.equal(entry, undefined);
  window.BMFMAndroid = { bootDiagnostics: () => JSON.stringify({ version: '3.0.0', android: '29', account: 'secret' }) };
  timers.find(({ ms }) => ms === 50).fn();
  assert.equal(entry.src, './compat.js');
  entry.onerror();
  assert.equal(nodes.get('startupActions').hidden, false);
  nodes.get('startupReport').onclick();
  const report = JSON.parse(nodes.get('startupDetails').value);
  assert.equal(report.code, 'ENTRY_UNAVAILABLE');
  assert.equal(report.android, '29');
  assert.ok(!('account' in report));
});

test('遥控按稳定条目选曲，迟到命令拒绝，队列快照不带路径或凭据', async () => {
  const state = readQueue(legacyFixture());
  state.queue[0] = { ...state.queue[0], extra: { path: 'private-file', token: 'private-token' } };
  const listeners = new Map();
  const on = (event, fn) => { listeners.set(event, fn); return () => listeners.delete(event); };
  const engine = {
    state: 'paused', audio: { currentTime: 0 }, playbackIntent: 'pause', on,
    current: state.queue[state.queueIndex],
    jumpTo(index) {
      state.queueIndex = index;
      engine.current = state.queue[index];
      listeners.get('queueindex')();
    },
    next() { throw new Error('stale command must not run'); },
  };
  const session = createPlaybackSession(engine, { state, on });
  const before = session.getRemoteSnapshot();
  const common = {
    sessionId: before.sessionId, entryId: before.entryId, expectedRevision: before.revision,
  };
  const [selected, expired] = await Promise.all([
    session.dispatchRemote({ ...common, type: 'select', commandId: 'select-a',
      targetEntryId: state.queueEntryIds[0], targetQueueRevision: before.queueRevision }),
    session.dispatchRemote({ ...common, type: 'next', commandId: 'stale-next' }),
  ]);
  assert.equal(selected.accepted, true);
  assert.equal(expired.accepted, false);
  assert.equal(selected.snapshot.current.entryId, state.queueEntryIds[0]);
  assert.doesNotMatch(JSON.stringify(selected.snapshot), /private-(file|token)/);
  assert.equal((await session.dispatchRemote({
    ...common, type: 'load', commandId: 'arbitrary-load',
  })).accepted, false);
  session.dispose();
});

test('遥控队列分页保留重复歌曲的条目 ID，队列异动后拒绝旧页选择', async () => {
  const queue = Array.from({ length: 101 }, () => ({ name: 'A', key: 'same' }));
  const state = readQueue({ queue, queueIndex: 0 });
  const listeners = new Map();
  const on = (event, fn) => { listeners.set(event, fn); return () => listeners.delete(event); };
  let jumped = false;
  const engine = { on, state: 'paused', audio: { currentTime: 0 }, jumpTo: () => { jumped = true; } };
  const session = createPlaybackSession(engine, { state, on });
  const first = session.getRemoteSnapshot();
  const second = session.getRemoteSnapshot(first.nextOffset);
  const last = session.getRemoteSnapshot(second.nextOffset);
  assert.deepEqual([first.queue.length, second.queue.length, last.queue.length], [50, 50, 1]);
  assert.equal(last.nextOffset, null);
  assert.notEqual(first.queue[0].entryId, second.queue[0].entryId);
  state.queue.splice(50, 1);
  state.queueEntryIds.splice(50, 1);
  listeners.get('queue')();
  const updated = session.getSnapshot();
  const response = await session.dispatchRemote({
    type: 'select', sessionId: updated.sessionId, expectedRevision: updated.revision,
    entryId: updated.entryId, commandId: 'page-select', targetEntryId: second.queue[1].entryId,
    targetQueueRevision: second.queueRevision,
  });
  assert.equal(response.accepted, false);
  assert.equal(jumped, false);
  session.dispose();
});

test('接力只在接收方就绪后暂停，重复确认复用最后进度并保留队列条目', async () => {
  const { createHandoffSource } = await import('../src/js/core/sync/handoff.js');
  const queue = [
    { source: 'qq', id: '42', extra: { cookie: 'private' } },
    { source: 'qq', id: '42' },
    { source: 'local', id: 'device-path', extra: { androidUri: 'content://private' } },
  ];
  const queueEntryIds = ['first', 'second', 'local'];
  let time = 5;
  let pauses = 0;
  let session = { sessionId: 'source', queueRevision: 2, entryId: 'second', positionMs: 155000, intent: 'play' };
  const source = createHandoffSource({ now: () => time, snapshot: () => session, pause: () => {
    pauses++;
    session = { ...session, positionMs: 155400, intent: 'pause' };
  } });
  const input = { session, queue, queueEntryIds, settings: { repeat: 'all', playbackRate: 1.5 } };
  const offer = source.offer(input);
  assert.equal(pauses, 0);
  assert.deepEqual(offer.queue.map(({ entryId }) => entryId), queueEntryIds);
  assert.doesNotMatch(JSON.stringify(offer), /private|device-path/);
  assert.deepEqual(offer.queue[2].track, { source: 'local', unavailable: true });
  const both = await Promise.all([source.ready(offer.transferId), source.ready(offer.transferId)]);
  assert.equal(pauses, 1);
  assert.deepEqual(both[0], both[1]);
  assert.equal(both[0].positionMs, 155400);
  assert.equal(source.finish(offer.transferId), true);
  assert.equal(source.finish(offer.transferId), true);
  const expired = source.offer({ ...input, session });
  time = expired.expiresAt;
  await assert.rejects(source.ready(expired.transferId), /EXPIRED/);
  assert.equal(pauses, 1);
});

test('接收设备缺曲时不暂停源端，确认断线后只重试确认而不重复播放', async () => {
  const { createHandoffOffer, createHandoffReceiver } = await import('../src/js/core/sync/handoff.js');
  const offer = createHandoffOffer({
    session: { entryId: 'one', sessionId: 'source', queueRevision: 1, positionMs: 155000, intent: 'play' },
    queue: [{ source: 'qq', id: '42' }], queueEntryIds: ['one'], settings: {},
  }, 1);
  let pauses = 0;
  let starts = 0;
  let confirms = 0;
  const ready = async (transferId) => {
    pauses++;
    return { transferId, positionMs: 155400, intent: 'play' };
  };
  const missing = createHandoffReceiver({
    now: () => 1, prepare: async () => null, ready, start: () => false, finish: () => false,
  });
  await assert.rejects(missing.accept(offer), /TARGET_UNAVAILABLE/);
  assert.equal(pauses, 0);

  const receiver = createHandoffReceiver({
    now: () => 1, prepare: async (input) => input.queue, ready,
    start: async (queue, final) => {
      starts++;
      assert.equal(queue[0].entryId, 'one');
      assert.equal(final.positionMs, 155400);
      return true;
    },
    finish: async () => ++confirms > 1,
  });
  const first = receiver.accept(offer);
  assert.equal(first, receiver.accept(offer));
  await assert.rejects(first, /CONFIRMATION_PENDING/);
  const done = await receiver.retryConfirmation();
  assert.equal(done.positionMs, 155400);
  assert.deepEqual(await receiver.accept(offer), done);
  assert.deepEqual([pauses, starts, confirms], [1, 1, 2]);
});

test('反向接力要求电脑确认，绑定配对设备，重复提交只在电脑起播一次', async () => {
  const { createHandoffMailbox, createHandoffOffer } = await import('../src/js/core/sync/handoff.js');
  const offer = createHandoffOffer({
    session: { entryId: 'A', sessionId: 'phone', queueRevision: 4, positionMs: 155000, intent: 'play' },
    queue: [{ source: 'qq', id: '1' }], queueEntryIds: ['A'], settings: {},
  }, 100);
  let preparations = 0;
  let starts = 0;
  const mailbox = createHandoffMailbox({
    now: () => 100,
    prepare: async () => { preparations++; return 'ready-media'; },
    start: async (staged, final) => {
      assert.equal(staged, 'ready-media');
      assert.equal(final.positionMs, 155680);
      starts++;
      return true;
    },
  });
  const final = { transferId: offer.transferId, positionMs: 155680, intent: 'play' };
  assert.equal(mailbox.submit('phone', offer), true);
  assert.equal(preparations, 0);
  assert.equal((await mailbox.commit('phone', final)).phase, 'unavailable');
  assert.equal(await mailbox.accept(offer.transferId), true);
  assert.equal(mailbox.state('phone', offer.transferId).phase, 'ready');
  assert.equal((await mailbox.commit('other-phone', final)).phase, 'unknown');
  const result = await Promise.all([mailbox.commit('phone', final), mailbox.commit('phone', final)]);
  assert.deepEqual(result, [{ phase: 'completed' }, { phase: 'completed' }]);
  assert.equal(starts, 1);
});

test('接力匹配全部本地条目，同一文件只计算一次指纹', async () => {
  const { identifyHandoffQueue, matchLocalReferences } = await import('../src/js/core/sync/local-identity.js');
  const a = 'sha256:' + 'a'.repeat(64);
  const b = 'sha256:' + 'b'.repeat(64);
  const calls = [];
  globalThis.window = { bmfmDesktop: { localContentId: async (id) => {
    calls.push(id);
    return id.endsWith('b') ? b : a;
  } } };
  try {
    const track = (id) => ({ source: 'local', id, extra: { localFileId: id } });
    const queue = [track('source-a'), track('source-b'), track('source-a')];
    const identified = await identifyHandoffQueue(queue, 1);
    assert.deepEqual(calls, ['source-b', 'source-a']);
    assert.deepEqual(identified.map(({ extra }) => extra.contentId), [a, b, a]);
    assert.equal(queue[0].extra.contentId, undefined);
    calls.length = 0;
    const entries = identified.map(({ extra }) => ({ track: { source: 'local', contentId: extra.contentId } }));
    const matched = await matchLocalReferences(entries, [track('target-a'), track('target-b')], 1);
    assert.deepEqual(calls, ['target-a', 'target-b']);
    assert.deepEqual([0, 1, 2].map((index) => matched.get(index).id), ['target-a', 'target-b', 'target-a']);
  } finally { delete globalThis.window; }
});

test('Android 原生预装队列不重复提交相同内容，清空时发送空队列', async () => {
  const { AndroidAudio } = await import('../src/js/platform/android-audio.js');
  const before = globalThis.document;
  globalThis.document = { createElement: () => new EventTarget() };
  try {
    const commands = [];
    const audio = new AndroidAudio({ nativeAudioCommand: (raw) => commands.push(JSON.parse(raw)) },
      { id: 'current', entryId: 'current-entry', revision: 1 });
    const tracks = [{
      entryId: 'duplicate-a',
      track: { name: 'Same file', key: 'same', extra: { androidUri: 'content://example/a' } },
    }, {
      entryId: 'duplicate-b',
      track: { name: 'Same file', key: 'same', extra: { androidUri: 'content://example/a' } },
    }];
    audio.setUpcoming(tracks);
    audio.setUpcoming([...tracks]);
    audio.setUpcoming([]);
    assert.equal(commands.length, 2);
    assert.deepEqual(commands[0].tracks.map(({ entryId }) => entryId), ['duplicate-a', 'duplicate-b']);
    assert.deepEqual(commands[1].tracks, []);
    assert.ok(commands[1].commandSequence > commands[0].commandSequence);
  } finally {
    if (before === undefined) delete globalThis.document;
    else globalThis.document = before;
  }
});

test('点播复用预检正在解析的原始地址，取消预检不打断点播', async () => {
  const { SOURCE_IMPL, resolveTrack } = await import('../src/js/api/sources.js');
  const { precheckTrack } = await import('../src/js/core/precheck.js');
  const source = SOURCE_IMPL.netease;
  const previous = source.resolve;
  const previousFetch = globalThis.fetch;
  const signal = new AbortController();
  let release;
  let sharedSignal;
  let calls = 0;
  const track = { source: 'netease', key: 'netease:shared-direct-fixture', id: 'shared-direct-fixture' };
  source.resolve = (_, options) => {
    calls++;
    sharedSignal = options.signal;
    return new Promise((resolve) => { release = resolve; });
  };
  globalThis.fetch = async () => new Response(Uint8Array.of(1, 2), {
    status: 206, headers: { 'content-type': 'audio/wav' },
  });
  try {
    const precheck = precheckTrack(track, { metadataOnly: true, signal: signal.signal });
    await Promise.resolve();
    const playback = resolveTrack({ ...track }, { allowFallback: false });
    await Promise.resolve();
    signal.abort();
    assert.equal(sharedSignal.aborted, false);
    release({ url: '/synthetic-audio' });
    assert.equal((await playback).url, '/synthetic-audio');
    assert.equal(calls, 1);
    await precheck;
  } finally {
    release?.(null);
    source.resolve = previous;
    globalThis.fetch = previousFetch;
  }
});

test('同顺序洛雪自动解析共享请求，取消一方保留另一方', async () => {
  const { resolveByAnyEnabledLx } = await import('../src/js/api/lx.js');
  const previousFetch = globalThis.fetch;
  const precheck = new AbortController();
  let reply;
  let calls = 0;
  globalThis.fetch = () => {
    calls++;
    return new Promise((resolve) => { reply = resolve; });
  };
  const track = { source: 'qq', id: 'synthetic-shared-queue-fixture', name: 'Synthetic fixture' };
  try {
    const background = resolveByAnyEnabledLx(track, ['grass'], { signal: precheck.signal });
    const foreground = resolveByAnyEnabledLx({ ...track }, ['grass']);
    await Promise.resolve();
    precheck.abort();
    await assert.rejects(background, { name: 'AbortError' });
    assert.equal(calls, 1);
    reply(new Response(JSON.stringify({ code: 0, data: { music: 'https://example.invalid/test.wav' } })));
    const result = await foreground;
    assert.equal(result.lxId, 'grass');
    assert.equal(result.via, 'tx-yf');
    assert.equal(result.rawUrl, 'https://example.invalid/test.wav');
    assert.equal(calls, 1);
  } finally {
    reply?.(new Response('{}'));
    globalThis.fetch = previousFetch;
  }
});

test('ReplayGain limits predicted peaks and preserves volume without complete metadata', async () => {
  const { effectiveVolume } = await import('../src/js/core/player/volume.js');
  const limited = effectiveVolume(1, { trackGainDb: 12, trackPeak: 1.25 });
  assert.equal(limited, 0.8);
  assert.equal(limited * 1.25, 1);
  assert.equal(effectiveVolume(0.7, { trackGainDb: 12 }), 0.7);
  assert.equal(effectiveVolume(0.7, { trackGainDb: 12, trackPeak: 0 }), 0.7);
  assert.equal(effectiveVolume(0, { trackGainDb: 12, trackPeak: 1.25 }), 0);
});

test('取消最后一个洛雪预检时终止正在进行的网关请求', async (t) => {
  const { resolveByAnyEnabledLx } = await import('../src/js/api/lx.js');
  const controller = new AbortController();
  let notifyStarted;
  const started = new Promise((resolve) => { notifyStarted = resolve; });
  let calls = 0;
  const upstream = t.mock.method(globalThis, 'fetch', (_url, { signal }) => {
    calls++;
    notifyStarted(signal);
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
    });
  });
  t.after(() => upstream.mock.restore());
  const track = { source: 'qq', id: 'synthetic-cancellation-fixture', name: 'Synthetic fixture' };
  const request = resolveByAnyEnabledLx(track, ['grass'], { signal: controller.signal });
  const signal = await started;
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(signal.aborted, true);
  assert.equal(calls, 1);
});

test('Android 原生预装在列表循环时跨过队尾，遇到不可预装曲目即停止', async () => {
  const { nativeUpcomingEntries } = await import('../src/js/platform/android-audio.js');
  const track = { source: 'local', extra: { androidUri: 'content://fixture/a' } };
  const state = { queue: [track, track, track], queueEntryIds: ['a', 'b', 'c'], settings: { repeat: 'all' } };
  const ids = (entryId) => nativeUpcomingEntries(state, entryId).map((entry) => entry.entryId);
  assert.deepEqual(ids('c'), ['a', 'b']);
  assert.deepEqual(ids('b'), ['c', 'a']);
  state.queue[0] = { ...track, missing: true };
  assert.deepEqual(ids('b'), ['c']);
  state.settings.repeat = 'off';
  assert.deepEqual(ids('c'), []);
  state.settings.repeat = 'all';
  state.settings.shuffle = true;
  assert.deepEqual(ids('b'), []);
});

test('交叉淡化取消时终止解析并丢弃迟到地址', async () => {
  const { createCrossfade } = await import('../src/js/core/player/crossfade.js');
  let resolveAddress;
  let aborted = false;
  let restored = 0;
  let loads = 0;
  const incoming = {
    readyState: 0,
    pause() {},
    removeAttribute(name) { delete this[name]; },
    load() { loads++; },
  };
  const fade = createCrossfade({
    prepare: (_track, signal) => new Promise((resolve) => {
      resolveAddress = resolve;
      signal.addEventListener('abort', () => { aborted = true; });
    }),
    createAudio: () => incoming,
    restore: () => { restored++; },
    complete() { assert.fail('取消后不得切换条目'); },
    applyGains() { assert.fail('取消后不得更改增益'); },
  });
  fade.update({ audio: { duration: 6, currentTime: 1, playbackRate: 1 }, track: {},
    entryId: 'next', seconds: 3, valid: () => true });
  await Promise.resolve();
  fade.cancel();
  resolveAddress('fixture://late-audio');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(aborted, true);
  assert.equal(incoming.src, undefined);
  assert.equal(restored, 1);
  assert.equal(loads, 1);
});

test('双端主入口加载失败保留页面路由，兼容入口失败时可重试', async () => {
  const code = await read('src/js/boot.js');
  function start(search) {
    const nodes = new Map();
    const entries = [];
    const navigations = [];
    const window = {
      location: { search, pathname: '/index.html', hash: '#/settings', replace: (url) => navigations.push(url) },
      BMFMAndroid: {}, fetch() {}, Promise, addEventListener() {},
    };
    const document = {
      getElementById(id) {
        if (!nodes.has(id)) nodes.set(id, { hidden: true, getAttribute: () => './src/js/app.js' });
        return nodes.get(id);
      },
      createElement: () => ({ noModule: false }),
      head: { appendChild: (entry) => entries.push(entry) },
    };
    runInNewContext(code, { window, document, setTimeout: () => 1, clearTimeout() {} });
    return { entries, navigations, nodes };
  }
  const normal = start('?host=android');
  assert.equal(normal.entries[0].src, './src/js/app.js');
  normal.entries[0].onerror();
  normal.entries[0].onerror();
  assert.deepEqual(normal.navigations, ['/index.html?host=android&compat=1#/settings']);

  const fallback = start('?host=android&compat=1');
  assert.equal(fallback.entries[0].src, './compat.js');
  fallback.entries[0].onerror();
  assert.deepEqual(fallback.navigations, []);
  assert.equal(fallback.nodes.get('startupActions').hidden, false);
  fallback.nodes.get('startupRetry').onclick();
  assert.deepEqual(fallback.navigations, normal.navigations);

  const desktop = start('');
  assert.equal(desktop.entries[0].src, './src/js/app.js');
  desktop.entries[0].onerror();
  assert.deepEqual(desktop.navigations, []);
  assert.equal(desktop.nodes.get('startupActions').hidden, false);
  desktop.nodes.get('startupCompat').onclick();
  assert.deepEqual(desktop.navigations, ['/index.html?compat=1#/settings']);

  const desktopFallback = start('?compat=1');
  assert.equal(desktopFallback.entries[0].src, './compat.js');
  desktopFallback.entries[0].onerror();
  assert.deepEqual(desktopFallback.navigations, []);
  assert.equal(desktopFallback.nodes.get('startupActions').hidden, false);
  desktopFallback.nodes.get('startupRetry').onclick();
  assert.deepEqual(desktopFallback.navigations, desktop.navigations);
});

test('Android 桥接超时停止等待并允许手动进入兼容模式', async () => {
  const code = await read('src/js/boot.js');
  const nodes = new Map();
  const timers = new Map();
  const navigations = [];
  const entries = [];
  let nextTimer = 0;
  const window = {
    location: { search: '?host=android', pathname: '/index.html', hash: '', replace: (url) => navigations.push(url) },
    addEventListener() {},
  };
  const document = {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, { hidden: true, focus() {} });
      return nodes.get(id);
    },
    createElement: () => ({}),
    head: { appendChild: (entry) => entries.push(entry) },
  };
  runInNewContext(code, {
    window, document,
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  const watchdog = [...timers.values()].find(({ ms }) => ms === 8000);
  const bridgePoll = [...timers.values()].find(({ ms }) => ms === 50);
  assert.ok(watchdog && bridgePoll);
  watchdog.fn();
  assert.equal(timers.size, 0);
  assert.equal(nodes.get('startupActions').hidden, false);
  assert.deepEqual(navigations, []);
  nodes.get('startupReport').onclick();
  const report = JSON.parse(nodes.get('startupDetails').value);
  assert.equal(report.code, 'STARTUP_TIMEOUT');
  assert.equal(report.stage, 'bridge-wait');

  window.BMFMAndroid = {};
  bridgePoll.fn();
  assert.deepEqual(entries, []);
  nodes.get('startupCompat').onclick();
  assert.deepEqual(navigations, ['/index.html?host=android&compat=1']);
});

test('两次封面补齐共用同一请求，取消一方仍可补齐另一方', async (t) => {
  const { backfillCovers } = await import('../src/js/core/coverfill.js');
  const cancelled = new AbortController();
  let started;
  const requestStarted = new Promise((resolve) => { started = resolve; });
  let respond;
  const response = new Promise((resolve) => { respond = resolve; });
  const fetch = t.mock.method(globalThis, 'fetch', (_url, options) => {
    started(options.signal);
    return response;
  });
  const track = { source: 'kuwo', name: 'Synthetic Cover Fixture', artist: 'Fixture Artist' };
  const first = { ...track };
  const second = { ...track };
  const one = backfillCovers([first], undefined, { signal: cancelled.signal });
  const two = backfillCovers([second]);
  const upstream = await requestStarted;
  cancelled.abort();
  assert.equal(await one, 0);
  assert.equal(upstream.aborted, false);
  respond(Response.json({ result: { songs: [{
    id: 1, name: track.name, ar: [{ name: track.artist }],
    al: { picUrl: 'https://example.invalid/cover.png' },
  }] } }));
  assert.equal(await two, 1);
  assert.equal(first.cover, undefined);
  assert.match(second.cover, /cover\.png/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('封面补齐的最后一个订阅取消后中止请求，随后可重新查询', async (t) => {
  const { backfillCovers } = await import('../src/js/core/coverfill.js');
  const controller = new AbortController();
  let notify;
  const started = new Promise((resolve) => { notify = resolve; });
  const song = { source: 'kuwo', name: 'Retry Cover Fixture', artist: 'Fixture Artist' };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => {
    if (++calls > 1) return Promise.resolve(Response.json({ result: { songs: [{
      id: 2, name: song.name, ar: [{ name: song.artist }],
      al: { picUrl: 'https://example.invalid/retry.png' },
    }] } }));
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
      notify(signal);
    });
  });
  const first = backfillCovers([song], undefined, { signal: controller.signal });
  const signal = await started;
  controller.abort();
  assert.equal(await first, 0);
  assert.equal(signal.aborted, true);
  assert.equal(song.cover, undefined);
  assert.equal(await backfillCovers([song]), 1);
  assert.match(song.cover, /retry\.png/);
  assert.equal(calls, 2);
});

test('自动预检原源失败后立即检测备用源，点播直接复用通过的地址', async (t) => {
  const { store } = await import('../src/js/core/store.js');
  const { precheckBatch } = await import('../src/js/core/precheck.js');
  const { SOURCE_IMPL, resolveTrack } = await import('../src/js/api/sources.js');
  const original = store.state.settings;
  store.state.settings = { ...original, enabledSources: ['netease', 'qq'], lxEnabled: false };
  t.after(() => { store.state.settings = original; });
  const base = { name: 'Synthetic fallback fixture', artist: 'Fixture', duration: 180000 };
  const primary = { ...base, source: 'netease', id: 'autofail', key: 'netease:autofail' };
  const candidate = { ...base, source: 'qq', id: 'autopass', key: 'qq:autopass' };
  t.mock.method(SOURCE_IMPL.netease, 'resolve', async () => ({ url: 'https://example.invalid/unavailable' }));
  const search = t.mock.method(SOURCE_IMPL.qq, 'search', async () => [candidate]);
  const resolve = t.mock.method(SOURCE_IMPL.qq, 'resolve', async () => ({ url: 'https://example.invalid/fallback.wav' }));
  const audio = t.mock.method(globalThis, 'fetch', async (url) => url.endsWith('/unavailable')
    ? new Response(null, { status: 403 })
    : new Response(null, { status: 206, headers: { 'content-type': 'audio/wav' } }));
  const result = await precheckBatch([primary]);
  assert.deepEqual(result, { total: 1, done: 1, good: 1, bad: 0, swapped: 1 });
  assert.equal(search.mock.callCount(), 1);
  assert.equal(resolve.mock.callCount(), 1);
  assert.equal(audio.mock.callCount(), 2);
  assert.equal((await resolveTrack(primary)).url, 'https://example.invalid/fallback.wav');
  assert.equal(resolve.mock.callCount(), 1);
  assert.equal(audio.mock.callCount(), 2);
});

test('实际播放记忆优先解析旧音源，旧音源失效后改用原平台', async (t) => {
  const { store } = await import('../src/js/core/store.js');
  const { SOURCE_IMPL, resolveTrack } = await import('../src/js/api/sources.js');
  const { playbackSource, playbackSourceKey } = await import('../src/js/core/player/source-memory.js');
  const original = store.state;
  store.state = { ...original, lastPlaybackSources: {}, settings: {
    ...original.settings, downloads: [], enabledSources: ['netease', 'qq'], lxEnabled: false,
  } };
  t.after(() => { store.state = original; });
  const save = t.mock.method(store, 'save', () => {});
  const metadata = { name: 'Fixture Song', artist: 'Fixture Artist', duration: 180000 };
  const music = { ...metadata, source: 'netease', id: 'remember-one', key: 'netease:remember-one' };
  const alternate = { ...metadata, source: 'qq', id: 'remember-qq', extra: { songmid: 'fixture-mid', token: 'fixture-secret' } };
  const remembered = playbackSource(music, { url: 'https://example.invalid/expired', matched: alternate });
  store.rememberPlaybackSource(music, remembered);
  assert.equal(save.mock.callCount(), 1);
  assert.deepEqual(store.state.lastPlaybackSources[playbackSourceKey(music)].track.extra, { songmid: 'fixture-mid' });
  assert.doesNotMatch(JSON.stringify(store.state.lastPlaybackSources), /expired|fixture-secret/);
  const attempts = [];
  let usable = true;
  t.mock.method(SOURCE_IMPL.qq, 'resolve', async (track) => {
    assert.equal(track.extra.songmid, 'fixture-mid');
    attempts.push('qq');
    if (!usable) throw new Error('Unavailable');
    return { url: 'https://example.invalid/refreshed.wav' };
  });
  t.mock.method(SOURCE_IMPL.netease, 'resolve', async () => {
    attempts.push('netease');
    return { url: 'https://example.invalid/original.wav' };
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 206, headers: { 'content-type': 'audio/wav' } }));
  assert.equal((await resolveTrack(music)).url, 'https://example.invalid/refreshed.wav');
  assert.deepEqual(attempts, ['qq']);
  assert.equal((await resolveTrack(music, { manualSource: true })).url, 'https://example.invalid/original.wav');
  usable = false;
  assert.equal((await resolveTrack(music)).url, 'https://example.invalid/original.wav');
  assert.deepEqual(attempts, ['qq', 'netease', 'qq', 'netease']);
  store.rememberPlaybackSource(music, playbackSource(music, {}));
  assert.equal(store.state.lastPlaybackSources[playbackSourceKey(music)].track.source, 'netease');
});

test('换源优先验证 B 站，拒绝不同歌手、不同版本和时长不符的候选', async (t) => {
  const { store } = await import('../src/js/core/store.js');
  const { SOURCE_IMPL, resolveTrack } = await import('../src/js/api/sources.js');
  const settings = store.state.settings;
  store.state.settings = { ...settings, enabledSources: ['netease', 'qq', 'bilibili'], lxEnabled: false };
  t.after(() => { store.state.settings = settings; });
  const song = { name: 'Source Priority Fixture', artist: 'Fixture Artist', duration: 180000 };
  const track = { ...song, source: 'netease', id: 'priority-original', key: 'netease:priority-original' };
  const video = { ...song, source: 'bilibili', id: 'priority-correct', key: 'bilibili:priority-correct' };
  const attempts = [];
  t.mock.method(SOURCE_IMPL.netease, 'resolve', async () => { throw new Error('Unavailable'); });
  t.mock.method(SOURCE_IMPL.bilibili, 'search', async () => [
    { ...video, id: 'wrong-artist', key: 'wrong-artist', artist: 'Another Artist' },
    { ...video, id: 'wrong-version', key: 'wrong-version', name: song.name + ' (Live)' },
    { ...video, id: 'wrong-length', key: 'wrong-length', duration: 240000 },
    { ...video, id: 'wrong-audio', key: 'wrong-audio' },
    video,
  ]);
  t.mock.method(SOURCE_IMPL.bilibili, 'resolve', async (candidate) => {
    attempts.push(candidate.id);
    return { url: 'https://example.invalid/' + candidate.id };
  });
  const qq = t.mock.method(SOURCE_IMPL.qq, 'search', async () => []);
  t.mock.method(globalThis, 'fetch', async () => new Response(null, {
    status: 206, headers: { 'content-type': 'audio/wav' },
  }));
  const originalAudio = globalThis.Audio;
  globalThis.Audio = class {
    set src(url) {
      this.duration = url.endsWith('/wrong-audio') ? 240 : 180;
      queueMicrotask(() => this.onloadedmetadata?.());
    }
    load() {}
    removeAttribute() {}
  };
  t.after(() => { globalThis.Audio = originalAudio; });
  assert.equal((await resolveTrack(track)).matched.id, video.id);
  assert.deepEqual(attempts, ['wrong-audio', video.id]);
  assert.equal(qq.mock.callCount(), 0);
});
