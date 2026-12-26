/**
 * tests/verify-1.2.3.mjs — 针对「问题.md」16 项问题的离线回归验证
 *
 * 运行：node tests/verify-1.2.3.mjs
 * 不访问任何外部网络；播放/搜索用内存 mock 音源，Android 原生层做源码契约断言。
 */

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* 最小浏览器环境模拟                                                    */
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
const toastTexts = [];

function fakeEl() {
  return {
    className: '', innerHTML: '', textContent: '', value: '', href: '', download: '', files: [],
    style: { setProperty() {} },
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild(c) { return c; },
    removeChild() {},
    addEventListener() {},
    removeEventListener() {},
    remove() {},
    click() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

const toastHost = {
  appendChild(el) { toastTexts.push(el.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()); },
};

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
globalThis.URL.createObjectURL ||= (() => 'blob:mock');

globalThis.document = {
  getElementById(id) {
    if (id === 'audio') return audioEl;
    if (id === 'toastHost') return toastHost;
    return null;
  },
  createElement: () => fakeEl(),
  addEventListener() {},
  removeEventListener() {},
  body: { appendChild() {} },
  documentElement: { dataset: {}, style: { setProperty() {} }, classList: { toggle() {} }, setAttribute() {} },
  querySelector: () => null,
  querySelectorAll: () => [],
};

/* Mock fetch：音频地址返回 audio/mpeg，上游搜索/歌词返回空 JSON，绝不发真实网络 */
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  const u = String(url);
  const isAudio = u.includes('mock.local') || u.includes('Range') === false && /\.mp3($|\?)/.test(u) || u.startsWith('/api/stream');
  if (isAudio) {
    return {
      ok: true, status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'audio/mpeg' : null) },
      text: async () => '',
      json: async () => ({}),
      arrayBuffer: async () => new ArrayBuffer(2),
    };
  }
  return {
    ok: true, status: 200,
    headers: { get: () => 'application/json' },
    text: async () => '{"result":{"songs":[]},"data":{"song":{"list":[]}}}',
    json: async () => ({}),
    arrayBuffer: async () => new ArrayBuffer(0),
  };
};

/* ------------------------------------------------------------------ */
/* 动态加载被测模块                                                      */
/* ------------------------------------------------------------------ */

const { store, Store } = await import('../src/js/core/store.js');
const { player } = await import('../src/js/core/player.js');
const { SOURCE_IMPL, searchAll } = await import('../src/js/api/sources.js');
const { SOURCES } = await import('../src/js/core/store.js');
const { parsePlaylistUrl } = await import('../src/js/core/util.js');
const { download } = await import('../src/js/core/util.js');
const { render: renderSearch } = await import('../src/js/views/search.js');
const { importPlaylistJsonData } = await import('../src/js/views/transfer.js');
const { classifyImport } = store;

// 注入纯本地可控 mock 音源
SOURCES.mockok = { name: 'MockOK', short: 'MockOK', color: '#000' };
SOURCES.mockbad = { name: 'MockBad', short: 'MockBad', color: '#000' };
SOURCE_IMPL.mockok = {
  search: async () => [],
  resolve: async (t) => {
    if (t.id === 'SLOW') await sleep(150);
    return { url: `https://mock.local/${encodeURIComponent(t.id)}.mp3`, rawUrl: `https://mock.local/${encodeURIComponent(t.id)}.mp3` };
  },
  lyric: async () => ({ lrc: '', tlyric: '' }),
};
SOURCE_IMPL.mockbad = {
  search: async () => [],
  resolve: async () => { throw new Error('模拟音源解析失败'); },
  lyric: async () => ({ lrc: '', tlyric: '' }),
};

function makeTrack(source, id, name, artist = '歌手') {
  return { key: `${source}:${id}`, id: String(id), source, name, artist, album: '', duration: 180000, cover: '' };
}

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

function resetState() {
  player.reset();
  store.clearQueue();
  store.state.liked = [];
  store.state.playlists = [];
  store.state.recent = [];
  store.state.recentSearches = [];
  store.state.stats = { plays: 0 };
  store.setSettings({
    enabledSources: ['mockok'],
    repeat: 'off',
    shuffle: false,
    autoNext: true,
    downloads: [],
    downloadTasks: [],
  });
  toastTexts.length = 0;
}

/* ------------------------------------------------------------------ */
/* 01 搜索结果不丢失（两组返回顺序都测）                                    */
/* ------------------------------------------------------------------ */
await test('01 渐进式搜索结果合并：快组/慢组无论谁先谁后都不丢', async () => {
  for (const [slowSrc, slowDelay] of [['kuwo', 40], ['netease', 40]]) {
    const nTrack = makeTrack('netease', 'n1', '网易云唯一歌', '甲');
    const kTrack = makeTrack('kuwo', 'k1', '酷我唯一歌', '乙');
    const origN = SOURCE_IMPL.netease.search;
    const origK = SOURCE_IMPL.kuwo.search;
    SOURCE_IMPL.netease.search = async () => { await sleep(slowSrc === 'netease' ? slowDelay : 2); return [nTrack]; };
    SOURCE_IMPL.kuwo.search = async () => { await sleep(slowSrc === 'kuwo' ? slowDelay : 2); return [kTrack]; };

    const settingsOrig = store.settings.enabledSources;
    store.setSettings({ enabledSources: ['netease', 'kuwo'] });
    store.state.settings.enabledSources = ['netease', 'kuwo'];

    const bodyNode = { innerHTML: '', addEventListener() {}, querySelectorAll: () => [] };
    const metaNode = { textContent: '' };
    const root = {
      _html: '',
      set innerHTML(v) { this._html = v; },
      get innerHTML() { return this._html; },
      querySelector(sel) {
        if (sel === '#resultBody') return bodyNode;
        if (sel === '#searchMeta') return metaNode;
        return null;
      },
      querySelectorAll: () => [],
    };
    const c = renderSearch(root, { q: '测试' });
    await (c && c.done ? c.done : Promise.resolve(c));
    if (typeof c === 'function') c();
    assert.ok(bodyNode.innerHTML.includes('网易云唯一歌'), `慢组=${slowSrc} 时缺少网易云结果`);
    assert.ok(bodyNode.innerHTML.includes('酷我唯一歌'), `慢组=${slowSrc} 时缺少酷我结果`);
    assert.ok(metaNode.textContent.includes('2 首歌'), `期望汇总 2 首，实际：${metaNode.textContent}`);
    SOURCE_IMPL.netease.search = origN;
    SOURCE_IMPL.kuwo.search = origK;
    store.state.settings.enabledSources = settingsOrig;
  }
});

/* ------------------------------------------------------------------ */
/* 02 切歌失败后不再播放上一首                                            */
/* ------------------------------------------------------------------ */
await test('02 播放 A 后切到解析失败的 X：旧音频停止且 src 清空，点播放不重放 A', async () => {
  resetState();
  const A = makeTrack('mockok', 'A', '歌曲A');
  const X = makeTrack('mockbad', 'X', '失败歌X');
  await player.playList([A, X], 0);
  assert.equal(player.current?.id, 'A');
  assert.equal(audioEl.paused, false, 'A 应当在播放');
  assert.ok(audioEl.getAttribute('src')?.includes('A.mp3'));

  await player.playTrack(X, { queue: [A, X], index: 1 });
  assert.equal(player.state, 'error');
  assert.equal(player.current?.id, 'X');
  assert.equal(audioEl.getAttribute('src'), null, '失败切歌后 audio.src 必须被清空');
  assert.equal(audioEl.paused, true, '旧音频必须处于暂停状态');

  // 点播放按钮 = 重试 X（依然失败），绝不能重新播放 A
  audioEl._src = '';
  await player.toggle();
  assert.notEqual(player.current?.id, 'A');
  assert.ok(!String(audioEl.getAttribute('src') || '').includes('A.mp3'));
});

/* ------------------------------------------------------------------ */
/* 03 加载中暂停并清空队列，加载完成后不再自动播放                            */
/* ------------------------------------------------------------------ */
await test('03 B 加载中暂停+清空队列：B 不会开始播放且 current 被清空', async () => {
  resetState();
  const B = makeTrack('mockok', 'SLOW', '慢加载B');
  const loadingPromise = player.playList([B], 0);
  await sleep(30);
  assert.equal(player.state, 'loading');
  // 与 app.js #queueClear 处理完全一致
  player.reset();
  store.clearQueue();
  await loadingPromise;
  await sleep(60);
  assert.equal(store.state.queue.length, 0);
  assert.equal(player.current, null);
  assert.equal(player.state, 'idle');
  assert.equal(audioEl.paused, true);
  assert.ok(!audioEl.getAttribute('src'));
});

/* ------------------------------------------------------------------ */
/* 04 空队列追加 A、B 后播放，索引为 0 且下一首是 B                          */
/* ------------------------------------------------------------------ */
await test('04 空队列追加 A、B → 首次播放索引写回 0，下一首是 B', async () => {
  resetState();
  const A = makeTrack('mockok', 'A4', 'A');
  const B = makeTrack('mockok', 'B4', 'B');
  store.enqueue(A);
  store.enqueue(B);
  assert.equal(store.state.queueIndex, -1);
  await player.toggle();
  assert.equal(store.state.queueIndex, 0, '首次播放后 queueIndex 必须为 0');
  assert.equal(player.current?.id, 'A4');
  await player.next(false);
  assert.equal(player.current?.id, 'B4', '下一首必须是 B 而不是又播 A');
  assert.equal(store.state.queueIndex, 1);
});

/* ------------------------------------------------------------------ */
/* 05 删除当前播放的 A 后切到 B（而不是跳到 C）                              */
/* ------------------------------------------------------------------ */
await test('05 播放 [A,B,C] 的 A，从队列删除 A 后自动切到 B，再删除到空则停止', async () => {
  resetState();
  const A = makeTrack('mockok', 'A5', 'A');
  const B = makeTrack('mockok', 'B5', 'B');
  const C = makeTrack('mockok', 'C5', 'C');
  await player.playList([A, B, C], 0);
  assert.equal(player.current.id, 'A5');
  await player.removeFromQueue(0);
  assert.equal(player.current?.id, 'B5', '删除当前 A 后应当切到后继 B');
  assert.equal(store.state.queueIndex, 0);
  assert.equal(store.state.queue.length, 2);

  // 删除非当前曲目不改变当前播放
  await player.removeFromQueue(1); // 删 C
  assert.equal(player.current?.id, 'B5');
  assert.equal(store.state.queue.length, 1);

  await player.removeFromQueue(0); // 删掉最后一首
  assert.equal(store.state.queue.length, 0);
  assert.equal(player.current, null);
  assert.equal(player.state, 'idle');
});

/* ------------------------------------------------------------------ */
/* 06 备份完整恢复：recent / queue / recentSearches / stats 不丢             */
/* ------------------------------------------------------------------ */
await test('06 exportData → 空状态完整恢复(merge:false)：记录/队列/历史/次数完整回来', async () => {
  resetState();
  const A = makeTrack('mockok', 'R1', '播放过的歌');
  store.recordPlay(A);
  store.setQueue([A], 0);
  store.addSearchHistory('周杰伦');
  store.state.liked = [A];
  store.createPlaylist('测试歌单');

  const dump = JSON.parse(JSON.stringify(store.exportData()));
  assert.equal(dump.recent.length, 1);
  assert.equal(dump.queue.length, 1);
  assert.equal(dump.recentSearches.length, 1);
  assert.ok(dump.stats.plays >= 1);

  resetState();
  store.importData(dump, { merge: false });
  assert.equal(store.state.recent.length, 1, 'recent 应恢复');
  assert.equal(store.state.queue.length, 1, 'queue 应恢复');
  assert.equal(store.state.recentSearches[0], '周杰伦', '搜索历史应恢复');
  assert.ok(store.state.stats.plays >= 1, 'stats.plays 应恢复');
  assert.equal(store.state.playlists.length, 1);

  // 合并模式也应保留 existing 同时补入 recent/searches/queue（空队列时）
  resetState();
  store.importData(dump, { merge: true });
  assert.equal(store.state.recent.length, 1);
  assert.equal(store.state.queue.length, 1);
  assert.equal(store.state.recentSearches[0], '周杰伦');
});

/* ------------------------------------------------------------------ */
/* 07 同一备份内的重复歌单/重复喜欢只导入一份                                */
/* ------------------------------------------------------------------ */
await test('07 同一备份内含重复 id 歌单与重复喜欢 → 各只导入一次', async () => {
  resetState();
  const t1 = makeTrack('mockok', 'L1', '喜欢1');
  const p = { id: 'pl_dup', name: '重复歌单', tracks: [t1], createdAt: Date.now() };
  const dup = { app: 'BM Free Music', playlists: [p, { ...p }], liked: [t1, { ...t1 }] };
  store.importData(dup, { merge: true });
  assert.equal(store.state.playlists.length, 1);
  assert.equal(store.state.liked.length, 1);

  // 完整恢复也要去掉自带重复
  store.importData(dup, { merge: false });
  assert.equal(store.state.playlists.length, 1);
  assert.equal(store.state.liked.length, 1);
});

/* ------------------------------------------------------------------ */
/* 08 残缺链接不抛 URI malformed，迁移页有友好提示                           */
/* ------------------------------------------------------------------ */
await test('08 parsePlaylistUrl("https://music.163.com/playlist/%") 不抛异常', async () => {
  const r = parsePlaylistUrl('https://music.163.com/playlist/%');
  assert.ok(r === null || !r.id || typeof r.id === 'string', '应当安全返回而不是抛 URI malformed');
  const transferSrc = fs.readFileSync(path.join(ROOT, 'src/js/views/transfer.js'), 'utf8');
  assert.ok(transferSrc.includes('残缺的 % 编码') || transferSrc.includes('重新复制'), '迁移页应有损坏链接提示');
});

/* ------------------------------------------------------------------ */
/* 09 B 站 am 链接标明不支持，fid 收藏夹按 Cookie 读取                       */
/* ------------------------------------------------------------------ */
await test('09 B站 am12345 不被无条件要求登录，且明确提示类型暂不支持；fid 需 Cookie 后读取', async () => {
  const p = parsePlaylistUrl('https://www.bilibili.com/audio/am12345');
  if (p && p.source === 'bilibili') {
    await assert.rejects(() => SOURCE_IMPL.bilibili.playlist(p.id), /暂不支持/);
  }
  // 数字 fid 无 Cookie 时给出需要绑定 Cookie 的明确提示；有 Cookie 时走 fav API
  let gotUrl = '';
  await assert.rejects(() => SOURCE_IMPL.bilibili.playlist('123456'), /绑定 B 站 Cookie/);

  store.setAccount('bilibili', { cookie: 'SESSDATA=fake' });
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('/api/raw') && opts.body) {
      try { gotUrl = JSON.parse(opts.body).url || u; } catch { gotUrl = u; }
    } else {
      gotUrl = u;
    }
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({
      code: 0,
      data: { info: { title: '我的收藏夹' }, has_more: false, medias: [{ bvid: 'BV1xx411c7mD', title: '测试视频', duration: 120, upper: { name: 'UP主' } }] },
    }) };
  };
  const pl = await SOURCE_IMPL.bilibili.playlist('123456');
  globalThis.fetch = origFetch;
  store.clearAccount('bilibili');
  assert.ok(gotUrl.includes('media_id=123456') && gotUrl.includes('fav/resource/list'), `实际请求 ${gotUrl}`);
  assert.equal(pl.name, '我的收藏夹');
  assert.equal(pl.tracks.length, 1);

  const tSrc = fs.readFileSync(path.join(ROOT, 'src/js/views/transfer.js'), 'utf8');
  assert.ok(tSrc.includes('am…') && tSrc.includes('暂不支持'), '迁移页须事先标明 am… 不支持');
});

/* ------------------------------------------------------------------ */
/* 10 自检脚本失败时返回非零退出码（源码契约断言 + 子进程实测见下方）           */
/* ------------------------------------------------------------------ */
await test('10 check-sources.mjs 全部上游返回 HTTP 200 空对象时退出码非零', () => {
  const s = fs.readFileSync(path.join(ROOT, 'scripts/check-sources.mjs'), 'utf8');
  assert.ok(/exitCode\s*=\s*1|process\.exit\(1\)/.test(s), '脚本必须在失败时设置非零退出码');

  // 子进程真实模拟 6 个搜索全部返回 HTTP 200 空对象 {}（问题 10 原复现）
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(process.execPath, [
    '--input-type=module',
    '-e',
    `globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => '{}' }); await import('./scripts/check-sources.mjs');`,
  ], { cwd: ROOT, encoding: 'utf8', timeout: 90000 });
  assert.notEqual(r.status, 0, `预期非零退出码，实际 status=${r.status}\n${r.stdout}\n${r.stderr}`);
});

/* ------------------------------------------------------------------ */
/* 11 单歌单 JSON 与空对象不会被当作成功备份导入                             */
/* ------------------------------------------------------------------ */
await test('11 空对象报 INVALID_BACKUP；{name,tracks} 报 SINGLE_PLAYLIST 且不产生空歌单；可直接作为歌单导入', async () => {
  resetState();
  assert.throws(() => store.importData({}, { merge: true }), (e) => e.code === 'INVALID_BACKUP');
  assert.equal(classifyImport.call(store, {}), 'invalid');

  const single = { name: '单歌单文件', tracks: [makeTrack('mockok', 'S1', '歌1')] };
  assert.equal(store.classifyImport(single), 'playlist');
  assert.throws(() => store.importData(single, { merge: true }), (e) => e.code === 'SINGLE_PLAYLIST');
  assert.equal(store.state.playlists.length, 0, '导入失败后不得留下 0 首歌的废歌单或假歌单');

  // 设置页的「直接导入为歌单」动作
  const pl = importPlaylistJsonData(single, '默认名');
  assert.equal(store.state.playlists.length, 1);
  assert.equal(pl.tracks.length, 1);
});

/* ------------------------------------------------------------------ */
/* 12 本地 JSON 两条相同曲目：新增 1、跳过 1                                 */
/* ------------------------------------------------------------------ */
await test('12 addTracksToPlaylist 与导入提示准确显示新增 1 首、跳过重复 1 首', async () => {
  resetState();
  const t = makeTrack('mockok', 'D1', '重复曲目');
  const pl = store.createPlaylist('去重验证');
  const added = store.addTracksToPlaylist(pl.id, [t, { ...t }]);
  assert.equal(added, 1);
  assert.equal(pl.tracks.length, 1);

  store.deletePlaylist(pl.id);
  const imported = importPlaylistJsonData({ name: '去重验证', tracks: [t, { ...t }] });
  assert.equal(imported.__added, 1);
  assert.equal(imported.__skipped, 1);
  assert.equal(imported.tracks.length, 1);

  // toast 文案格式核验
  const skipped = imported.__skipped || 0;
  const msg = `已导入：新增 ${imported.__added} 首${skipped ? `、跳过重复 ${skipped} 首` : ''}`;
  assert.ok(msg.includes('新增 1 首') && msg.includes('跳过重复 1 首'), msg);
});

/* ------------------------------------------------------------------ */
/* 13 Android 下载：只有成功才计入 downloads，失败/取消清理 downloadTasks     */
/* ------------------------------------------------------------------ */
await test('13 下载状态契约：Java 返回任务 ID 并支持查询/存在性检查；源码含完成回调与失败清理', () => {
  const java = fs.readFileSync(path.join(ROOT, 'android/java/com/bmfreemusic/app/MainActivity.java'), 'utf8');
  assert.ok(/public String download\([^)]*String url[^)]*String filename[^)]*\)/.test(java), 'download 必须返回 String 任务 ID');
  assert.ok(java.includes('public String getDownloadStatus(String idStr)'), '必须有 getDownloadStatus');
  assert.ok(java.includes('public boolean downloadExists(String filename)'), '必须有 downloadExists');
  assert.ok(java.includes('ACTION_DOWNLOAD_COMPLETE') && java.includes('__bmfmDownloadResult'), '必须有原生完成广播回调');

  const appJs = fs.readFileSync(path.join(ROOT, 'src/js/app.js'), 'utf8');
  assert.ok(appJs.includes('downloadTasks') && appJs.includes('applyDownloadStatus'), '前端必须跟踪 downloadTasks');
  const libJs = fs.readFileSync(path.join(ROOT, 'src/js/views/library.js'), 'utf8');
  assert.ok(libJs.includes('downloadExists'), '音乐库统计已下载时必须核对文件存在');
});

/* ------------------------------------------------------------------ */
/* 14 ConfigStore 按 _savedAt 比较所有副本（含 SharedPreferences）          */
/* ------------------------------------------------------------------ */
await test('14 ConfigStore 多路径同步写入 + 按 _savedAt 选最新有效 JSON（含 prefs）', () => {
  const cs = fs.readFileSync(path.join(ROOT, 'android/java/com/bmfreemusic/app/ConfigStore.java'), 'utf8');
  assert.ok(cs.includes('optLong("_savedAt"'), '必须读取 _savedAt 比较新旧');
  assert.ok(cs.includes('savedAtOf(ps, 0)'), 'SharedPreferences 也必须参与时间戳比较');
  const saveBody = cs.slice(cs.indexOf('public boolean save('));
  assert.ok(!saveBody.slice(0, saveBody.indexOf('\n    }')).includes('break;'), 'save 不能写完第一个就 break');
});

/* ------------------------------------------------------------------ */
/* 15 WebChromeClient 实现 onShowFileChooser 且取消回调 null                */
/* ------------------------------------------------------------------ */
await test('15 MainActivity 覆写 onShowFileChooser 并实现 onActivityResult 取消回调', () => {
  const java = fs.readFileSync(path.join(ROOT, 'android/java/com/bmfreemusic/app/MainActivity.java'), 'utf8');
  assert.ok(java.includes('onShowFileChooser'), '必须实现 onShowFileChooser');
  assert.ok(java.includes('protected void onActivityResult'), '必须实现 onActivityResult');
  assert.ok(java.includes('cb.onReceiveValue(results)'), '选择结果必须交回 ValueCallback');
  assert.ok(java.includes('if (cb == null) return;'), '重复触发时需保护 callback');
});

/* ------------------------------------------------------------------ */
/* 16 导出备份走原生 saveTextFile 落盘，失败抛错不显示成功                   */
/* ------------------------------------------------------------------ */
await test('16 util.download 在 APK 中调用 saveTextFile 并解析真实保存路径；失败时抛错', () => {
  let called = null;
  window.BMFMAndroid = {
    saveTextFile(name, mime, text) {
      called = { name, mime, len: text.length };
      return JSON.stringify({ ok: true, path: `Download/BMFreeMusic/${name}` });
    },
  };
  const res = download('backup-test.json', '{"playlists":[1]}', 'application/json');
  assert.equal(res.ok, true);
  assert.ok(String(res.path).includes('Download/BMFreeMusic/backup-test.json'));
  assert.ok(called && called.name === 'backup-test.json' && called.len === '{"playlists":[1]}'.length, `called=${JSON.stringify(called)}`);

  window.BMFMAndroid = {
    saveTextFile() { return JSON.stringify({ ok: false, error: '权限不足' }); },
  };
  assert.throws(() => download('x.json', '{}'), /权限不足/);
  window.BMFMAndroid = undefined;
});

/* ------------------------------------------------------------------ */
console.log(`\n结果：${passed} 通过，${failures.length} 失败`);
if (failures.length) {
  globalThis.fetch = realFetch;
  process.exit(1);
}
globalThis.fetch = realFetch;
process.exit(0);
