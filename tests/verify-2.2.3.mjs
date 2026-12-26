/**
 * tests/verify-2.2.3.mjs — v2.2.3 回归
 *
 * 运行：node tests/verify-2.2.3.mjs
 * 覆盖：
 *   1) autoSwapFailedTrack：预检未通过时优先自动换到同组其它平台版本（超过 3 个也能找到）；
 *   2) 换源结果写回原 track.extra.preResolved 并清除失败标记，resolveTrack 直接命中即点即播；
 *   3) 组内没有可用版本时跨平台同名匹配换源成功；
 *   4) precheckBatch({ swap:true }) 统计 swapped 并批量自动换源，默认 swap 关闭；
 *   5) 搜索页 / 歌单页接入自动换源、点失败角标自动换源，封面长宽较 v2.2.2 再 +10%。
 * 不访问外部网络：fetch 全部由内存 mock 接管。
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

// URL 里含 good 的当成真音频，其余返回 HTML（预检判为无效音频，确定失败）
globalThis.fetch = async (url) => {
  const u = String(url);
  const good = u.includes('good');
  return {
    ok: good,
    status: good ? 206 : 200,
    headers: { get: () => (good ? 'audio/mpeg' : 'text/html') },
    body: { cancel: async () => {} },
    text: async () => (good ? 'ok' : '<html></html>'),
  };
};

const { store } = await import('../src/js/core/store.js');
const { makeTrack, SOURCE_IMPL, resolveTrack } = await import('../src/js/api/sources.js');
const { isHideable, markFailed, clearFailed } = await import('../src/js/core/playfail.js');
const { precheckTrack, precheckBatch, autoSwapFailedTrack, clearPrecheckCache } = await import('../src/js/core/precheck.js');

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

store.setSettings({
  lxEnabled: false,
  enabledSources: ['swfail', 'swgood', 'swalt'],
  prefSources: ['swfail', 'swgood', 'swalt'],
});

let resolveCalls = { swfail: 0, swgood: 0, swalt: 0 };
SOURCE_IMPL.swfail = {
  resolve: async () => { resolveCalls.swfail++; return { url: 'https://cdn.bad.test/fail.mp3' }; },
};
SOURCE_IMPL.swgood = {
  resolve: async () => { resolveCalls.swgood++; return { url: 'https://cdn.good.test/ok.mp3' }; },
};
SOURCE_IMPL.swalt = {
  search: async (kw) => {
    if (String(kw).startsWith('跨界同名')) return [makeTrack('swalt', { id: 'alt-1', name: '跨界同名', artist: '歌手甲', album: '专辑', duration: 200000 })];
    return [];
  },
  resolve: async () => { resolveCalls.swalt++; return { url: 'https://cdn.good.test/alt.mp3' }; },
};

/* ------------------------------ 01–03 自动换源核心 ------------------------------ */

await test('01 预检失败自动换到同组兄弟源（第 5 个兄弟也能换到，不只试前 3 个）', async () => {
  clearPrecheckCache();
  const p = makeTrack('swfail', { id: 'orig-1', name: '组内换源', artist: '歌手甲', duration: 200000 });
  const sibs = [1, 2, 3, 4].map((i) => {
    const s = makeTrack('swfail', { id: 'sib-bad-' + i, name: '组内换源', artist: '歌手甲', duration: 200000 });
    s.__keySuffix = i;
    // 给失败兄弟独立 key，避免预检缓存串台
    s.key = `swfail:sib-bad-${i}`;
    return s;
  });
  const goodSib = makeTrack('swgood', { id: 'sib-ok', name: '组内换源', artist: '歌手甲', duration: 200000 });
  const allSibs = [...sibs, goodSib];

  const r0 = await precheckTrack(p, { force: true });
  assert.equal(r0.ok, false);
  assert.equal(isHideable(p), true);

  const s = await autoSwapFailedTrack(p, { siblings: allSibs });
  assert.equal(s.ok, true);
  assert.equal(s.via, 'sibling');
  assert.equal(s.swappedTo.key, goodSib.key, '前 4 个同平台失败兄弟不能挡住第 5 个可播兄弟');
  assert.equal(p.extra.preResolved.url, 'https://cdn.good.test/ok.mp3');
  assert.equal(isHideable(p), false, '换源成功后原 track 不应再带可隐藏失败标记');
});

await test('02 换源后原 track 的 preResolved 直接命中 resolveTrack，无需重新解析', async () => {
  resolveCalls = { swfail: 0, swgood: 0, swalt: 0 };
  const orig = makeTrack('swfail', { id: 'orig-cache', name: '即点即播', artist: '歌手甲', duration: 200000 });
  const sib = makeTrack('swgood', { id: 'sib-cache', name: '即点即播', artist: '歌手甲', duration: 200000 });
  const s = await autoSwapFailedTrack(orig, { siblings: [sib], force: true });
  assert.equal(s.ok, true);
  const res = await resolveTrack(orig);
  assert.equal(res.url, 'https://cdn.good.test/ok.mp3');
  assert.equal(res.prechecked, true);
  assert.equal(resolveCalls.swfail, 0, '命中 preResolved 不应再去解析失败的原始源');
});

await test('03 组内无可用版本时，跨平台同名匹配换源成功', async () => {
  clearPrecheckCache();
  const orig = makeTrack('swfail', { id: 'orig-x', name: '跨界同名', artist: '歌手甲', duration: 200000 });
  const r0 = await precheckTrack(orig, { force: true });
  assert.equal(r0.ok, false);
  const s = await autoSwapFailedTrack(orig, { siblings: [] });
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.equal(s.via, 'platform');
  assert.equal(s.swappedTo.source, 'swalt');
  assert.equal(orig.extra.preResolved.url, 'https://cdn.good.test/alt.mp3');
});

/* ------------------------------ 04 批量预检 swap 开关 ------------------------------ */

await test('04 precheckBatch 默认不换源，传 swap:true 才自动换源并统计 swapped', async () => {
  clearPrecheckCache();
  const t1 = makeTrack('swfail', { id: 'b1', name: '批量甲', artist: '歌手', duration: 200000 });
  const t2 = makeTrack('swfail', { id: 'b2', name: '批量乙', artist: '歌手', duration: 200000 });
  // 同名匹配在 enabledSources 里找不到（swalt 只认「跨界同名」），但组内 sibling 不用于 batch，batch 走跨平台
  const rPlain = await precheckBatch([t1], { force: true, siblings: [] });
  assert.equal(rPlain.swapped, 0);
  assert.equal(rPlain.bad, 1);

  // 临时让 swalt 搜「批量」也返回同名结果，验证 batch swap 生效
  const origSearch = SOURCE_IMPL.swalt.search;
  SOURCE_IMPL.swalt.search = async () => [makeTrack('swalt', { id: 'b-alt', name: '批量甲', artist: '歌手', album: 'x', duration: 200000 })];
  store.setSettings({ prefSources: ['swfail', 'swgood', 'swalt'], enabledSources: ['swfail', 'swgood', 'swalt'] });
  try {
    // t2 的同名匹配到批量甲时长一致，swalt.resolve 可播
    const t2same = makeTrack('swfail', { id: 'b2s', name: '批量甲', artist: '歌手', duration: 200000 });
    const stat = await precheckBatch([t1], { force: true, swap: true, concurrency: 1 });
    assert.equal(stat.swapped, 1);
    assert.equal(stat.good, 1);
    assert.equal(stat.bad, 0);
    assert.equal(isHideable(t1), false);
    assert.equal(t2same.key.startsWith('swfail:'), true);
  } finally {
    SOURCE_IMPL.swalt.search = origSearch;
  }
  clearFailed(t2);
});

/* ------------------------------ 05 界面接线契约 ------------------------------ */

await test('05 搜索页、歌单页接入自动换源与点失败角标自动换源', () => {
  const s = fs.readFileSync(path.join(ROOT, 'src/js/views/search.js'), 'utf8');
  assert.match(s, /import \{ precheckTrack, autoSwapFailedTrack \} from '\.\.\/core\/precheck\.js'/);
  assert.match(s, /autoSwapFailedTrack\(g\.primary, \{/);
  assert.doesNotMatch(s, /variants\.slice\(0, 3\)/, '不应再只尝试前 3 个组内版本');
  assert.match(s, /if \(failInfo\(track\)\) \{[\s\S]{0,400}chosenTrack = fallback;[\s\S]{0,200}已自动换源/);

  const p = fs.readFileSync(path.join(ROOT, 'src/js/views/playlist.js'), 'utf8');
  const count = (p.match(/swap: true/g) || []).length;
  assert.ok(count >= 2, '歌单页两处自动预检都应开启 swap:true');
  assert.match(p, /自动换源 \$\{swapped\}/);
});

await test('06 封面在 v2.2.2 基础上长宽再 +10%', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/css/views.css'), 'utf8');
  assert.match(css, /width: min\(100%, 506px\)/); // 460 * 1.1
  assert.match(css, /width: min\(100%, 572px\)/); // 520 * 1.1
  assert.match(css, /width: min\(72\.6vw, 352px\)/); // 320 * 1.1 / 66vw * 1.1
  assert.match(css, /width: min\(50\.6vw, 220px\)/); // 200 * 1.1 / 46vw * 1.1
});

console.log('');
if (failures.length) {
  console.error('结果：' + passed + ' 通过，' + failures.length + ' 失败');
  process.exit(1);
}
console.log('结果：' + passed + ' 通过，0 失败');
