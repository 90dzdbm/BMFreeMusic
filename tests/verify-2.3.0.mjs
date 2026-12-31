/**
 * tests/verify-2.3.0.mjs — 问题.md 十项问题 + 动效改造专项回归
 *
 * 运行：node tests/verify-2.3.0.mjs
 * 行为级测试（store 导入恢复/合并、player 暂停意图/队列删除/播放计数、进度条拖动冻结）
 * + 动效与样式契约检查。不访问外部网络。
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* ---------------- 浏览器环境最小 mock（含可控 <audio>） ---------------- */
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
    this.attrs = new Map();
  }
  addEventListener(t, fn) {
    if (!this.listeners.has(t)) this.listeners.set(t, new Set());
    this.listeners.get(t).add(fn);
  }
  removeEventListener(t, fn) { this.listeners.get(t)?.delete(fn); }
  dispatch(t) { for (const fn of [...(this.listeners.get(t) || [])]) fn({ type: t }); }
  async play() {
    this.playCalls++;
    this.paused = false;
    this.dispatch('play');
  }
  pause() {
    this.pauseCalls++;
    this.paused = true;
    this.dispatch('pause');
  }
  load() {}
  removeAttribute(k) { this.attrs.delete(k); if (k === 'src') this.src = ''; }
  getAttribute(k) { return k === 'src' ? (this.src || this.attrs.get('src') || '') : (this.attrs.get(k) ?? null); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === 'src') this.src = String(v); }
}

const fakeAudio = new FakeAudio();
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: 'BMFM-Test', maxTouchPoints: 0 },
  configurable: true,
});
globalThis.location = { hash: '', reload() {} };
globalThis.window = globalThis;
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
const {
  bindSeekSlider, isSeekDragging, setProgressFill, readAudioProgress,
} = await import('../src/js/core/progressloop.js');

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

const mk = (id, source = 'netease', name = `歌${id}`) => ({
  key: `${source}:${id}`, id: String(id), source, name, artist: '测试歌手', album: '专', duration: 200000,
});
const preOk = (t, url = 'https://cdn.example.com/ok.mp3') => {
  t.extra = { ...(t.extra || {}), preResolved: { url, at: Date.now() } };
  return t;
};
function freshStore(initial = null) {
  storage.clear();
  const s = new Store();
  if (initial) s.state = { ...s.state, ...structuredClone(initial) };
  return s;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('— 问题 01：完整恢复越界/非法队列索引 —');
await check('queue 1 首但 queueIndex=9 完整恢复收敛到 0', () => {
  const s = freshStore({ queue: [mk('orig')], queueIndex: 0 });
  s.importData({ queue: [mk('A')], queueIndex: 9 }, { merge: false });
  assert.equal(s.state.queue.length, 1);
  assert.equal(s.state.queueIndex, 0);
  assert.equal(s.state.queue[0].id, 'A');
});
await check('空队列 queueIndex=-1，非数组 queue 回退 []', () => {
  const s = freshStore();
  s.importData({ queue: [], queueIndex: 5 }, { merge: false });
  assert.equal(s.state.queueIndex, -1);
  s.importData({ queue: 'not-an-array', queueIndex: 3 }, { merge: false });
  assert.deepEqual(s.state.queue, []);
  assert.equal(s.state.queueIndex, -1);
  s.importData({ queue: [mk('a'), mk('b'), mk('c')], queueIndex: '2' }, { merge: false });
  assert.equal(s.state.queueIndex, 0); // 非整数索引安全兜底
});
await check('合并导入不污染已有队列索引；校验抛错保留原 state', () => {
  const s = freshStore({ queue: [mk('1'), mk('2')], queueIndex: 1 });
  const beforeRef = s.state;
  const orig = s._normalizeFullState;
  s._normalizeFullState = () => { throw new Error('校验失败'); };
  assert.throws(() => s.importData({ queue: [mk('x')], queueIndex: 0 }, { merge: false }));
  assert.equal(s.state, beforeRef);
  s._normalizeFullState = orig;
  s.importData({ queue: [mk('z')], queueIndex: 99 }, { merge: true });
  assert.equal(s.state.queue.length, 2); // 已有非空队列不被合并覆盖
  assert.equal(s.state.queueIndex, 1);
});
await check('app.js 初始化读取队列有越界保护', () => {
  assert.match(read('src/js/app.js'), /queueIndex\s*>=\s*0\s*&&\s*store\.state\.queueIndex\s*<\s*store\.state\.queue\.length/);
});

console.log('— 问题 02：用户暂停后不自动跳歌/恢复播放 —');
await check('解析期间 pause()：加载完成保持静音暂停且不记播放', async () => {
  store.settings.autoNext = true;
  const t1 = preOk(mk('p1'));
  player._recordedToken = -1;
  const beforePlays = store.state.recent.length;
  const p = player._load(t1, { autoplay: true });
  player.pause(); // 用户立刻点暂停（递增 _autoplayToken，置 _userPaused）
  await p;
  await sleep(30);
  assert.equal(player.current, t1);
  assert.equal(player.state, 'paused');
  assert.equal(fakeAudio.paused, true);
  assert.equal(player._userPaused, true);
  assert.equal(store.state.recent.length, beforePlays);
});
await check('解析失败但用户已暂停：不触发自动跳歌', async () => {
  store.settings.autoNext = true;
  let skipCalled = 0;
  const origSkip = player._skipToPlayable.bind(player);
  player._skipToPlayable = (...args) => { skipCalled++; return origSkip(...args); };
  try {
    const bad = mk('bad1', 'nonexistent_src');
    store.state.queue = [bad, mk('nextOne')];
    store.state.queueIndex = 0;
    const p = player._load(bad, { autoplay: true });
    player.pause();
    await p;
    await sleep(40);
    assert.equal(skipCalled, 0);
    assert.equal(player.current, bad);
    assert.equal(fakeAudio.paused, true);
  } finally {
    player._skipToPlayable = origSkip;
  }
});
await check('播放中出错但用户已暂停：_recoverAudioError 不恢复 play 也不跳歌', async () => {
  let skipCalled = 0;
  const origSkip = player._skipToPlayable;
  player._skipToPlayable = () => { skipCalled++; };
  try {
    const t = mk('rec1'); // 无 preResolved，resolveTrack 离线必失败走 catch
    player.current = t;
    player._resolveToken++;
    player._recoverToken = -1;
    player._userPaused = true;
    player.state = 'paused';
    fakeAudio.paused = true;
    const callsBefore = fakeAudio.playCalls;
    await player._recoverAudioError(t, player._resolveToken, 'network');
    assert.equal(fakeAudio.playCalls, callsBefore, '暂停后不得调用 audio.play()');
    assert.equal(skipCalled, 0, '暂停后不得自动跳歌');
    assert.equal(fakeAudio.paused, true);
  } finally {
    player._skipToPlayable = origSkip;
  }
});

console.log('— 问题 03：删除后面重复曲目不打断当前播放 —');
await check('[A,B,A,C] 播 0 删第 2 项不切歌；删 index<curIdx 只平移索引', async () => {
  const A1 = mk('dupA'); const B = mk('B'); const A2 = mk('dupA'); const C = mk('C');
  store.state.queue = [A1, B, A2, C];
  store.state.queueIndex = 0;
  player.current = A1;
  player.state = 'playing';
  let loads = 0;
  const origLoad = player._load.bind(player);
  player._load = async () => { loads++; };
  try {
    await player.removeFromQueue(2); // 删掉后面那首重复的 A
    assert.equal(loads, 0, '删除非当前项不应重新 _load');
    assert.deepEqual(store.state.queue.map((t) => t.id), ['dupA', 'B', 'C']);
    assert.equal(store.state.queueIndex, 0);
    assert.equal(store.state.queue[store.state.queueIndex], A1);

    // 插入一首再删当前项之前的项：索引平移且不重载
    store.state.queue = [mk('X'), A1, B]; store.state.queueIndex = 1; player.current = A1;
    await player.removeFromQueue(0);
    assert.equal(loads, 0);
    assert.equal(store.state.queueIndex, 0);
    assert.equal(store.state.queue[store.state.queueIndex], A1);
  } finally {
    player._load = origLoad;
  }
});

console.log('— 问题 04：暂停删当前曲不计播放，记录只计一次 —');
await check('暂停中移除当前曲 → 预载下一首 autoplay=false，state=paused，不 recordPlay', async () => {
  const A = preOk(mk('rA'));
  const B = preOk(mk('rB'));
  store.state.queue = [A, B];
  store.state.queueIndex = 0;
  player.current = A;
  player.state = 'paused';
  player._userPaused = true;
  fakeAudio.paused = true;
  fakeAudio.src = 'https://cdn.example.com/a.mp3';
  const beforeRecentB = store.state.recent.filter((x) => Store.keyOf(x) === Store.keyOf(B)).length;
  await player.removeFromQueue(0);
  await sleep(60);
  assert.equal(player.current.id, 'rB');
  assert.equal(player.state, 'paused');
  assert.equal(fakeAudio.paused, true);
  assert.equal(store.state.recent.filter((x) => Store.keyOf(x) === Store.keyOf(B)).length, beforeRecentB);

  // 用户稍后手动播放：计一次；随后暂停再恢复（重复 play 事件）不重复计
  const recSpy = [];
  const origRecord = store.recordPlay.bind(store);
  store.recordPlay = (t) => { recSpy.push(t.id); origRecord(t); };
  try {
    player.state = 'paused';
    fakeAudio.dispatch('play'); // 用户按下播放
    fakeAudio.dispatch('play'); // 重复事件/恢复不应重复计数
    assert.equal(recSpy.filter((x) => x === 'rB').length, 1);
  } finally {
    store.recordPlay = origRecord;
  }
});

console.log('— 问题 05：完整恢复预览数量与实际一致 —');
await check('重复歌单/重复喜欢：inspectImport.fullState 与 importData(merge:false) 完全一致', () => {
  const plA = { id: 'p1', name: '同名歌单', tracks: [mk('1')] };
  const plA2 = { id: 'p1', name: '同名歌单（重复ID）', tracks: [mk('2')] };
  const data = {
    playlists: [plA, plA2],
    liked: [mk('L1'), mk('L1')],
    queue: [mk('Q1')],
    queueIndex: 99,
  };
  const s1 = freshStore();
  const preview = s1.inspectImport(data);
  assert.equal(preview.fullState.playlists.length, 1);
  assert.equal(preview.fullState.liked.length, 1);
  assert.equal(preview.fullState.queueIndex, 0);
  assert.equal(preview.fullSkipped.playlists, 1);
  assert.equal(preview.fullSkipped.liked, 1);
  const s2 = freshStore();
  s2.importData(data, { merge: false });
  assert.equal(s2.state.playlists.length, preview.fullState.playlists.length);
  assert.equal(s2.state.liked.length, preview.fullState.liked.length);
  assert.equal(s2.state.queueIndex, preview.fullState.queueIndex);
});

console.log('— 问题 06/07：recent 满 100 合并计数与同名歌单保留 —');
await check('recent 99/100 条与重复项：recentAdded 与真实进入条数一致，本机记录优先', () => {
  const fill = (n) => Array.from({ length: n }, (_, i) => mk(`old${i}`));
  const s100 = freshStore({ recent: fill(100) });
  let r = s100._applyMerge(s100.state, { recent: [mk('newA')] });
  assert.equal(r.recentAdded, 0);
  assert.equal(s100.state.recent.length, 100);
  assert.equal(s100.state.recent[0].id, 'old0');
  assert.ok(!s100.state.recent.some((x) => x.id === 'newA'));

  const s99 = freshStore({ recent: fill(99) });
  r = s99._applyMerge(s99.state, { recent: [mk('newA'), mk('old1'), mk('newB')] });
  assert.equal(r.recentAdded, 1);
  assert.equal(s99.state.recent.length, 100);
  assert.equal(s99.state.recent[99].id, 'newA');
});
await check('同名不同 ID 歌单都保留；同 ID 只按 ID 跳过；文案属实', () => {
  const s = freshStore({ playlists: [{ id: '1', name: '我的歌单', tracks: [] }] });
  const c = s._applyMerge(s.state, {
    playlists: [
      { id: '2', name: '我的歌单', tracks: [] },      // 同名不同 ID → 保留
      { id: '1', name: '改名了', tracks: [] },        // 同 ID → 跳过
    ],
  });
  assert.equal(c.playlistsAdded, 1);
  assert.equal(c.playlistsSkipped, 1);
  assert.equal(s.state.playlists.length, 2);
  assert.match(read('src/js/views/settings.js'), /按歌单 ID 去重（同名不同 ID 的歌单都会保留）/);
});

console.log('— 风险 08/09/10：路由竞态、拖动冻结、歌词手动跟随 —');
await check('app.js 路由序号守卫 + 同步清理 + 滚动恢复 + 方向首次确定', () => {
  const app = read('src/js/app.js');
  assert.match(app, /const rt = \+\+routeSeq/);
  assert.match(app, /if \(rt !== routeSeq\) \{[\s\S]*?retCleanup/);
  const clearIdx = app.indexOf('root.innerHTML = \'\';', app.indexOf('async function route()'));
  const awaitIdx = app.indexOf('await view.render(root, params');
  assert.ok(clearIdx > 0 && clearIdx < awaitIdx, '必须在新 render 前同步清空旧 DOM 与执行旧 cleanup');
  assert.match(app, /scrollPosMap\.get\(h\)/);
  assert.match(app, /isSeekDragging\(\) && !force/);
});
await check('search.js 在 load() 完成前同步返回 cleanup，取消标志阻止迟到结果写 DOM', () => {
  const s = read('src/js/views/search.js');
  assert.match(s, /const loadPromise = load\(\)\.catch[\s\S]*?return cleanup;/);
  assert.match(s, /canceled = true;[\s\S]*?loadToken\+\+;[\s\S]*?precheckRunId\+\+/);
  assert.match(s, /if \(token !== loadToken \|\| canceled\) return;/);
});
await check('进度条拖动状态机：拖动中冻结、预览三者同步、松手只提交一次、取消恢复真实值', () => {
  const listeners = new Map();
  const el = {
    value: '200',
    style: { vars: {}, setProperty(k, v) { this.vars[k] = v; } },
    addEventListener(t, fn) { listeners.set(t, fn); },
    removeEventListener(t) { listeners.delete(t); },
  };
  let previews = 0; let commits = 0; let cancels = 0;
  const unbind = bindSeekSlider(el, {
    onPreview: (r) => { previews++; assert.ok(r >= 0 && r <= 1); },
    onCommit: () => { commits++; },
    onCancel: () => { cancels++; },
  });
  try {
    assert.equal(isSeekDragging(), false);
    listeners.get('pointerdown')();
    assert.equal(isSeekDragging(), true);
    el.value = '650';
    listeners.get('input')();
    listeners.get('input')();
    assert.equal(previews, 1); // 相同 ratio 不重复回调
    assert.equal(el.style.vars['--val'], '65.00%');
    listeners.get('pointerup')({ type: 'pointerup' });
    listeners.get('change')(); // 浏览器 pointerup 后再发 change
    assert.equal(commits, 1, 'change 与 pointerup 只能提交一次');
    assert.equal(isSeekDragging(), false);

    // 取消手势（非 0 buttons 的 pointercancel）→ onCancel 一次
    listeners.get('pointerdown')();
    el.value = '900';
    listeners.get('input')();
    listeners.get('pointercancel')({ type: 'pointercancel', buttons: 0 });
    assert.equal(cancels, 1);
    assert.equal(isSeekDragging(), false);
  } finally {
    unbind();
  }
  assert.equal(readAudioProgress().duration, 200000);
  // 静态契约：播放事件回写与全屏渲染都检查拖动状态
  assert.match(read('src/js/views/nowplaying.js'), /if \(isSeekDragging\(\) && !force\) return;/);
  assert.match(read('src/js/core/progressloop.js'), /&& !dragDepth/);
});
await check('nowplaying 手动阅读歌词跟随状态机与回当前句按钮契约', () => {
  const np = read('src/js/views/nowplaying.js');
  const css = read('src/css/views.css');
  assert.match(np, /MANUAL_GRACE_MS/);
  assert.match(np, /follow:\s*'follow'|'follow'\s*\|\s*'manual'\s*\|\s*'jump'/);
  assert.match(np, /npBackToLine|回到当前句/);
  assert.match(np, /player\.on\('seek', onSeek\)/);
  assert.match(css, /\.np-back-line/);
});

console.log('— 动效与性能契约 —');
await check('分场景时长令牌齐全；无 transition: all 与 animationend 依赖', () => {
  const tok = read('src/css/tokens.css');
  for (const v of ['--dur-press-in', '--dur-press-out', '--dur-tab', '--dur-page-in', '--dur-page-out', '--dur-drawer', '--dur-modal', '--dur-np-in', '--dur-np-out', '--dur-cover', '--dur-lyric', '--ease-exit']) {
    assert.ok(tok.includes(v), `缺少令牌 ${v}`);
  }
  const cssFiles = ['tokens.css', 'base.css', 'layout.css', 'components.css', 'views.css'];
  for (const f of cssFiles) {
    assert.ok(!/transition:\s*all\b/.test(read('src/css/' + f)), `${f} 存在 transition: all`);
  }
  const comp = read('src/js/ui/components.js');
  assert.ok(!/addEventListener\(['"]animationend|onanimationend\s*=/.test(comp), '弹窗清理不得依赖 animationend 监听');
});
await check('全屏播放器：closing 时 isOpen=false、超时兜底 finalize、旧实例不误删新层、封面 FLIP、三行四槽位', () => {
  const np = read('src/js/views/nowplaying.js');
  assert.match(np, /export function isOpen\(\)\s*\{\s*return !!activeSession;/);
  assert.match(np, /activeSession = null;/);
  assert.match(np, /finalize/);
  assert.match(np, /np-flip-cover/);
  assert.match(np, /paintWindow/);
  assert.match(np, /\[0, 1, 2, 3\]\.map\(\(k\) => `<p class="np-lyric-line np-tri-line" data-slot="\$\{k\}"/); // 4 槽位（3 可见 + 1 候补）
  assert.match(np, /lyricScrollDuration/);
  const css = read('src/css/views.css');
  assert.ok(!/\.np-lyric-line[^{]*\{[^}]*transition:[^;]*font-size/.test(css), '歌词行不得 transition font-size');
  assert.match(css, /\.low-end \.nowplaying__bg/);
});
await check('长列表与任务进度：分组键复用行、rAF 合并绘制、滑动锚点、任务条 scaleX、低耗暂停动画', () => {
  const s = read('src/js/views/search.js');
  assert.match(s, /rowsByGroup/);
  assert.match(s, /schedulePaint/);
  assert.match(s, /captureAnchor/);
  assert.match(s, /bmfm-playfail/);
  const tb = read('src/js/ui/taskbar.js');
  assert.match(tb, /scaleX\(/);
  const css = read('src/css/components.css');
  assert.match(css, /\.taskbar__fill\s*\{[^}]*transform:\s*scaleX\(0\)/);
  assert.match(css, /content-visibility:\s*auto/);
  assert.match(css, /\.row-enter/);
});

await check('Windows 交叉淡化失焦后不重启，恢复焦点后可继续', () => {
  const originalState = store.state;
  const originalHasFocus = document.hasFocus;
  const originalHidden = document.hidden;
  const updates = [];
  const fixture = {
    state: 'playing',
    audio: { paused: false },
    crossfade: { update: (input) => updates.push(input) },
  };
  let focused = false;
  try {
    document.hasFocus = () => focused;
    document.hidden = false;
    store.state = { ...originalState, queue: [mk('a'), mk('b')], queueIndex: 0,
      queueEntryIds: ['a', 'b'], settings: { autoNext: true, crossfadeSeconds: 3 } };
    const tick = () => player._updateCrossfade.call(fixture);
    tick();
    assert.equal(updates.length, 0);
    focused = true;
    tick();
    assert.equal(updates.length, 1);
    assert.equal(updates[0].entryId, 'b');
    assert.equal(updates[0].valid(), true);
    focused = false;
    tick();
    assert.equal(updates.length, 1);
    assert.equal(updates[0].valid(), false);
    focused = true;
    document.hidden = true;
    tick();
    assert.equal(updates.length, 1);
    assert.equal(updates[0].valid(), false);
    document.hidden = false;
    tick();
    assert.equal(updates.length, 2);
  } finally {
    store.state = originalState;
    document.hasFocus = originalHasFocus;
    document.hidden = originalHidden;
  }
});

await check('Windows 忽略旧设置的桌面歌词开关', async () => {
  const { deskLyrics } = await import('../src/js/ui/desklyrics.js');
  const before = window.bmfmDesktop;
  window.bmfmDesktop = {};
  try {
    assert.equal(deskLyrics.enable(), false);
  } finally {
    if (before === undefined) delete window.bmfmDesktop;
    else window.bmfmDesktop = before;
  }
});

console.log(`\n结果：${passed} 通过，${failures.length} 失败`);
if (failures.length) process.exit(1);
