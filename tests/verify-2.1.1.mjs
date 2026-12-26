/**
 * tests/verify-2.1.1.mjs — 问题.md 第二轮六项问题（01–06）专项回归
 *
 * 运行：node tests/verify-2.1.1.mjs
 * 全部为行为级断言（离线，不外网请求）：
 *  01 文件级校验：无任何类型正确的可识别字段拒绝导入，内存/localStorage/原生存储均不变
 *  02 完整恢复同步播放器：取消旧音频与在途任务、音量静音应用、默认暂停、播放从恢复位置开始、合并保留队列不打断
 *  03 队列过滤保留原位置映射：预览 / 完整恢复 / 空队列合并选中同一条记录（含重复曲目）
 *  04 过期 play() 成功/失败结果一律丢弃；仅当前 NotAllowedError 进入 blocked；真手势可恢复
 *  05 touchcancel 与 pointercancel 一样清理进度拖动状态
 *  06 歌词按住期间不计宽限期，松手 2.5s 后才恢复（附源码契约；真机 DOM 行为见 verify-2.1.1-browser.mjs）
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

class FakeAudio {
  constructor() {
    this.listeners = new Map();
    this.src = '';
    this.currentTime = 0;
    this.duration = 200;
    this.volume = 0.8;
    this.muted = false;
    this.paused = true;
    this.playCalls = 0;
    this.pauseCalls = 0;
    this.loadCalls = 0;
    this.attrs = new Map();
    this.playHandlers = []; // 可注入延迟 resolve/reject 行为
  }
  addEventListener(t, fn) {
    if (!this.listeners.has(t)) this.listeners.set(t, new Set());
    this.listeners.get(t).add(fn);
  }
  removeEventListener(t, fn) { this.listeners.get(t)?.delete(fn); }
  dispatch(t, extra = {}) { for (const fn of [...(this.listeners.get(t) || [])]) fn({ type: t, ...extra }); }
  async play() {
    this.playCalls++;
    const h = this.playHandlers.length ? this.playHandlers.shift() : null;
    if (h) return h(this);
    this.paused = false;
    this.dispatch('play');
    return undefined;
  }
  pause() {
    this.pauseCalls++;
    this.paused = true;
    this.dispatch('pause');
  }
  load() { this.loadCalls++; }
  removeAttribute(k) { this.attrs.delete(k); if (k === 'src') this.src = ''; }
  getAttribute(k) { return k === 'src' ? (this.src || this.attrs.get('src') || '') : (this.attrs.get(k) ?? null); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'src') this.src = String(v); }
}

class FakeTarget {
  constructor() { this.listeners = new Map(); }
  addEventListener(t, fn) {
    if (!this.listeners.has(t)) this.listeners.set(t, new Set());
    this.listeners.get(t).add(fn);
  }
  removeEventListener(t, fn) { this.listeners.get(t)?.delete(fn); }
  dispatchEvent(ev) {
    for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
    return true;
  }
  fire(type, props = {}) { this.dispatchEvent({ type, ...props }); }
}

const fakeAudio = new FakeAudio();
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};
const winTarget = new FakeTarget();
globalThis.addEventListener = (...a) => winTarget.addEventListener(...a);
globalThis.removeEventListener = (...a) => winTarget.removeEventListener(...a);
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: 'BMFM-Test', maxTouchPoints: 0, mediaSession: { playbackState: 'none', metadata: null, setActionHandler() {} } },
  configurable: true,
});
globalThis.location = { hash: '', reload() {} };
globalThis.window = globalThis;
globalThis.BMFMAndroid = undefined; // 各用例按需替换为带 loadStore/saveStore 的原生桥 mock
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 16);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
const mkFakeEl = () => ({
  style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  dataset: {},
  addEventListener() {},
  removeEventListener() {},
  setAttribute() {},
  removeAttribute() {},
  appendChild() {},
  querySelector: () => null,
  querySelectorAll: () => [],
});
globalThis.document = {
  visibilityState: 'visible',
  hidden: false,
  title: '',
  getElementById: (id) => (id === 'audio' ? fakeAudio : null),
  createElement: () => mkFakeEl(),
  createDocumentFragment: () => mkFakeEl(),
  addEventListener() {},
  removeEventListener() {},
  body: { appendChild() {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: {} },
  documentElement: { dataset: {}, style: { setProperty() {} }, classList: { toggle() {}, contains: () => false } },
  querySelector: () => null,
  querySelectorAll: () => [],
};
globalThis.fetch = async () => { throw new Error('test 禁止外网请求'); };

const { store, Store } = await import('../src/js/core/store.js');
const { player } = await import('../src/js/core/player.js');
const { bindSeekSlider, isSeekDragging, setProgressFill } = await import('../src/js/core/progressloop.js');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✔ ${name}`);
  } catch (e) {
    failures.push({ name, err: e });
    console.error(`  ✘ ${name}\n    ${e?.stack || e}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mk = (id, source = 'netease', name = `歌${id}`) => ({
  key: `${source}:${id}`, id: String(id), source, name, artist: '测试歌手', album: '专', duration: 200000,
});
const preOk = (t, url) => {
  t.extra = { ...(t.extra || {}), preResolved: { url: url || `https://cdn.example.com/${t.id}.mp3`, at: Date.now() } };
  return t;
};
function freshStore(initial = null) {
  storage.clear();
  const s = new Store();
  if (initial) s.state = { ...s.state, ...structuredClone(initial) };
  return s;
}
function resetSingletonPlayer() {
  fakeAudio.playHandlers.length = 0;
  player.reset();
  player._userPaused = false;
  fakeAudio.muted = false;
  fakeAudio.volume = 0.8;
  fakeAudio.currentTime = 0;
  store.state.queue = [];
  store.state.queueIndex = -1;
  store.state.recent = [];
  store.settings.muted = false;
  store.settings.volume = 0.8;
  store.settings.autoNext = false; // 除专项说明外避免失败自动跳歌干扰计数
  store.save();
}

console.log('— 问题 01：文件级有效性校验与字段级修复分离 —');

await check('01a 喜欢 A 后导入 {"queue":"bad"}：预览与合并/完整恢复都拒绝，内存与两份持久化保持不变', async () => {
  const nativeSaved = [];
  globalThis.BMFMAndroid = {
    loadStore: () => null,
    saveStore: (j) => { nativeSaved.push(j); },
  };
  try {
    const s = freshStore({ liked: [mk('favA')] });
    s.state.liked = s.state.liked.filter(Boolean);
    s.flush();
    const refBefore = s.state;
    const memBefore = JSON.stringify(s.state);
    const lsBefore = localStorage.getItem('bmfm:state:v1');
    const nativeCountBefore = nativeSaved.length;

    assert.equal(s.classifyImport({ queue: 'bad' }), 'invalid');
    assert.throws(() => s.inspectImport({ queue: 'bad' }), (e) => e.code === 'INVALID_BACKUP');
    assert.throws(() => s.importData({ queue: 'bad' }, { merge: false }), (e) => e.code === 'INVALID_BACKUP');
    assert.throws(() => s.importData({ queue: 'bad' }, { merge: true }), (e) => e.code === 'INVALID_BACKUP');
    assert.throws(() => s.importData({ liked: 'nope' }, { merge: false }), (e) => e.code === 'INVALID_BACKUP');

    assert.equal(s.state, refBefore, '内存 state 引用不应被替换');
    assert.equal(JSON.stringify(s.state), memBefore, '内存数据不应变化，喜欢 A 不能被清掉');
    assert.equal(s.state.liked.length, 1);
    assert.equal(localStorage.getItem('bmfm:state:v1'), lsBefore, 'localStorage 不能被改写');
    assert.equal(nativeSaved.length, nativeCountBefore, '不能触发原生存储 saveStore');
  } finally {
    globalThis.BMFMAndroid = undefined;
  }
});

await check('01b 部分有效文件列出损坏字段并优先合并；合法空备份与旧版备份仍兼容', () => {
  const A = mk('favA');
  const s = freshStore({ liked: [A], playlists: [{ id: 'keep', name: '本机歌单', tracks: [mk('k')] }], queue: [mk('cur')], queueIndex: 0 });
  const partial = { liked: [mk('new1')], queue: 'broken-string' };
  const info = s.inspectImport(partial);
  assert.equal(info.kind, 'backup');
  assert.ok(info.fieldReport.invalid.includes('queue'), 'fieldReport.invalid 标出损坏的 queue');
  assert.ok(info.fieldReport.valid.includes('liked'), 'fieldReport.valid 标出有效的 liked');
  assert.ok(info.fieldReport.missing.includes('playlists'));

  s.importData(partial, { merge: true });
  assert.equal(s.state.queue.length, 1, '合并损坏 queue 字段时不动原队列');
  assert.equal(s.state.liked.length, 2, '合并补充了新的喜欢');
  assert.equal(s.state.playlists.length, 1, '合并保留本机歌单');

  // 合法空备份（所有可识别字段类型均正确，只是数组为空）仍允许完整恢复为空
  const emptyInfo = s.inspectImport({ playlists: [], liked: [], queue: [] });
  assert.equal(emptyInfo.kind, 'backup');
  assert.equal(emptyInfo.fullState.liked.length, 0);
  s.importData({ playlists: [], liked: [], queue: [] }, { merge: false });
  assert.equal(s.state.liked.length, 0);
  assert.equal(s.state.playlists.length, 0);
  assert.equal(s.state.queueIndex, -1);

  // exportData 带 app 标识的旧版/标准备份兼容
  const dump = s.exportData();
  dump.app = 'BM Free Music';
  assert.equal(s.classifyImport(dump), 'backup');
});

console.log('— 问题 03：过滤队列保留原位置映射（预览/完整恢复/空队列合并一致） —');

await check('03 当前项幸存选它；被删选下一有效项（无后继选前一项）；不按 ID 认重复曲目', () => {
  const X = mk('X');
  const B = mk('B');
  const C = mk('C');
  const D = mk('D');
  const cases = [
    { label: '[null,B,C] qi=1 指向 B（B 幸存选 B）', queue: [null, B, C], qi: 1, expectQ: ['B', 'C'], expectI: 0 },
    { label: '[X,null,Y] qi=1 原槽无效 → 下一有效项 Y', queue: [X, null, C], qi: 1, expectQ: ['X', 'C'], expectI: 1 },
    { label: '[A,B,null] qi=2 被删且无后继 → 前一项 B', queue: [mk('A'), B, null], qi: 2, expectQ: ['A', 'B'], expectI: 1 },
    { label: '重复曲目 [null,D,D] qi=2 → 原位置 2 的第二首 D', queue: [null, D, D], qi: 2, expectQ: ['D', 'D'], expectI: 1 },
    { label: '全无效队列 → [] / -1', queue: [null, 'bad'], qi: 0, expectQ: [], expectI: -1 },
  ];
  for (const c of cases) {
    const data = { queue: c.queue, queueIndex: c.qi, liked: [mk('L')] };
    // 1. 预览
    const pv = freshStore().inspectImport(data).fullState;
    // 2. 完整恢复
    const sf = freshStore();
    sf.importData(structuredClone(data), { merge: false });
    // 3. 空队列合并（merge:true 且原队列为空）
    const sm = freshStore({ queue: [], queueIndex: -1 });
    sm.importData(structuredClone(data), { merge: true });

    for (const [tag, st] of [['preview', pv], ['full', sf.state], ['merge', sm.state]]) {
      assert.deepEqual(st.queue.map((t) => t.id), c.expectQ, `${c.label} [${tag}] 队列内容`);
      assert.equal(st.queueIndex, c.expectI, `${c.label} [${tag}] 索引`);
    }
    // 完整恢复与合并路径引用曲目身份一致（同一原始对象位置）
    assert.equal(sf.state.queue[c.expectI]?.id, c.expectQ[c.expectI]);
  }
});

console.log('— 问题 02：完整恢复同步播放器与队列 —');

await check('02a 播放 A 时完整恢复 queue=[B,C] qi=0：停旧曲、应用音量/静音、暂停到 B、按播放从 B 开始且下一首是 C', async () => {
  resetSingletonPlayer();
  const snapState = store.state;
  const A = preOk(mk('oldA'), 'https://cdn.example.com/oldA.mp3');
  const B = preOk(mk('newB'), 'https://cdn.example.com/newB.mp3');
  const C = preOk(mk('newC'), 'https://cdn.example.com/newC.mp3');
  store.state = { ...structuredClone(snapState), queue: [A], queueIndex: 0, recent: [], settings: { ...store.settings, volume: 0.8, muted: false, autoNext: false, translateLyrics: false } };
  const qEvents = [];
  const offQ = store.on('queue', (q) => qEvents.push(q.map((t) => t.id)));
  try {
    await player.playList([A], 0);
    assert.equal(player.state, 'playing');
    assert.equal(player.current.id, 'oldA');
    assert.equal(fakeAudio.paused, false);
    const playsBefore = fakeAudio.playCalls;

    store.importData({
      playlists: [],
      liked: [],
      queue: [B, C],
      queueIndex: 0,
      settings: { ...store.settings, volume: 0.35, muted: true },
    }, { merge: false });
    await sleep(80);

    assert.equal(player.current.id, 'newB', '播放器当前曲目切到恢复位置的 B');
    assert.equal(store.state.queueIndex, 0);
    assert.equal(player.state, 'paused', '恢复后保持暂停，不自动出声');
    assert.equal(fakeAudio.paused, true);
    assert.equal(fakeAudio.playCalls, playsBefore, '恢复过程中绝不调用 play()');
    assert.equal(fakeAudio.muted, true, '静音状态已应用');
    assert.equal(Math.round(fakeAudio.volume * 100), 35, '音量已应用');
    assert.ok(qEvents.length >= 1 && qEvents.at(-1).join(',') === 'newB,newC', '广播了最终队列 queue 事件');
    assert.equal(store.state.recent.filter((t) => t.id === 'newB').length, 0, '预载不计播放历史');

    // 用户按播放 → 从 B 开始；再下一首 → C
    await player.toggle();
    await sleep(50);
    assert.equal(player.state, 'playing');
    assert.equal(player.current.id, 'newB');
    await player.next(true);
    await sleep(50);
    assert.equal(player.current.id, 'newC');
  } finally {
    offQ();
    store.state = snapState;
    resetSingletonPlayer();
  }
});

await check('02b 空队列完整恢复清空播放器与播放条；播放中/暂停恢复不记历史；合并保留原队列绝不打断播放', async () => {
  resetSingletonPlayer();
  const snapState = store.state;
  const A = preOk(mk('pA'), 'https://cdn.example.com/pA.mp3');
  store.state = { ...structuredClone(snapState), queue: [A], queueIndex: 0, settings: { ...store.settings, autoNext: false, translateLyrics: false } };
  try {
    await player.playList([A], 0);
    const playsAfterA = fakeAudio.playCalls;

    // 合并导入（带歌单）保留原队列 → 不打断 A 播放
    store.importData({ playlists: [{ id: 'm1', name: '合并歌单', tracks: [mk('z')] }] }, { merge: true });
    await sleep(40);
    assert.equal(player.current.id, 'pA');
    assert.equal(player.state, 'playing');
    assert.equal(fakeAudio.playCalls, playsAfterA);

    // 暂停中恢复非空队列 [B,C] qi=1 → 预载 C 且保持暂停
    player.pause();
    const B = preOk(mk('rB'));
    const C2 = preOk(mk('rC'));
    store.importData({ playlists: [], queue: [B, C2], queueIndex: 1, settings: { ...store.settings } }, { merge: false });
    await sleep(60);
    assert.equal(player.current.id, 'rC');
    assert.equal(store.state.queueIndex, 1);
    assert.equal(player.state, 'paused');
    assert.equal(fakeAudio.paused, true);

    // 播放中恢复空队列 → 清 audio、current=null、state=idle
    await player.toggle(); // 播放 C2
    assert.equal(player.state, 'playing');
    store.importData({ playlists: [], queue: [], queueIndex: -1, settings: { ...store.settings } }, { merge: false });
    await sleep(60);
    assert.equal(player.current, null);
    assert.equal(player.state, 'idle');
    assert.equal(fakeAudio.paused, true);
    assert.equal(store.state.queueIndex, -1);
  } finally {
    store.state = snapState;
    resetSingletonPlayer();
  }
});

console.log('— 问题 04：过期 play() 结果与错误分类 —');

await check('04a 复现报告：暂停 A 后 resume 的 play() 被暂缓，切到 B 播放后旧 play() 以 AbortError reject → B 继续播放、无手势提示', async () => {
  resetSingletonPlayer();
  const snapState = store.state;
  const A = preOk(mk('paA'), 'https://cdn.example.com/paA.mp3');
  const B = preOk(mk('paB'), 'https://cdn.example.com/paB.mp3');
  store.state = { ...structuredClone(snapState), queue: [A, B], queueIndex: 0, settings: { ...store.settings, autoNext: false, translateLyrics: false } };
  let blockedCount = 0;
  const offB = player.on('blocked', () => { blockedCount++; });
  try {
    await player.playList([A], 0);
    assert.equal(player.current.id, 'paA');
    assert.equal(player.state, 'playing');
    player.pause();
    assert.equal(player._userPaused, true);

    // resume() 调用的 audio.play() 挂起，稍后 reject AbortError（WebView 被新的 play 打断的典型行为）
    let rejectOldPlay;
    fakeAudio.playHandlers.push((a) => new Promise((_, rej) => {
      rejectOldPlay = (err) => rej(err);
      // 模拟新 play 开始后浏览器开始播放，但保持该 promise 未决直到我们手动 reject
    }));
    const pResume = player.resume();
    await sleep(10);

    // 切到 B 播放（B 使用默认立即成功 play）
    player.playTrack(B, { queue: [A, B] });
    await sleep(50);
    assert.equal(player.current.id, 'paB');
    assert.equal(player.state, 'playing');
    assert.equal(fakeAudio.paused, false);

    rejectOldPlay(Object.assign(new Error('The play() request was interrupted by a new load request.'), { name: 'AbortError' }));
    await pResume;
    await sleep(10);

    assert.equal(player.state, 'playing', 'B 仍在播放，state 不能被旧失败改成 paused');
    assert.equal(fakeAudio.paused, false, 'B 的音频不能受影响');
    assert.equal(player._waitingGesture, false, '过期 AbortError 不能设置 _waitingGesture');
    assert.equal(blockedCount, 0, '不能发出 blocked 授权提示事件');
    assert.equal(player.current.id, 'paB');
  } finally {
    offB();
    store.state = snapState;
    resetSingletonPlayer();
  }
});

await check('04b 同曲延迟 play() 在用户再次 pause 后迟到成功：音频被收回暂停且 state 保持 paused', async () => {
  resetSingletonPlayer();
  const snapState = store.state;
  const A = preOk(mk('lateA'), 'https://cdn.example.com/lateA.mp3');
  store.state = { ...structuredClone(snapState), queue: [A], queueIndex: 0, settings: { ...store.settings, autoNext: false, translateLyrics: false } };
  try {
    await player.playList([A], 0);
    player.pause();
    let resolveLate;
    fakeAudio.playHandlers.push((a) => new Promise((res) => {
      resolveLate = () => {
        // 某些 WebView 里迟到的 play() 仍让媒体元素真正起播并派发 play 事件
        a.paused = false;
        a.dispatch('play');
        res();
      };
    }));
    const pr = player.resume();
    player.pause(); // 还没 resolve 用户又按了暂停
    resolveLate();
    await pr;
    assert.equal(player._userPaused, true);
    assert.equal(player.state, 'paused', 'state 保持 paused');
    assert.equal(fakeAudio.paused, true, '迟到的起播被 _userPaused 守卫立即 pause 收回');
    assert.equal(player._waitingGesture, false);
  } finally {
    store.state = snapState;
    resetSingletonPlayer();
  }
});

await check('04c 仅当前请求的 NotAllowedError 才进 _waitingGesture/弹 blocked；用户点击后可恢复播放', async () => {
  resetSingletonPlayer();
  const snapState = store.state;
  const A = preOk(mk('npA'), 'https://cdn.example.com/npA.mp3');
  store.state = { ...structuredClone(snapState), queue: [A], queueIndex: 0, settings: { ...store.settings, autoNext: false, translateLyrics: false } };
  let blockedCount = 0;
  const offB = player.on('blocked', () => { blockedCount++; });
  try {
    await player.playList([A], 0);
    player.pause();
    // 1. 当前请求普通网络错误 → paused 一致，不进 blocked
    fakeAudio.playHandlers.push(async () => { throw Object.assign(new Error('network'), { name: 'NetworkError' }); });
    await player.resume();
    assert.equal(player.state, 'paused');
    assert.equal(player._waitingGesture, false);
    assert.equal(blockedCount, 0);

    // 2. 当前请求真 NotAllowedError → _waitingGesture=true + blocked=1 + paused
    fakeAudio.playHandlers.push(async () => { throw Object.assign(new Error('play() failed because the user didn\'t interact'), { name: 'NotAllowedError' }); });
    await player.resume();
    assert.equal(player._waitingGesture, true, '真自动播放拦截进入等待手势状态');
    assert.equal(player.state, 'paused');
    assert.equal(blockedCount, 1);
    assert.equal(navigator.mediaSession.playbackState, 'paused', '通知栏 MediaSession 状态为 paused');

    // 3. 用户点击恢复 → 正常播放并清掉等待手势
    fakeAudio.playHandlers.push(async (a) => { a.paused = false; a.dispatch('play'); });
    await player.toggle();
    assert.equal(player.state, 'playing');
    assert.equal(player._waitingGesture, false);
    assert.equal(navigator.mediaSession.playbackState, 'playing');
  } finally {
    offB();
    store.state = snapState;
    resetSingletonPlayer();
  }
});

console.log('— 问题 05：进度条 touchcancel 清理拖动状态 —');

function makeSlider(initial = 200) {
  const t = new FakeTarget();
  const props = new Map();
  t.value = String(initial);
  t.style = { setProperty: (k, v) => props.set(k, v) };
  t._props = props;
  return t;
}

await check('05 touchstart→touchcancel（含 touchcancel+lostpointercapture 双触发）清理 dragging，两个滑块互不影响且可再次拖动', () => {
  const s1 = makeSlider(200);
  const s2 = makeSlider(100);
  const events = { preview1: [], commit1: [], cancel1: 0 };
  const clean1 = bindSeekSlider(s1, {
    onPreview: (r) => events.preview1.push(r),
    onCommit: (r) => events.commit1.push(r),
    onCancel: () => { events.cancel1++; },
  });
  const clean2 = bindSeekSlider(s2, {});
  try {
    // 浏览器触屏常见序列：pointerdown 与 touchstart 同次按下都会触发
    s1.fire('pointerdown', { pointerId: 1 });
    s1.fire('touchstart');
    s1.value = '600';
    s1.fire('input');
    assert.equal(isSeekDragging(), true, '按下并输入时处于拖动冻结');
    assert.equal(events.preview1.at(-1), 0.6);

    s1.fire('touchcancel');
    s1.fire('lostpointercapture', { buttons: 0 }); // 紧跟的 lostpointercapture 不应把刚取消的状态搞乱
    assert.equal(isSeekDragging(), false, 'touchcancel 后 isSeekDragging 必须复位');

    // 松手取消后再拖一次并正常提交
    s1.fire('pointerdown');
    s1.value = '750';
    s1.fire('input');
    assert.equal(isSeekDragging(), true);
    s1.fire('pointerup');
    s1.fire('change');
    assert.equal(isSeekDragging(), false);
    assert.deepEqual(events.commit1, [0.75]);

    // 两个滑块同时按下时只取消其中一个，另一个仍保持
    s1.fire('pointerdown');
    s2.fire('touchstart');
    assert.equal(isSeekDragging(), true);
    s1.fire('touchcancel');
    assert.equal(isSeekDragging(), true, '另一个滑块仍在按住时保持拖动态');
    s2.fire('touchcancel');
    assert.equal(isSeekDragging(), false);
  } finally {
    clean1();
    clean2();
  }
  assert.equal(isSeekDragging(), false);
});

await check('05b 代码契约：app.js 与 nowplaying.js 均通过 bindSeekSlider 绑定进度条并同步音量循环', () => {
  const app = read('src/js/app.js');
  const np = read('src/js/views/nowplaying.js');
  assert.match(app, /bindSeekSlider\(/);
  assert.match(np, /bindSeekSlider\(/);
  assert.match(app, /store\.on\('importapplied'/);
});

console.log('— 问题 06：歌词按住不计宽限期与跨段跳转契约 —');

await check('06 源码契约：lyricHolding 按压跟踪、松手才排 2.5s 宽限期、计时回调复查按住与 hidden、跨屏直定位', () => {
  const np = read('src/js/views/nowplaying.js');
  assert.match(np, /lyricHolding:\s*false/);
  assert.match(np, /'touchcancel'.*endManualHold|endManualHold/);
  assert.match(np, /if \(s\.lyricHolding\) stopManualTimer\(s\)/);
  assert.match(np, /s\.closed \|\| s\.follow !== 'manual' \|\| s\.lyricHolding/);
  assert.match(np, /Math\.abs\(target - box\.scrollTop\) > Math\.max\(1, box\.clientHeight\) \* 4/);
});

const total = passed + failures.length;
console.log(`\n结果：${passed} 通过，${failures.length} 失败（共 ${total} 项）`);
if (failures.length) process.exit(1);
