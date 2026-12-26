/**
 * tests/verify-2.2.0.mjs — v2.2.0 新增功能的离线回归
 *
 * 运行：node tests/verify-2.2.0.mjs
 * 覆盖：简繁统一与搜索词排序（groupResults）、撞名不同曲的时长护栏（findAlternatives）、
 *       搜索结果音源栏默认折叠、B 站曲目跨平台歌词兜底、B 站标题清洗。
 * 不访问任何外部网络：音源实现全部用内存 mock 替换。
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ------------------------------------------------------------------ */
/* 最小浏览器环境                                                        */
/* ------------------------------------------------------------------ */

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
  createElement: () => ({ style: { setProperty() {} }, classList: { add() {}, remove() {}, toggle() {} }, appendChild() {} }),
  addEventListener() {},
  removeEventListener() {},
  body: { appendChild() {} },
  documentElement: { dataset: {}, style: { setProperty() {} }, classList: { toggle() {} }, setAttribute() {} },
  querySelector: () => null,
  querySelectorAll: () => [],
};
globalThis.fetch = async () => ({ ok: false, status: 502, headers: { get: () => '' }, text: async () => '' });

/* ------------------------------------------------------------------ */
/* 被测模块                                                             */
/* ------------------------------------------------------------------ */

const { store } = await import('../src/js/core/store.js');
const {
  SOURCE_IMPL,
  makeTrack,
  findAlternatives,
  getLyric,
  parseLrc,
  cleanBiliVideoTitle,
} = await import('../src/js/api/sources.js');
const { groupResults, queryMatchScore, toSimplified } = await import('../src/js/core/ranking.js');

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

const NET = { source: 'netease', name: '采石', artist: '万能青年旅店', duration: 536000 };
const neteaseTrack = makeTrack('netease', {
  id: '1805289454',
  name: '采石',
  artist: '万能青年旅店',
  album: '冀西南林路行',
  duration: 536000,
});

/* ------------------------------------------------------------------ */
/* 01–03 简繁统一与搜索词排序                                            */
/* ------------------------------------------------------------------ */

await test('01 toSimplified 把 QQ 的繁体曲名归一成简体', () => {
  assert.equal(toSimplified('採石 - 萬能青年旅店'), '采石 - 万能青年旅店');
  assert.equal(toSimplified('河北墨麒麟'), '河北墨麒麟');
});

await test('02 queryMatchScore：与搜索词完全同名为最高档', () => {
  const exact = makeTrack('netease', { id: '1', name: '河北墨麒麟', artist: '万能青年旅店', duration: 500000 });
  const other = makeTrack('netease', { id: '2', name: '星夜', artist: '万能青年旅店', duration: 300000 });
  assert.ok(queryMatchScore(exact, '河北墨麒麟') >= 1000);
  assert.equal(queryMatchScore(other, '河北墨麒麟'), 0);
});

await test('03 groupResults：与搜索词同名的曲目排在别的曲目之前（不受返回顺序影响）', () => {
  // 实测场景：搜「河北墨麒麟」时「星夜」先返回，也必须让「河北墨麒麟」排第一
  const list = [
    makeTrack('qq', { id: '12', name: '星夜', artist: '万能青年旅店', duration: 300000 }),
    makeTrack('netease', { id: '13', name: '河北墨麒麟', artist: '万能青年旅店', duration: 501000 }),
  ];
  const groups = groupResults(list, [], '河北墨麒麟');
  assert.equal(groups[0].name, '河北墨麒麟');
  assert.ok(groups[0].qscore > (groups[1].qscore || 0));
});

/* ------------------------------------------------------------------ */
/* 04–05 撞名不同曲的时长护栏                                            */
/* ------------------------------------------------------------------ */

await test('04 findAlternatives：同名但时长差 400 秒的撞名曲不再被当成同一首', async () => {
  const backup = SOURCE_IMPL.qq;
  const backupKugou = SOURCE_IMPL.kugou;
  const backupKuwo = SOURCE_IMPL.kuwo;
  store.setSettings({ enabledSources: ['netease', 'qq'], prefSources: ['qq'] });
  SOURCE_IMPL.qq = {
    search: async () => [
      makeTrack('qq', { id: 'wrong', name: '采石', artist: 'EMCP / 伊甸园的傀儡 / 牛子达', duration: 938000 }),
    ],
    resolve: async () => { throw new Error('不该到这里'); },
  };
  SOURCE_IMPL.kugou = null;
  SOURCE_IMPL.kuwo = null;
  try {
    const list = await findAlternatives(neteaseTrack);
    assert.deepEqual(list, [], '撞名曲（时长不符）不应进入换源候选');
  } finally {
    SOURCE_IMPL.qq = backup;
    SOURCE_IMPL.kugou = backupKugou;
    SOURCE_IMPL.kuwo = backupKuwo;
  }
  void NET;
});

await test('05 findAlternatives：时长吻合的跨平台版本仍然保留', async () => {
  const backup = SOURCE_IMPL.qq;
  store.setSettings({ enabledSources: ['netease', 'qq'], prefSources: ['qq'] });
  SOURCE_IMPL.qq = {
    search: async () => [
      makeTrack('qq', { id: 'right', name: '采石', artist: '万能青年旅店', duration: 535000 }),
    ],
    resolve: async () => { throw new Error('不测播放'); },
  };
  try {
    const list = await findAlternatives(neteaseTrack);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'right');
  } finally {
    SOURCE_IMPL.qq = backup;
  }
});

/* ------------------------------------------------------------------ */
/* 06 搜索结果音源栏默认折叠                                             */
/* ------------------------------------------------------------------ */

await test('06 搜索页音源栏默认折叠，展开面板样式齐全', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/js/views/search.js'), 'utf8');
  assert.match(js, /id="sourceFilterFold"/);
  assert.match(js, /id="sourceFilterToggle"/);
  assert.match(js, /id="sourceFilter" hidden/);
  assert.match(js, /syncFilterSummary/);
  const css = fs.readFileSync(path.join(ROOT, 'src/css/components.css'), 'utf8');
  assert.match(css, /\.src-fold__panel\[hidden\]\s*\{\s*display:\s*none/);
});

/* ------------------------------------------------------------------ */
/* 07–08 无歌词音源跨平台匹配歌词                                        */
/* ------------------------------------------------------------------ */

await test('07 getLyric：B 站曲目自动到网易云匹配到同步歌词', async () => {
  const backupNetease = SOURCE_IMPL.netease;
  const backupBili = SOURCE_IMPL.bilibili;
  SOURCE_IMPL.bilibili = { ...backupBili, lyric: async () => ({ lrc: '', tlyric: '' }) };
  SOURCE_IMPL.netease = {
    ...backupNetease,
    search: async () => [
      makeTrack('netease', { id: '1805289454', name: '采石', artist: '万能青年旅店', duration: 536000 }),
    ],
    lyric: async () => ({ lrc: '[00:00.000] 作词 : 姬赓\n[00:12.500] 崭新万物\n[00:20.000] 正上升幻灭如明星', tlyric: '' }),
  };
  try {
    const bili = makeTrack('bilibili', { bvid: 'BV16yewenEKD', name: '采石', artist: '万能青年旅店', duration: 535000 });
    const r = await getLyric(bili);
    assert.ok(parseLrc(r.lrc).length >= 3, '应拿到带时间轴的歌词');
    assert.equal(r.from, 'netease');
  } finally {
    SOURCE_IMPL.netease = backupNetease;
    SOURCE_IMPL.bilibili = backupBili;
  }
});

await test('08 getLyric：原源已有同步歌词时不做跨库搜索', async () => {
  const backupNetease = SOURCE_IMPL.netease;
  let searched = 0;
  SOURCE_IMPL.netease = {
    ...backupNetease,
    search: async () => { searched++; return []; },
    lyric: async () => ({ lrc: '[00:01.000] 第一句\n[00:05.000] 第二句', tlyric: '' }),
  };
  try {
    const r = await getLyric(makeTrack('netease', { id: '1877', name: '采石', artist: '万能青年旅店', duration: 536000 }));
    assert.equal(searched, 0);
    assert.equal(r.from, 'netease');
    assert.equal(parseLrc(r.lrc).length, 2);
  } finally {
    SOURCE_IMPL.netease = backupNetease;
  }
});

/* ------------------------------------------------------------------ */
/* 09 B 站视频标题清洗                                                   */
/* ------------------------------------------------------------------ */

await test('09 cleanBiliVideoTitle：剥离音质后缀并认出「歌手《歌名》」', () => {
  const a = cleanBiliVideoTitle('万能青年旅店《采石》Hi-res超强音质！', '某某UP主');
  assert.equal(a.name, '采石');
  assert.equal(a.artist, '万能青年旅店');
  assert.ok(!a.artistUnknown);

  const b = cleanBiliVideoTitle('万青《采石》“崭新万物，正上升幻灭如明星”', '某某UP主');
  assert.equal(b.name, '采石');
  assert.equal(b.artist, '万青');
});

/* ------------------------------------------------------------------ */

console.log('');
if (failures.length) {
  console.error('结果：' + passed + ' 通过，' + failures.length + ' 失败');
  process.exit(1);
}
console.log('结果：' + passed + ' 通过，0 失败');
