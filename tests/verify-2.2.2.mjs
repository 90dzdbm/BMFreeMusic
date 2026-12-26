/**
 * tests/verify-2.2.2.mjs — v2.2.2 回归
 *
 * 运行：node tests/verify-2.2.2.mjs
 * 覆盖：
 *   1) 失败分「确定 / 不确定」两类，只有确定失败才允许被「隐藏无法播放」收起；
 *   2) 预检遇到超时 / 洛雪链路报错时记为不确定，不再把洛雪能播的歌隐藏掉；
 *   3) 拿到地址但不是音频（确定播不了）仍然可以隐藏；
 *   4) 全屏播放页封面放大，展开歌词时仍保留封面（手机端不再整张消失）；
 *   5) 禁用双指缩放：viewport 加 user-scalable=no，touch-action 不含 pinch-zoom。
 * 不访问外部网络：fetch 全部由内存 mock 接管。
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ------------------------------ 最小浏览器环境 ------------------------------ */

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
  value: { userAgent: 'BMFM-Test', clipboard: { writeText: async () => {} } },
  configurable: true,
});
globalThis.location = { hash: '', reload() {} };
globalThis.window = globalThis;
globalThis.document = {
  getElementById: () => null,
  createElement: () => ({
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    setAttribute() {},
  }),
  addEventListener() {},
  removeEventListener() {},
  body: { appendChild() {} },
  documentElement: { dataset: {}, style: { setProperty() {} }, classList: { toggle() {} }, setAttribute() {} },
  querySelector: () => null,
  querySelectorAll: () => [],
};

// quickAudioCheck 用到的只有 status / content-type；默认当成「不是音频」
let audioLike = false;
globalThis.fetch = async () => ({
  ok: audioLike,
  status: audioLike ? 206 : 200,
  headers: { get: () => (audioLike ? 'audio/mpeg' : 'text/html') },
  body: { cancel: async () => {} },
  text: async () => '',
});

/* ------------------------------ 被测模块 ------------------------------ */

const { store } = await import('../src/js/core/store.js');
const { makeTrack, SOURCE_IMPL } = await import('../src/js/api/sources.js');
const { markFailed, clearFailed, failInfo, isHideable } = await import('../src/js/core/playfail.js');
const { precheckTrack } = await import('../src/js/core/precheck.js');
const { trackRowHTML } = await import('../src/js/ui/components.js');

let passed = 0;
const failures = [];
async function test(label, fn) {
  try {
    await fn();
    passed++;
    console.log('  PASS  ' + label);
  } catch (e) {
    failures.push({ label, err: e });
    console.error('  FAIL  ' + label + '\n        ' + (e.stack || e.message));
  }
}

/* ------------------------------ 01–02 失败分级 ------------------------------ */

await test('01 确定失败 → 可隐藏；不确定失败 → 保留在列表里', () => {
  const a = makeTrack('netease', { id: 'h1', name: '可播', artist: '歌手', duration: 200000 });
  const b = makeTrack('netease', { id: 's1', name: '不确定', artist: '歌手', duration: 200000 });
  markFailed(a, '预检：返回地址不是有效音频');
  markFailed(b, '预检：洛雪备用链路也不可用（超时）', { soft: true });
  assert.equal(failInfo(a).soft, false);
  assert.equal(isHideable(a), true);
  assert.equal(failInfo(b).soft, true);
  assert.equal(isHideable(b), false, '不确定失败不应被隐藏');
  clearFailed(a);
  clearFailed(b);
  assert.equal(isHideable(a), false);
});

await test('02 不确定失败的行不挂 is-filtered-out，确定失败的挂上', () => {
  store.setSettings({ hideUnplayable: true });
  const hard = makeTrack('netease', { id: 'h2', name: '确定播不了', artist: '歌手', duration: 200000 });
  const soft = makeTrack('netease', { id: 's2', name: '洛雪可能能播', artist: '歌手', duration: 200000 });
  markFailed(hard, '预检：返回地址不是有效音频');
  markFailed(soft, '预检：洛雪备用链路也不可用（超时）', { soft: true });
  const hardHtml = trackRowHTML(hard, { index: 0 });
  const softHtml = trackRowHTML(soft, { index: 0 });
  assert.match(hardHtml, /is-filtered-out/);
  assert.doesNotMatch(softHtml, /is-filtered-out/);
  // 不确定的仍然带徽标，只是不收起
  assert.match(softHtml, /is-unplayable/);
  clearFailed(hard);
  clearFailed(soft);
  store.setSettings({ hideUnplayable: false });
});

/* ------------------------------ 03–05 预检分级 ------------------------------ */

await test('03 原源超时且未启用洛雪链路 → 不确定，不隐藏', async () => {
  store.setSettings({ lxEnabled: false });
  SOURCE_IMPL.prtest = { resolve: async () => { throw new Error('原源解析超时'); } };
  const t = makeTrack('prtest', { id: 'u1', name: '超时曲', artist: '歌手', duration: 200000 });
  const r = await precheckTrack(t, { force: true });
  assert.equal(r.ok, false);
  assert.equal(r.soft, true);
  assert.equal(isHideable(t), false);
});

await test('04 洛雪链路报错（可能只是没轮完）→ 记不确定，不隐藏', async () => {
  store.setSettings({ lxEnabled: true, enabledLxSources: ['xinghai'] });
  SOURCE_IMPL.prtest2 = { resolve: async () => { throw new Error('没有版权'); } };
  const t = makeTrack('prtest2', { id: 'u2', name: '洛雪可能能播', artist: '歌手', duration: 200000 });
  const r = await precheckTrack(t, { force: true });
  assert.equal(r.ok, false);
  assert.equal(r.soft, true, '洛雪链路失败属于不确定');
  assert.equal(isHideable(t), false);
});

await test('05 拿到地址但不是音频 → 确定播不了，可以隐藏', async () => {
  store.setSettings({ lxEnabled: false });
  audioLike = false;
  SOURCE_IMPL.prtest3 = { resolve: async () => ({ url: 'https://example.com/x.mp3' }) };
  const t = makeTrack('prtest3', { id: 'h3', name: '假地址', artist: '歌手', duration: 200000 });
  const r = await precheckTrack(t, { force: true });
  assert.equal(r.ok, false);
  assert.equal(r.soft, false);
  assert.equal(isHideable(t), true);
});

/* ------------------------------ 06 隐藏入口统一走 isHideable ------------------------------ */

await test('06 各处「隐藏无法播放」都改用 isHideable，不再按裸失败隐藏', () => {
  const files = {
    'src/js/app.js': /is-filtered-out', hide && isHideable\(\{ key: row\.dataset\.key \}\)/,
    'src/js/views/search.js': /is-filtered-out', next && isHideable\(\{ key: row\.dataset\.key \}\)/,
    'src/js/views/playlist.js': /next && isHideable\(\{ key: row\.dataset\.key \}\)/,
  };
  for (const [rel, re] of Object.entries(files)) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(src, re, rel + ' 未改用 isHideable');
  }
  const pl = fs.readFileSync(path.join(ROOT, 'src/js/views/playlist.js'), 'utf8');
  assert.match(pl, /pl\.tracks\.filter\(\(t\) => !isHideable\(t\)\)/);
  // 「一键移除不可播放」也不能按裸失败删歌，否则洛雪能播的会被一起删掉
  assert.match(pl, /const unplayable = pl\.tracks\.filter\(\(t\) => isHideable\(t\)\)\.length;/);
  assert.doesNotMatch(pl, /pl\.tracks\.filter\(\(t\) => !isFailed\(t\)\)/, '一键移除不应再按 isFailed 删歌');
  assert.doesNotMatch(pl, /import \{[^}]*isFailed/, 'playlist.js 不该再引入 isFailed');
});

await test('06b 不确定的失败挂「可能播不了」，确定的才挂「无法播放」', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src/js/app.js'), 'utf8');
  assert.match(app, /soft\s*\n?\s*\? '可能播不了'/);
  assert.match(app, /updateTrackBadge\(track, failedNow, reason, !!meta\?\.soft\)/);
  const pl = fs.readFileSync(path.join(ROOT, 'src/js/views/playlist.js'), 'utf8');
  assert.match(pl, /f\.soft\s*\n?\s*\? '可能播不了'/);
});

/* ------------------------------ 07 封面放大 ------------------------------ */

await test('07 全屏播放封面更大，展开歌词时仍保留且更大', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/css/views.css'), 'utf8');
  // v2.2.3 应用户要求长宽再 +10%（460→506，520→572，320→352，200→220）
  assert.match(css, /\.np-art \{[^}]*width: min\(100%, 506px\)/, '桌面封面应为 506px');
  assert.match(css, /\.nowplaying\.is-lyrics-open \.np-art \{ width: min\(100%, 572px\); \}/, '展开歌词时封面应为 572px');
  assert.match(css, /\.np-art \{ width: min\(72\.6vw, 352px\); \}/, '手机端封面应为 352px');
  assert.doesNotMatch(css, /\.nowplaying\.is-lyrics-open \.np-art \{ display: none; \}/, '手机端展开歌词不应把封面藏掉');
  assert.match(css, /\.nowplaying\.is-lyrics-open \.np-art \{ width: min\(50\.6vw, 220px\); \}/);
});

/* ------------------------------ 08 禁用双指缩放 ------------------------------ */

await test('08 界面禁止双指缩放（viewport + touch-action）', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /user-scalable=no/);
  assert.match(html, /maximum-scale=1/);
  const base = fs.readFileSync(path.join(ROOT, 'src/css/base.css'), 'utf8');
  assert.match(base, /touch-action: pan-x pan-y;/);
  assert.doesNotMatch(base, /touch-action: manipulation;/);
});

/* ------------------------------ */

console.log('');
if (failures.length) {
  console.error('结果：' + passed + ' 通过，' + failures.length + ' 失败');
  process.exit(1);
}
console.log('结果：' + passed + ' 通过，0 失败');
