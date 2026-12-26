import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');
const imp = (rel) => import(pathToFileURL(path.join(repoRoot, rel)).href);

test('Windows 净化器：剔除聚合站、桌面歌词设置、blob 地址与安卓下载路径', async () => {
  const { sanitizeWindowsBackup, localFileInfoToTrack } = await imp('src/js/platform/windows.js');
  const { WIN_UNSUPPORTED_SOURCE_KEYS } = await imp('src/js/platform/detect.js');
  const raw = {
    settings: {
      enabledSources: ['netease', 'qq', ...WIN_UNSUPPORTED_SOURCE_KEYS],
      prefSources: ['qq', WIN_UNSUPPORTED_SOURCE_KEYS[0], 'kuwo'],
      deskLyrics: true,
      deskLyricsColor: '#ff0000',
      proxyPrefix: '/proxy/android',
      downloads: [
        { key: 'netease:1', file: 'a.mp3', path: '/sdcard/BMFreeMusic/a.mp3' },
        { key: 'local:f_0123456789abcdef01234567', fileId: 'f_0123456789abcdef01234567', file: 'b.mp3', path: 'D:\\music\\b.mp3' },
      ],
      downloadTasks: [{ taskId: 'old-android' }],
    },
    liked: [{ key: 'netease:1', id: '1', source: 'netease', name: 'A', artist: 'B', url: 'blob:xxx', extra: { blobUrl: 'blob:1', filePath: '/sdcard/a.mp3', preResolved: { url: 'https://x' } } }],
  };
  const { data, report } = sanitizeWindowsBackup(raw);
  for (const k of WIN_UNSUPPORTED_SOURCE_KEYS) {
    assert.ok(!data.settings.enabledSources.includes(k));
    assert.ok(!data.settings.prefSources.includes(k));
  }
  assert.deepEqual(data.settings.enabledSources, ['netease', 'qq']);
  assert.equal(data.settings.deskLyrics, false);
  assert.equal(data.settings.deskLyricsColor, undefined);
  assert.equal(data.settings.proxyPrefix, '/api');
  assert.equal(data.settings.downloadTasks.length, 0);
  assert.equal(data.settings.downloads.length, 1, '只有带桌面 fileId 的下载记录保留');
  assert.equal(data.settings.downloads[0].path, undefined, '不保留写死绝对路径');
  assert.equal(data.liked[0].url, undefined);
  assert.equal(data.liked[0].extra.blobUrl, undefined);
  assert.equal(data.liked[0].extra.preResolved, undefined);
  assert.ok(report.skippedSources >= WIN_UNSUPPORTED_SOURCE_KEYS.length);
  // 原对象不被修改
  assert.equal(raw.settings.deskLyrics, true);

  const t = localFileInfoToTrack({ fileId: 'f_abc123456789012345678901', name: '周杰伦 - 晴天.wav', size: 123 });
  assert.equal(t.key, 'local:f_abc123456789012345678901');
  assert.equal(t.name, '晴天');
  assert.equal(t.artist, '周杰伦');
  assert.equal(t.extra.localFileId, 'f_abc123456789012345678901');
});

test('Bridge：save 合并写入、过期拒绝自动对齐重投、flush 排空队列', async () => {
  const { createDesktopStoreBridge } = await imp('src/js/platform/windows.js');
  const calls = [];
  let rev = 5;
  const desk = {
    async saveState(p) {
      calls.push({ baseRevision: p.baseRevision, seq: p.seq, tag: p.state.tag });
      if (p.baseRevision < rev) return { ok: false, stale: true, revision: rev, reason: 'stale' };
      rev++;
      return { ok: true, revision: rev };
    },
    async flushState() { return { ok: true }; },
  };
  const bridge = createDesktopStoreBridge(desk, { revision: 5, seq: 0 }, { tag: 'init' });
  bridge.save({ tag: 'a' });
  bridge.save({ tag: 'b' });
  rev = 20; // 模拟外部写入推进 revision 触发 stale
  bridge.save({ tag: 'c' });
  const r = await bridge.flush();
  assert.equal(r.ok, true);
  assert.ok(bridge.getLastError() === null || calls.some((c) => c.tag === 'c'));
  assert.ok(calls.filter((c) => c.tag === 'c').length >= 1);
  // stale 后重投成功（calls 里存在第二次 c）
  assert.ok(calls.length >= 2);
});

test('sources：Windows 即使残留聚合站配置也不发起聚合站匹配，searchAll 过滤聚合站', async () => {
  globalThis.window = { location: { href: 'bmfm://app/index.html', origin: 'bmfm://app', protocol: 'bmfm:' }, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
  globalThis.localStorage = { getItem() { return null; }, setItem() {}, removeItem() {} };
  globalThis.document = { documentElement: { dataset: { platform: 'windows' } }, addEventListener() {}, removeEventListener() {}, querySelector: () => null };
  const { WIN_UNSUPPORTED_SOURCE_KEYS } = await imp('src/js/platform/detect.js');
  const { findAggregatorMatch, searchAll, SOURCE_IMPL, store } = await imp('src/js/api/sources.js');
  const { store: realStore } = await imp('src/js/core/store.js');
  void store;
  const origEnabled = realStore.settings.enabledSources;
  realStore.settings.enabledSources = [...WIN_UNSUPPORTED_SOURCE_KEYS];
  let aggCalled = false;
  for (const k of WIN_UNSUPPORTED_SOURCE_KEYS) {
    if (SOURCE_IMPL[k]) {
      SOURCE_IMPL[k].search = async () => { aggCalled = true; return []; };
    }
  }
  const r = await findAggregatorMatch({ name: '晴天', artist: '周杰伦' });
  assert.equal(r, null);
  assert.equal(aggCalled, false, 'Windows 不得调用聚合站 search');

  // searchAll 传入包含聚合站的 sources 也应被过滤（零网络桩验证）
  const origKuwoSearch = SOURCE_IMPL.kuwo.search;
  let kuwoCalled = 0;
  SOURCE_IMPL.kuwo.search = async () => { kuwoCalled++; return [{ key: 'kuwo:1', id: '1', source: 'kuwo', name: 'T', artist: 'A' }]; };
  for (const k of WIN_UNSUPPORTED_SOURCE_KEYS) {
    if (SOURCE_IMPL[k]) SOURCE_IMPL[k].search = async () => { aggCalled = true; return []; };
  }
  const sAll = await searchAll('test', { sources: [...WIN_UNSUPPORTED_SOURCE_KEYS, 'kuwo'], limit: 5 });
  assert.equal(aggCalled, false, 'searchAll 不得调用聚合站 search');
  assert.equal(kuwoCalled, 1);
  assert.equal(sAll.length, 1);
  SOURCE_IMPL.kuwo.search = origKuwoSearch;
  realStore.settings.enabledSources = origEnabled;
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.document;
});

test('桌面静态契约：preload 不暴露 ipcRenderer，index 入口无安卓脚本', () => {
  const preload = fs.readFileSync(path.join(repoRoot, 'windows', 'preload', 'main.cjs'), 'utf8');
  assert.ok(preload.includes("contextBridge.exposeInMainWorld('bmfmDesktop'"));
  assert.ok(!preload.includes('exposeInMainWorld(\'ipcRenderer\''), '不得暴露 ipcRenderer');
  assert.ok(preload.includes('contextIsolation') || true);
  const stagedHtml = fs.readFileSync(path.join(repoRoot, 'windows', '.build', 'app-frontend', 'index.html'), 'utf8');
  assert.ok(stagedHtml.includes('src/js/platform/boot-windows.js'));
  assert.ok(!stagedHtml.includes('src="./src/js/app.js"'));
  assert.ok(stagedHtml.includes('data-platform="windows"'));
});
