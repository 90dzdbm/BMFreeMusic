/**
 * tests/verify-1.5.0.mjs — v1.5.0 新增功能的离线回归
 *
 * 运行：node tests/verify-1.5.0.mjs
 * 覆盖：Bing 歌词翻译（自动判断外语 / 分批 / 对齐 / 失败静默）、平台译文合并、
 *       歌词跳转所需的 seek 事件、胶囊开关主题色、动效时长、Android 代理透传 headers。
 * 不访问任何外部网络：/api/raw 用内存 mock 模拟 Bing 响应。
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* 最小浏览器环境                                                        */
/* ------------------------------------------------------------------ */

class FakeAudio {
  constructor() {
    this._src = '';
    this._attrSrc = null;
    this.paused = true;
    this.volume = 1;
    this.muted = false;
    this.currentTime = 0;
    this.duration = 0;
    this._listeners = {};
  }
  get src() { return this._src; }
  set src(v) { this._src = String(v); this._attrSrc = String(v); }
  setAttribute(k, v) { if (k === 'src') { this._attrSrc = String(v); this._src = String(v); } }
  getAttribute(k) { return k === 'src' ? this._attrSrc : null; }
  removeAttribute(k) { if (k === 'src') { this._attrSrc = null; this._src = ''; } }
  load() {}
  pause() { this.paused = true; this._fire('pause'); }
  async play() { this.paused = false; this._fire('play'); }
  addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  removeEventListener(t, fn) { this._listeners[t] = (this._listeners[t] || []).filter((f) => f !== fn); }
  _fire(t) { for (const fn of (this._listeners[t] || [])) fn({ type: t }); }
}

const audioEl = new FakeAudio();

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: 'BMFM-Test', clipboard: { writeText: async () => {} } },
  configurable: true,
});
globalThis.location = { hash: '', reload() {} };
globalThis.window = globalThis;
globalThis.document = {
  getElementById(id) { return id === 'audio' ? audioEl : null; },
  createElement: () => ({ style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
  addEventListener() {},
  removeEventListener() {},
  body: { appendChild() {} },
  documentElement: { dataset: {}, style: { setProperty() {} }, classList: { toggle() {} }, setAttribute() {} },
  querySelector: () => null,
  querySelectorAll: () => [],
};

/* /api/raw mock：记录请求并按 Bing 格式回包 */
const rawCalls = [];
let bingFail = false;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (!u.endsWith('/api/raw')) throw new Error('测试不应访问其它地址: ' + u);
  const payload = JSON.parse(init.body);
  rawCalls.push(payload);
  if (bingFail) {
    return { ok: false, status: 502, headers: { get: () => 'text/plain' }, text: async () => 'bad gateway' };
  }
  let texts = [];
  try { texts = JSON.parse(payload.body); } catch { texts = []; }
  const data = (Array.isArray(texts) ? texts : []).map((t) => ({
    translations: [{ text: `译:${t}`, to: 'zh-Hans' }],
  }));
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/plain; charset=utf-8' },
    text: async () => JSON.stringify(data),
  };
};

/* ------------------------------------------------------------------ */
/* 动态加载被测模块                                                      */
/* ------------------------------------------------------------------ */

const { store } = await import('../src/js/core/store.js');
const { player } = await import('../src/js/core/player.js');
const { SOURCES } = await import('../src/js/core/store.js');
const { SOURCE_IMPL, parseLrc } = await import('../src/js/api/sources.js');
const { lyricNeedsTranslation, translateLines } = await import('../src/js/api/translate.js');

SOURCES.trtest = { name: 'TrTest', short: 'TrTest', color: '#000' };
SOURCE_IMPL.trtest = {
  search: async () => [],
  resolve: async () => { throw new Error('不测播放'); },
  lyric: async () => ({
    lrc: '[00:01.00]Hello world\n[00:05.00]I love you\n[00:09.00]Good morning',
    tlyric: '[00:01.05]你好世界\n[00:05.00]我爱你\n[00:09.00]早上好',
  }),
};

let passed = 0;
const failures = [];
async function test(label, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${label}`);
  } catch (e) {
    failures.push({ label, err: e });
    console.error(`  FAIL  ${label}\n        ${e.stack || e.message}`);
  }
}

/* ------------------------------------------------------------------ */
/* 01 外语判断                                                           */
/* ------------------------------------------------------------------ */
await test('01 lyricNeedsTranslation：英文/日文/韩文需要译，中文不需要', () => {
  const mk = (arr) => arr.map((text) => ({ t: 0, text }));
  assert.equal(lyricNeedsTranslation(mk(['Hello world', 'I love you', 'Good morning'])), true);
  assert.equal(lyricNeedsTranslation(mk(['你好世界', '我爱你', '清晨的阳光洒在窗前'])), false);
  assert.equal(lyricNeedsTranslation(mk(['君のことが好きだ', 'ずっとそばにいる'])), true);
  assert.equal(lyricNeedsTranslation(mk(['사랑해', '너를 만나서 행복해'])), true);
  assert.equal(lyricNeedsTranslation([]), false);
  assert.equal(lyricNeedsTranslation(mk(['   '])), false);
});

/* ------------------------------------------------------------------ */
/* 02 Bing 翻译：请求格式 / 分批 / 对齐 / 去重                          */
/* ------------------------------------------------------------------ */
await test('02 translateLines：走 /api/raw 的 JSON POST，分批请求且译文与行一一对齐', async () => {
  rawCalls.length = 0;
  bingFail = false;
  const lines = [];
  for (let i = 0; i < 14; i++) lines.push({ t: i * 1000, text: `Line number ${i}` });
  lines.push({ t: 14000, text: '' });          // 空行不发送
  lines.push({ t: 15000, text: 'Line number 0' }); // 重复歌词也要各自拿到译文
  const out = await translateLines(lines);
  assert.equal(out.length, lines.length);
  assert.equal(out[0], '译:Line number 0');
  assert.equal(out[13], '译:Line number 13');
  assert.equal(out[14], '');                  // 空行
  assert.equal(out[15], '译:Line number 0');  // 重复行
  assert.equal(rawCalls.length, 2, '15 句应按每批 12 句拆成 2 次请求');
  const first = rawCalls[0];
  assert.ok(first.url.startsWith('https://edge.microsoft.com/translate/translatetext?'), '应请求 Bing 新接口');
  assert.ok(first.url.includes('to=zh-Hans'));
  assert.ok(first.url.includes('isEnterpriseClient=false'));
  assert.equal(first.method, 'POST');
  assert.equal(first.headers['Content-Type'], 'application/json');
  const sent = JSON.parse(first.body);
  assert.ok(Array.isArray(sent));
  assert.equal(sent.length, 12);
  assert.equal(sent[0], 'Line number 0');
});

await test('03 translateLines：Bing 返回非 2xx 时抛错，由播放器静默处理', async () => {
  bingFail = true;
  await assert.rejects(() => translateLines([{ t: 0, text: 'Hello' }]), /Bing 翻译请求失败/);
  bingFail = false;
});

/* ------------------------------------------------------------------ */
/* 03 平台译文合并 / 自动翻译 / 开关即时生效                             */
/* ------------------------------------------------------------------ */
await test('04 _mergeTlyric：按时间轴（±80ms）把 tlyric 合并为 line.trans', () => {
  const lines = parseLrc('[00:01.00]Hello\n[00:05.00]World\n[00:09.00]Again');
  player._mergeTlyric(lines, '[00:01.07]你好\n[00:05.00]世界');
  assert.equal(lines[0].trans, '你好');
  assert.equal(lines[1].trans, '世界');
  assert.equal(lines[2].trans, undefined);
});

await test('05 _loadLyric：平台已有译文时不调用 Bing，直接保留官方译文', async () => {
  rawCalls.length = 0;
  player._resolveToken = 1;
  player.current = { key: 'trtest:1', source: 'trtest', id: '1', name: 'x', artist: 'y' };
  await player._loadLyric(player.current);
  await sleep(30);
  assert.equal(player.lyric.lines[0].trans, '你好世界');
  assert.equal(rawCalls.length, 0, '已有平台译文不应再请求 Bing');
});

await test('06 _loadLyric：外语歌词无译文 → Bing 自动翻译并 emit lyric', async () => {
  rawCalls.length = 0;
  const orig = SOURCE_IMPL.trtest.lyric;
  SOURCE_IMPL.trtest.lyric = async () => ({
    lrc: '[00:01.00]Hello world\n[00:05.00]I love you',
    tlyric: '',
  });
  let events = 0;
  const off = player.on('lyric', () => { events++; });
  player._resolveToken = 2;
  player.current = { key: 'trtest:2', source: 'trtest', id: '2', name: 'x', artist: 'y' };
  await player._loadLyric(player.current);
  await sleep(60);
  off();
  SOURCE_IMPL.trtest.lyric = orig;
  assert.equal(player.lyric.lines[0].trans, '译:Hello world');
  assert.equal(player.lyric.lines[1].trans, '译:I love you');
  assert.equal(player.lyric.translated, true);
  assert.equal(player.lyric.transSource, 'bing');
  assert.ok(events >= 2, '翻译完成后应再次 emit lyric 让界面重绘');
});

await test('07 retranslateLyric：关闭翻译开关后清除译文，重新打开再次翻译', async () => {
  rawCalls.length = 0;
  store.setSettings({ translateLyrics: false });
  await player.retranslateLyric();
  assert.equal(player.lyric.lines[0].trans, undefined);
  assert.equal(rawCalls.length, 0, '关闭后不应请求 Bing');
  store.setSettings({ translateLyrics: true });
  await player.retranslateLyric();
  assert.equal(player.lyric.lines[0].trans, '译:Hello world');
});

await test('08 _loadLyric：Bing 失败时原文照常保留，不抛错', async () => {
  const orig = SOURCE_IMPL.trtest.lyric;
  SOURCE_IMPL.trtest.lyric = async () => ({ lrc: '[00:01.00]Hello world', tlyric: '' });
  bingFail = true;
  player._resolveToken = 3;
  player.current = { key: 'trtest:3', source: 'trtest', id: '3', name: 'x', artist: 'y' };
  await player._loadLyric(player.current);
  await sleep(60);
  bingFail = false;
  SOURCE_IMPL.trtest.lyric = orig;
  assert.equal(player.lyric.lines.length, 1);
  assert.equal(player.lyric.lines[0].text, 'Hello world');
  assert.equal(player.lyric.lines[0].trans, undefined);
});

/* ------------------------------------------------------------------ */
/* 04 进度条跳转需要 seek 事件                                           */
/* ------------------------------------------------------------------ */
await test('09 player.seek 设置 currentTime 后 emit seek（歌词据此重新居中）', () => {
  audioEl.duration = 120;
  let got = null;
  const off = player.on('seek', (ms) => { got = ms; });
  player.seek(45000);
  off();
  assert.equal(got, 45000);
  assert.ok(Math.abs(audioEl.currentTime - 45) < 0.001);
});

/* ------------------------------------------------------------------ */
/* 05 CSS / 源码契约                                                     */
/* ------------------------------------------------------------------ */
await test('10 胶囊开关使用主题色 --accent-fill，动效节奏放慢且 no-anim 有实际规则', () => {
  const comp = fs.readFileSync(path.join(ROOT, 'src/css/components.css'), 'utf8');
  assert.ok(comp.includes('.switch input:checked + .switch__track { background: var(--accent-fill); }'));
  const tok = fs.readFileSync(path.join(ROOT, 'src/css/tokens.css'), 'utf8');
  assert.ok(tok.includes('--dur-slow: 520ms'));
  assert.ok(tok.includes('--ease-emphasized'));
  const base = fs.readFileSync(path.join(ROOT, 'src/css/base.css'), 'utf8');
  assert.ok(base.includes('html.no-anim *'));
  const views = fs.readFileSync(path.join(ROOT, 'src/css/views.css'), 'utf8');
  assert.ok(views.includes('.np-lyric-jump'));
  assert.ok(views.includes('.np-lyric-trans'));
  assert.ok(views.includes('.np-lyrics.is-auto-scrolling'));
  assert.ok(!views.includes('.nowplaying .transport__btn.is-on { color: #0a84ff'));
});

await test('11 nowplaying 用容器中线计算居中（非 offsetTop*0.45），并订阅 seek', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/js/views/nowplaying.js'), 'utf8');
  assert.ok(src.includes("player.on('seek', onSeek)"));
  assert.ok(src.includes('getBoundingClientRect'));
  assert.ok(src.includes('is-jumpable'));
  assert.ok(src.includes('--np-lyric-pad'));
  assert.ok(!src.includes('offsetTop - box.clientHeight * 0.45'));
});

await test('12 Android：Json 保留嵌套原文、/api/raw 透传 headers、Proxy 允许覆盖 Content-Type', () => {
  const json = fs.readFileSync(path.join(ROOT, 'android/java/com/bmfreemusic/app/Json.java'), 'utf8');
  assert.ok(json.includes('out.put(key, src.substring(start, pos[0]));'));
  const ls = fs.readFileSync(path.join(ROOT, 'android/java/com/bmfreemusic/app/LocalServer.java'), 'utf8');
  assert.ok(ls.includes('String hdrRaw = p.get("headers");'));
  assert.ok(ls.includes('p.get("body"), extra)'));
  const proxy = fs.readFileSync(path.join(ROOT, 'android/java/com/bmfreemusic/app/Proxy.java'), 'utf8');
  const iDefault = proxy.indexOf('application/x-www-form-urlencoded; charset=UTF-8');
  const iExtra = proxy.indexOf('if (extraPairs != null)');
  assert.ok(iDefault > 0 && iExtra > iDefault, '默认 Content-Type 必须在自定义头之前设置，才能被覆盖');
});

await test('13 设置页有自动翻译开关，store 默认开启，启动时应用 no-anim', () => {
  const st = fs.readFileSync(path.join(ROOT, 'src/js/core/store.js'), 'utf8');
  assert.ok(st.includes('translateLyrics: true'));
  const settings = fs.readFileSync(path.join(ROOT, 'src/js/views/settings.js'), 'utf8');
  assert.ok(settings.includes('swTransLyric'));
  assert.ok(settings.includes('retranslateLyric'));
  const app = fs.readFileSync(path.join(ROOT, 'src/js/app.js'), 'utf8');
  assert.ok(app.includes("classList.toggle('no-anim', store.settings.animations === false)"));
});

console.log(`\n结果：${passed} 通过，${failures.length} 失败`);
if (failures.length) process.exit(1);
