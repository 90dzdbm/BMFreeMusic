/**
 * Electron 进程内 E2E 运行器（由主进程在 BMFM_E2E=1 时加载执行）。
 * 使用真实 BrowserWindow、bmfm:// 自定义协议、IPC、本地文件流与唯一 audio 播放器。
 * 不使用 mock；完成后将 JSON 结果与截图写入 BMFM_E2E_OUT 目录，并干净退出进程。
 */
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const { createHash, X509Certificate } = require('node:crypto');
const assert = require('node:assert/strict');

function makeSineWav(freq, seconds, sampleRate = 44100) {
  const n = Math.floor(sampleRate * seconds);
  const dataSize = n * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * 12000);
    buf.writeInt16LE(v, 44 + i * 2);
  }
  return buf;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function verifyUpdateUI(BrowserWindow) {
  const view = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  try {
    await view.loadURL('bmfm://app/assets/icon-192.png');
    return await view.webContents.executeJavaScript(`(async () => {
      const install = 'https://github.com/90dzdbm/BMFreeMusic/releases/download/v3.0.1/BMFreeMusic-3.0.1-win-x64-setup.exe';
      const apk = 'https://github.com/90dzdbm/BMFreeMusic/releases/download/v3.0.1/BMFreeMusic-3.0.1.apk';
      const releases = 'https://github.com/90dzdbm/BMFreeMusic/releases';
      document.body.innerHTML = '<div id="modalHost"></div>';
      const opened = [];
      const installed = [];
      let desktopChecks = 0;
      let androidRequests = 0;
      let supplied = install;
      let shouldFail = false;
      window.bmfmDesktop = {
        checkUpdate: async () => {
          desktopChecks++;
          return { ok: !shouldFail, current: '3.0.0', latest: '3.0.1', hasUpdate: true,
            downloadUrl: supplied, releaseUrl: apk };
        },
        openUpdateLink: async (url) => { opened.push(url); return { ok: true }; }
      };
      window.BMFMAndroid = { updateApk: (url, filename) => installed.push({ url, filename }) };
      window.fetch = async () => {
        androidRequests++;
        return new Response(JSON.stringify({ version: '3.0.1', versionCode: 301, apk }));
      };
      const { initUpdateCheck, runUpdateCheck, checkUpdate } = await import('/src/js/api/update.js');
      const { store } = await import('/src/js/core/store.js');
      const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
      const button = (name) => [...document.querySelectorAll('.dialog__actions button')].find(el => el.textContent === name);
      store.settings.lastUpdateCheck = 0;
      initUpdateCheck();
      for (let i = 0; i < 120 && !button('下载 Windows 安装包'); i++) await wait(30);
      button('下载 Windows 安装包')?.click();
      const auto = desktopChecks === 1 && opened[0] === install;
      supplied = apk;
      await runUpdateCheck();
      const safeFallback = !!button('查看 Windows 发布页') && !button('立即更新') && !button('下载 Windows 安装包');
      button('查看 Windows 发布页')?.click();
      shouldFail = true;
      const failStatus = (await runUpdateCheck()).status;
      const windowsOnly = androidRequests === 0 && installed.length === 0;
      delete window.bmfmDesktop;
      await checkUpdate({ silent: false });
      button('立即更新')?.click();
      return { auto, safeFallback, opened, failStatus, windowsOnly, desktopChecks, androidRequests, installed, releases };
    })()`);
  } finally {
    view.destroy();
  }
}

async function verifyBrowserLibrary(BrowserWindow) {
  const root = path.resolve(__dirname, '../../..');
  const seed = {
    version: 1, _savedAt: 10, settings: { volume: 0.35 },
    liked: [{ source: 'fixture', id: 'seed', key: 'fixture:seed', name: 'Legacy fixture' }],
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/seed') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(`<script>localStorage.setItem('bmfm:state:v1', ${JSON.stringify(JSON.stringify(seed))})</script>`);
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json');
      res.end('{}');
      return;
    }
    if (url.pathname === '/index.html' || /^\/src\/(?:js|css)\/[a-z0-9_/-]+\.(?:js|css)$/i.test(url.pathname)) {
      const filename = path.join(root, url.pathname.slice(1));
      if (fs.existsSync(filename)) {
        const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
        res.setHeader('Content-Type', mime[path.extname(filename)] + '; charset=utf-8');
        res.end(fs.readFileSync(filename));
        return;
      }
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const view = new BrowserWindow({ show: false, webPreferences: { partition: 'v3-browser-fixture' } });
  view.webContents.session.webRequest.onBeforeRequest((request, callback) => {
    callback({ cancel: /^https?:/.test(request.url) && !request.url.startsWith(origin + '/') });
  });
  const openApp = async () => {
    await view.loadURL(origin + '/index.html');
    for (let i = 0; i < 40; i++) {
      if (await view.webContents.executeJavaScript("!!document.getElementById('startupPanel')?.hidden")) return;
      await sleep(50);
    }
    throw new Error('Browser fixture did not start');
  };
  try {
    await view.loadURL(origin + '/seed');
    await openApp();
    const initial = await view.webContents.executeJavaScript(`(async () => {
      const { store } = window.bmfm;
      const migrated = store.state.liked[0]?.key;
      const volume = window.bmfm.player.audio.volume;
      store.toggleLike({ source: 'fixture', id: 'new', key: 'fixture:new' });
      const saved = await store.flush();
      const { cacheLyric, lyricCacheUsage } = await import('/src/js/core/lyrics/cache.js');
      cacheLyric('fixture', { lrc: '[00:01] Synthetic', tlyric: '', from: 'fixture' });
      if (!(await lyricCacheUsage())) throw new Error('Lyric cache did not persist');
      return { migrated, volume, saved, legacy: localStorage.getItem('bmfm:state:v1') };
    })()`);
    await openApp();
    const count = await view.webContents.executeJavaScript('window.bmfm.store.state.liked.length');
    const cache = await view.webContents.executeJavaScript(`(async () => {
      const { cachedLyric, cacheLyric, clearLyricCache, lyricCacheGeneration, lyricCacheUsage } =
        await import('/src/js/core/lyrics/cache.js');
      const persisted = await cachedLyric('fixture');
      const generation = lyricCacheGeneration();
      await clearLyricCache();
      cacheLyric('late', { lrc: '[00:01] Late' }, generation);
      return { persisted: persisted?.lrc === '[00:01] Synthetic', bytes: await lyricCacheUsage(),
        late: await cachedLyric('late'), count: window.bmfm.store.state.liked.length };
    })()`);
    const backup = await view.webContents.executeJavaScript(`(async () => {
      const { store } = window.bmfm;
      const repository = store.localBackups;
      const now = await repository.createBackup('daily');
      const same = await repository.createBackup('daily');
      const preview = store.inspectImport({ liked: [] });
      store.toggleLike({ source: 'fixture', id: 'late', key: 'fixture:late' });
      const changed = await store.commitImportPreview(preview, { merge: false });
      const restored = await store.commitImportPreview(store.inspectImport({ liked: [] }), { merge: false });
      const entries = await repository.listBackups();
      const protection = await repository.readBackup(entries.find(entry => entry.kind === 'restore').id);
      return { daily: now === same, changed: changed.status, restored: restored.status,
        final: store.state.liked.length, protectedCount: protection.state.liked.length };
    })()`);
    return { ...initial, count, backup, cache, legacyUntouched: JSON.stringify(seed) === initial.legacy };
  } finally {
    view.destroy();
    server.close();
  }
}

async function verifyRemotePlayback(ctx, runJs) {
  const { address, cert } = await ctx.startRemoteFixture();
  let token;
  const expected = new X509Certificate(cert);
  const agent = new https.Agent();
  agent.createConnection = (options, callback) => {
    const socket = tls.connect({ ...options, rejectUnauthorized: false });
    const failed = (error) => callback(error);
    socket.once('error', failed);
    socket.once('secureConnect', () => {
      socket.removeListener('error', failed);
      const leaf = socket.getPeerX509Certificate();
      const trusted = leaf?.raw.equals(expected.raw) && leaf.checkIP(address.host)
        && Date.parse(leaf.validFrom) <= Date.now() && Date.parse(leaf.validTo) > Date.now();
      if (!trusted) {
        socket.destroy();
        callback(new Error('Remote fixture certificate did not match'));
        return;
      }
      callback(null, socket);
    });
  };
  const call = (route, payload) => new Promise((resolve, reject) => {
    const binary = Buffer.isBuffer(payload);
    const request = https.request({
      host: address.host, port: address.port, path: route, agent,
      method: binary ? 'PUT' : payload ? 'POST' : 'GET',
      headers: {
        ...(binary ? { 'Content-Type': 'application/octet-stream', 'Content-Length': payload.length }
          : payload ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => {
        try { resolve({ status: response.statusCode, data: JSON.parse(body) }); }
        catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
    request.setTimeout(6000, () => request.destroy(new Error('Remote fixture timed out')));
    request.end(binary ? payload : payload ? JSON.stringify(payload) : undefined);
  });
  try {
    assert.equal((await call('/playback')).status, 401);
    const invitation = await runJs('window.bmfmDesktop.remoteInvite()');
    const claim = await call('/pair/claim', { code: invitation.code, name: 'E2E phone' });
    assert.equal(claim.status, 200);
    const { id, claim: proof } = claim.data;
    assert.equal((await call('/pair/finish', { id, claim: proof })).status, 403);
    assert.equal(await runJs(`window.bmfmDesktop.confirmRemote(${JSON.stringify(id)}, true)`), true);
    const paired = await call('/pair/finish', { id, claim: proof });
    assert.equal(paired.status, 200);
    token = paired.data.token;
    const { data: snapshot } = await call('/playback');
    assert.ok(snapshot.current?.entryId);
    const command = {
      sessionId: snapshot.sessionId, entryId: snapshot.entryId, expectedRevision: snapshot.revision,
      type: 'pause', commandId: 'fixture-pause',
    };
    await runJs(`(() => {
      const player = window.bmfm.player;
      const pause = player.pause;
      window.remoteFixturePauses = 0;
      player.pause = function (...args) {
        window.remoteFixturePauses++;
        return pause.apply(this, args);
      };
      window.restoreRemoteFixturePause = () => {
        player.pause = pause;
        delete window.restoreRemoteFixturePause;
        delete window.remoteFixturePauses;
      };
    })()`);
    try {
      const pause = await call('/playback/command', command);
      assert.equal(pause.data.accepted, true);
      assert.equal(pause.data.snapshot.intent, 'pause');
      const repeated = await call('/playback/command', command);
      assert.equal(repeated.data.accepted, true);
      assert.equal(await runJs('window.remoteFixturePauses'), 1);
    } finally { await runJs('window.restoreRemoteFixturePause()'); }
    assert.equal((await call('/playback/command', { ...command, commandId: 'old-next', type: 'next' })).data.accepted, false);

    await runJs('window.bmfm.player.resume()');
    const { data: playing } = await call('/playback');
    assert.equal(playing.intent, 'play');
    const offer = await call('/handoff/offer', {
      sessionId: playing.sessionId, entryId: playing.entryId, expectedRevision: playing.revision,
    });
    assert.equal(offer.status, 200);
    assert.equal((await call('/playback')).data.intent, 'play');
    const localRef = offer.data.queue.find((entry) => entry.entryId === offer.data.currentEntryId).track;
    assert.match(localRef.contentId, /^sha256:[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(offer.data), /fileId|fileName|content:\/\//);
    const ready = await call('/handoff/ready', { transferId: offer.data.transferId });
    assert.equal(ready.data.intent, 'play');
    assert.equal((await call('/playback')).data.intent, 'pause');
    assert.deepEqual((await call('/handoff/ready', { transferId: offer.data.transferId })).data, ready.data);
    assert.equal((await call('/handoff/finish', { transferId: offer.data.transferId })).data.accepted, true);

    const registered = await runJs('window.__e2eTracks[0].extra.localFileId');
    const contentId = await ctx.library.localContentId(registered);
    assert.match(contentId, /^sha256:[a-f0-9]{64}$/);
    const reverse = {
      transferId: 'fixture-phone-handoff', expiresAt: Date.now() + 30000, currentEntryId: 'fixture-phone-entry',
      queue: [{ entryId: 'fixture-phone-entry', track: { source: 'local', contentId },
        name: 'Synthetic file' }],
      positionMs: 900, intent: 'play', mode: { repeat: 'off', shuffle: false, rate: 1 },
    };
    assert.equal((await call('/handoff/push', reverse)).data.accepted, true);
    const transferId = reverse.transferId;
    assert.equal((await call('/handoff/status', { transferId })).data.phase, 'approval');
    assert.equal(await runJs(`(() => {
      const button = [...document.querySelectorAll('.dialog__actions button')].find(el => el.textContent === '接收');
      button?.click();
      return !!button;
    })()`), true);
    let phase;
    for (let i = 0; i < 20; i++) {
      phase = (await call('/handoff/status', { transferId })).data.phase;
      if (phase !== 'preparing') break;
      await sleep(100);
    }
    assert.equal(phase, 'ready');
    const final = { transferId, positionMs: 1200, intent: 'play' };
    assert.equal((await call('/handoff/commit', final)).data.phase, 'completed');
    const { data: resumed } = await call('/playback');
    assert.equal(resumed.entryId, reverse.currentEntryId);
    assert.equal(resumed.intent, 'play');
    assert.ok(Math.abs(resumed.positionMs - final.positionMs) < 1000);
    assert.equal((await call('/handoff/commit', final)).data.phase, 'completed');

    const payload = makeSineWav(240, 0.1);
    const receipt = { id: 'fixture-upload', name: 'received.wav', bytes: payload.length,
      sha256: createHash('sha256').update(payload).digest('hex') };
    const destination = path.join(process.env.BMFM_E2E_OUT, receipt.name);
    assert.equal((await call('/files/offer', receipt)).data.phase, 'pending');
    assert.equal((await call('/files/upload/' + receipt.id, payload)).status, 409);
    const dialog = require('electron').dialog;
    const save = dialog.showSaveDialog;
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
    try {
      assert.equal(await runJs('window.bmfmDesktop.acceptRemoteFile("fixture-upload")'), true);
    } finally { dialog.showSaveDialog = save; }
    assert.equal((await call('/files/upload/' + receipt.id, payload)).data.phase, 'saved');
    assert.deepEqual(fs.readFileSync(destination), payload);

    assert.equal(await runJs(`window.bmfmDesktop.revokeRemote(${JSON.stringify(id)})`), true);
    assert.equal((await call('/playback')).status, 401);
    return { pausedOnlyAfterReady: true, duplicateIgnored: true, fileSaved: true, revoked: true };
  } finally {
    agent.destroy();
    await runJs('window.bmfmDesktop.stopRemote()');
  }
}

module.exports = async function runInApp(ctx) {
  const outDir = path.resolve(process.env.BMFM_E2E_OUT || path.join(process.cwd(), '.build', 'e2e-out'));
  fs.mkdirSync(outDir, { recursive: true });
  const pass = Number(process.env.BMFM_E2E_PASS || 1);
  const legacyCheckpoint = process.env.BMFM_E2E_LEGACY_CHECKPOINT === '1';
  const steps = [];
  let failed = false;

  const record = (name, ok, detail) => {
    steps.push({ name, ok: !!ok, detail });
    console.log(`[E2E][pass${pass}] ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + JSON.stringify(detail).slice(0, 400) : ''}`);
    if (!ok) failed = true;
  };

  const finish = async () => {
    const result = { ok: !failed, pass, version: require('electron').app.getVersion(), steps, at: new Date().toISOString() };
    fs.writeFileSync(path.join(outDir, `e2e-pass${pass}.json`), JSON.stringify(result, null, 2), 'utf8');
    try { await ctx.stateService.flush(); } catch { /* noop */ }
    try { ctx.shellCtl.markQuitting(); } catch { /* noop */ }
    setTimeout(() => { ctx.app.quit(); setTimeout(() => process.exit(failed ? 2 : 0), 4000).unref(); }, 150);
  };

  try {
    const win = ctx.getWindow();
    if (!win) throw new Error('主窗口不存在');

    // 等待前端启动完成（store + player + bmfmDesktop 就绪）
    let booted = false;
    for (let i = 0; i < 100; i++) {
      try {
        booted = await win.webContents.executeJavaScript(
          '!!(window.bmfm && window.bmfm.store && window.bmfm.player && window.bmfmDesktop && window.__BMFM_WINDOWS_STORE__)'
        );
      } catch { booted = false; }
      if (booted) break;
      await sleep(200);
    }
    record('桌面版启动并暴露 bmfm / bmfmDesktop', booted);
    if (!booted) return finish();

    const runJs = (code) => win.webContents.executeJavaScript(code, true);
    const startup = await runJs(`(() => ({
      data: window.bmfmStartup.timings(),
      viewReady: !!document.querySelector('#view .hero'),
      overlayHidden: document.getElementById('startupPanel').hidden,
    }))()`);
    record('启动计时记录首页可操作阶段', startup.viewReady && startup.overlayHidden
      && Number.isFinite(startup.data.interactive) && startup.data.interactive >= startup.data.data, startup);

    // 1. 平台标记与渲染层安全边界
    const sec = await runJs(`({
      platform: document.documentElement.dataset.platform,
      hasRequire: typeof window.require !== 'undefined',
      hasProcess: typeof window.process !== 'undefined',
      hasIpc: typeof window.ipcRenderer !== 'undefined',
      hasBridge: typeof window.bmfmDesktop !== 'undefined',
      audioCount: document.querySelectorAll('audio').length,
      url: location.href,
      verText: (document.body.innerText.match(/0\\.1\\.0-preview\\.1/g) || []).length,
    })`);
    record('渲染层隔离（无 require/process/ipcRenderer）且 data-platform=windows',
      sec.platform === 'windows' && !sec.hasRequire && !sec.hasProcess && !sec.hasIpc && sec.hasBridge && sec.url.startsWith('bmfm://app/'), sec);
    record('主窗口只有一个 <audio> 元素', sec.audioCount === 1, { audioCount: sec.audioCount });
    if (pass === 1) {
      const sponsor = await runJs(`(async () => {
        const home = document.querySelectorAll('a[href="#/sponsor"]').length;
        location.hash = '#/settings';
        for (let i = 0; i < 40 && !document.querySelector('a[href="#/sponsor"]'); i++) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        const link = document.querySelector('a[href="#/sponsor"]');
        const settings = document.querySelectorAll('a[href="#/sponsor"]').length;
        link?.click();
        for (let i = 0; i < 40 && !document.querySelector('.sponsor-page'); i++) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        return { home, settings, sources: document.querySelector('.sponsor-fact__num')?.textContent };
      })()`);
      record('赞助入口仅在设置页，赞助页合计 Windows 支持的 25 个音源',
        sponsor.home === 0 && sponsor.settings === 1 && sponsor.sources === '25', sponsor);

      const search = await runJs(`(async () => {
        const { store, player } = window.bmfm;
        const { SOURCE_IMPL } = await import('/src/js/api/sources.js');
        const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        const poll = async (predicate) => {
          for (let i = 0; i < 100; i++) {
            const found = predicate();
            if (found) return found;
            await wait(20);
          }
          return null;
        };
        const stopWaiting = (ms, signal) => new Promise((resolve, reject) => {
          const timeout = setTimeout(resolve, ms);
          signal.addEventListener('abort', () => {
            cancelled++;
            clearTimeout(timeout);
            reject(new DOMException('fixture cancelled', 'AbortError'));
          }, { once: true });
        });
        const searchSources = ['netease', 'kugou'];
        const formerSearch = searchSources.map((source) => SOURCE_IMPL[source].search);
        const formerSettings = {
          enabledSources: store.settings.enabledSources,
          precheckMode: store.settings.precheckMode,
          virtualSearchResults: store.settings.virtualSearchResults,
        };
        const formerPlay = player.playList;
        let cancelled = 0;
        let count = 0;
        let clicked = null;
        const rows = () => Array.from(document.querySelectorAll('#resultBody .track[data-gkey]'));
        const main = document.getElementById('main');
        const visible = () => {
          const view = main.getBoundingClientRect();
          return rows().find((row) => row.getBoundingClientRect().bottom > view.top &&
            row.getBoundingClientRect().top < view.bottom);
        };
        try {
          Object.assign(store.settings, { enabledSources: searchSources, precheckMode: 'off' });
          searchSources.forEach((source) => {
            SOURCE_IMPL[source].search = async (keyword, { signal }) => {
              count++;
              const slow = source === 'kugou';
              await stopWaiting(keyword === 'fixture-9' ? (slow ? 620 : 20) : 450, signal);
              return Array.from({ length: slow ? 100 : 1000 }, (_, offset) => {
                const id = String(offset + (slow ? 1000 : 0)).padStart(4, '0');
                return { source, id, key: source + ':' + id, name: 'Fixture ' + id,
                  artist: 'Synth Test', duration: 1000, cover: 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBA==' };
              });
            };
          });
          for (let i = 0; i < 10; i++) {
            location.hash = '#/search?q=fixture-' + i;
            await wait(12);
          }
          await poll(() => rows().length);
          const firstMounted = rows().length;
          main.scrollTop = 18000;
          const mid = await poll(() => {
            const row = visible();
            return Number(row?.dataset.index) > 100 && row;
          });
          const beforeAppend = mid?.dataset.gkey;
          await poll(() => rows()[0]?.getAttribute('aria-setsize') === '1100');
          const afterAppend = visible()?.dataset.gkey;
          main.scrollTop = main.scrollHeight;
          const tail = await poll(() => rows().find(row => row.getAttribute('aria-posinset') === '1100'));
          const tailMounted = rows().length;
          player.playList = (queue, index) => { clicked = queue[index]?.key; };
          tail?.querySelector('.track__main')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
          const tailKey = tail?.dataset.key;
          const lastVisible = visible();
          const savedKey = lastVisible?.dataset.gkey;
          const savedOffset = lastVisible?.getBoundingClientRect().top - main.getBoundingClientRect().top;
          location.hash = '#/settings';
          await poll(() => !document.querySelector('#resultBody'));
          history.back();
          await poll(() => rows()[0]?.getAttribute('aria-setsize') === '1100');
          await poll(() => visible()?.dataset.gkey === savedKey);
          const restored = visible();
          const restoredOffset = restored?.getBoundingClientRect().top - main.getBoundingClientRect().top;
          location.hash = '#/search?q=fixture-away';
          await wait(60);
          location.hash = '#/settings';
          await wait(500);
          const settingsStayed = !document.querySelector('#resultBody') && document.getElementById('topbarTitle').textContent === '设置';
          store.settings.virtualSearchResults = false;
          location.hash = '#/search?q=fixture-9';
          const pager = await poll(() => {
            const element = document.getElementById('resultsPager');
            return element && !element.hidden && element;
          });
          const pageSize = rows().length;
          pager?.querySelector('[data-results-page="1"]').click();
          const secondPage = rows()[0]?.getAttribute('aria-posinset') === '51';
          location.hash = '#/settings';
          await poll(() => !document.querySelector('#resultBody'));
          return { firstMounted, tailMounted, beforeAppend, afterAppend, clicked, tailKey, savedKey,
            restored: restored?.dataset.gkey, offsetDelta: Math.abs(restoredOffset - savedOffset), cancelled, count,
            settingsStayed, pageSize, secondPage };
        } finally {
          searchSources.forEach((source, index) => { SOURCE_IMPL[source].search = formerSearch[index]; });
          Object.assign(store.settings, formerSettings);
          player.playList = formerPlay;
        }
      })()`);
      record('搜索快速导航取消旧请求，千行窗口保持阅读锚点和播放目标',
        search.firstMounted > 0 && search.firstMounted < 100 && search.tailMounted < 100 &&
          search.beforeAppend && search.beforeAppend === search.afterAppend && search.tailKey &&
          search.clicked === search.tailKey && search.savedKey && search.savedKey === search.restored &&
          search.offsetDelta < 3 && search.cancelled >= 12 && search.settingsStayed && search.pageSize === 50 &&
          search.secondPage, search);
    }

    // 非受信来源窗口调用特权 IPC 必须被拒绝
    const { BrowserWindow } = require('electron');
    const evilWin = new BrowserWindow({
      show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false },
    });
    await evilWin.loadURL('data:text/html,<html><body>untrusted</body></html>');
    const evilResults = await evilWin.webContents.executeJavaScript(`
      (async () => {
        const ipc = require('electron').ipcRenderer;
        const out = {};
        try { await ipc.invoke('bmfm:get-capabilities'); out.cap = 'ALLOWED'; } catch (e) { out.cap = String(e.message || e); }
        try { await ipc.invoke('bmfm:quit-app'); out.quit = 'ALLOWED'; } catch (e) { out.quit = String(e.message || e); }
        try { await ipc.invoke('bmfm:export-backup', '{}'); out.exp = 'ALLOWED'; } catch (e) { out.exp = String(e.message || e); }
        return out;
      })()
    `);
    evilWin.destroy();
    record('非 bmfm://app 来源的 IPC 全部拒绝',
      evilResults.cap.includes('拒绝非主窗口来源') && evilResults.quit.includes('拒绝非主窗口来源') && evilResults.exp.includes('拒绝非主窗口来源'),
      evilResults);

    // 协议静态目录防穿越 & 非 app host 拒绝
    const protoChecks = await runJs(`(async () => {
      const r1 = await fetch('/%2e%2e/%2e%2e/package.json');
      const t1 = await r1.text();
      let r2Status = 0;
      try { const r2 = await fetch('bmfm://evilhost/index.html'); r2Status = r2.status; } catch (e) { r2Status = -1; }
      const r3 = await fetch('/index.html');
      return { pStatus: r1.status, leaked: t1.includes('"devDependencies"'), evilHost: r2Status, indexStatus: r3.status };
    })()`);
    record('bmfm:// 协议防路径穿越与非法 host', protoChecks.pStatus === 404 && !protoChecks.leaked && protoChecks.evilHost === 403 && protoChecks.indexStatus === 200, protoChecks);

    if (pass === 1) {
      const browserLibrary = await verifyBrowserLibrary(BrowserWindow);
      record('在线歌词磁盘缓存重载后可读，清理保留收藏并拒绝旧请求回填',
        browserLibrary.cache.persisted && browserLibrary.cache.bytes === 0 &&
          browserLibrary.cache.late === null && browserLibrary.cache.count === 2, browserLibrary.cache);
      const coverUrl = 'https://example.invalid/bmfm-cover-fixture.png';
      const fixtureCover = path.resolve(__dirname, '../../assets/icon-512.png');
      const imageBytes = fs.readFileSync(fixtureCover);
      const coverKey = ctx.coverCache.key(coverUrl, '', 96);
      ctx.coverCache.put(coverKey, imageBytes, ctx.coverCache.generation);
      const cacheUi = await runJs(`(async () => {
        const { store } = window.bmfm;
        const prior = location.hash;
        const liked = JSON.stringify(store.state.liked);
        const response = await fetch('/api/img?' + new URLSearchParams({ u: ${JSON.stringify(coverUrl)}, size: '96' }));
        const cacheHit = response.ok && response.headers.get('Content-Type') === 'image/png'
          && (await response.arrayBuffer()).byteLength === ${imageBytes.length};
        location.hash = '#/settings/data';
        const until = Date.now() + 5000;
        const waitFor = async (predicate) => {
          while (Date.now() < until) {
            if (predicate()) return true;
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          return false;
        };
        const text = () => document.getElementById('coverCacheUsage')?.textContent;
        const initial = await waitFor(() => text() === '${(imageBytes.length / 1048576).toFixed(2)} / 64 MiB'
          && !document.getElementById('clearCoverCache')?.disabled);
        if (initial) document.getElementById('clearCoverCache').click();
        const cleared = await waitFor(() => text() === '0.00 / 64 MiB');
        const retained = JSON.stringify(store.state.liked) === liked;
        location.hash = prior || '#/discover';
        return { initial, cleared, cacheHit, retained };
      })()`);
      record('封面缓存命中图片代理，设置清理保留收藏',
        Object.values(cacheUi).every(Boolean) && ctx.coverCache.get(coverKey) === null, cacheUi);
      record('浏览器启动迁移旧库，保留原副本，重载读取 IndexedDB',
        browserLibrary.migrated === 'fixture:seed' && browserLibrary.volume === 0.35 &&
          browserLibrary.saved.backend === 'indexeddb' && browserLibrary.saved.status === 'saved' &&
          browserLibrary.count === 2 && browserLibrary.legacyUntouched, { ...browserLibrary, legacy: undefined });
      record('浏览器每日备份去重，旧预览失效，恢复前保存最新曲库',
        browserLibrary.backup.daily && browserLibrary.backup.changed === 'changed' &&
          browserLibrary.backup.restored === 'saved' && browserLibrary.backup.final === 0 &&
          browserLibrary.backup.protectedCount === 3, browserLibrary.backup);

      const libraryMigration = await runJs(`(async () => {
        const { openBrowserLibrary } = await import('/src/js/core/storage/browser-db.js');
        const a = { key: 'fixture:A', source: 'fixture', id: 'A', name: 'Synthetic A' };
        const b = { key: 'fixture:B', source: 'fixture', id: 'B', name: 'Synthetic B' };
        const legacy = {
          version: 1, _savedAt: 99,
          queue: [a, b, a], queueEntryIds: ['one', 'two', 'three'], queueIndex: 2,
          playlists: [{ id: 'p1', name: 'Same name', tracks: [a, b, a] }, { id: 'p2', name: 'Same name', tracks: [b] }],
          liked: [a], recent: [{ ...b, playedAt: 100 }],
          settings: { lyricOffsets: { fixture: 500 } }, accounts: { fixture: { cookie: 'synthetic-legacy-cookie' } },
        };
        const first = await openBrowserLibrary();
        const migrated = await first.migrate(legacy, legacy);
        const repeated = await first.migrate(legacy, legacy);
        const snapshot = await first.read();
        let rejected = false;
        try { await first.save({ ...legacy, _savedAt: 101, queueEntryIds: ['one', 'one', 'three'] }); }
        catch { rejected = true; }
        const second = await openBrowserLibrary();
        const recovered = await second.read();
        await first.save({ ...snapshot, _savedAt: 102, liked: [a, b] });
        let stale = false;
        try { await second.save({ ...snapshot, _savedAt: 103, liked: [] }); }
        catch { stale = true; }
        const final = await second.read();
        await second.saveCheckpoint({ entryId: 'three', positionMs: 2200 });
        const checkpoint = await first.readCheckpoint();
        const sanitized = await new Promise((resolve, reject) => {
          const request = indexedDB.open('bmfm-library');
          request.onerror = () => reject(request.error);
          request.onsuccess = () => {
            const db = request.result;
            const read = db.transaction('migration_backup').objectStore('migration_backup').get('localstorage:v1');
            read.onerror = () => { db.close(); reject(read.error); };
            read.onsuccess = () => { db.close(); resolve(!JSON.stringify(read.result).includes('synthetic-legacy-cookie')); };
          };
        });
        first.close();
        second.close();
        return { migrated, repeated, rejected, stale, sanitized, same: JSON.stringify(snapshot) === JSON.stringify(recovered),
          queue: recovered.queue.map((track) => track.id).join(','), selected: recovered.queueIndex,
          playlists: recovered.playlists.length, liked: final.liked.length, offset: recovered.settings.lyricOffsets.fixture,
          checkpointOk: checkpoint.entryId === 'three' && checkpoint.positionMs === 2200 };
      })()`);
      record('IndexedDB 迁移、事务回滚、过期写入与保护备份',
        libraryMigration.migrated && !libraryMigration.repeated && libraryMigration.rejected && libraryMigration.stale &&
          libraryMigration.sanitized && libraryMigration.same && libraryMigration.queue === 'A,B,A' &&
          libraryMigration.selected === 2 && libraryMigration.playlists === 2 && libraryMigration.liked === 2 &&
          libraryMigration.offset === 500 && libraryMigration.checkpointOk, libraryMigration);

      // 2. 能力与偏好设置 IPC
      const caps = await runJs('window.bmfmDesktop.getCapabilities()');
      record('getCapabilities 返回 Windows 能力与数据目录路径',
        caps?.platform === 'windows' && path.basename(caps.paths?.state || '') === 'library.sqlite', { paths: caps?.paths });

      const migrated = await runJs(`(async () => {
        const desk = window.bmfmDesktop;
        const snapshot = await desk.loadState();
        const copies = await window.bmfm.store.recoveryCopies();
        const stale = await desk.saveState({ schema: 1, baseRevision: 0, seq: 1, clientId: 'stale-fixture', state: {} });
        return {
          backend: snapshot.storage, order: snapshot.state.queue.map(track => track.id).join(','),
          unique: new Set(snapshot.state.queueEntryIds).size, selected: snapshot.state.queueIndex,
          playlists: snapshot.state.playlists.map(playlist => playlist.id).join(','),
          history: snapshot.state.recent.length, accounts: snapshot.accounts.netease.cookie === 'legacy-fixture-cookie',
          copies: copies.map(copy => copy.id).join(','), different: copies[1]?.state.queue.length === 1,
          clean: !JSON.stringify(copies).includes('older-backup-secret'), conflict: stale.conflict,
        };
      })()`);
      record('Windows SQLite 迁移保留两份旧副本、重复队列、历史和账户，拒绝过期写入',
        migrated.backend === 'sqlite' && migrated.order === 'A,B,A,C' && migrated.unique === 4 &&
          migrated.selected === 2 && migrated.playlists === 'p1,p2' && migrated.history === 100 && migrated.accounts &&
          migrated.copies === 'state.json,state.last-good.json' && migrated.different && migrated.clean && migrated.conflict,
        migrated);

      const updates = await verifyUpdateUI(BrowserWindow);
      const guarded = await runJs(`window.bmfmDesktop.openUpdateLink('https://github.com/90dzdbm/BMFreeMusic/releases/download/v3.0.1/BMFreeMusic-3.0.1.apk')`);
      record('Windows 启动和手动检查只请求桌面更新，APK 仅进入 Android 路径',
        updates.auto && updates.safeFallback && updates.opened.length === 2 && updates.opened[1] === updates.releases &&
          updates.failStatus === 'failed' && updates.windowsOnly && updates.desktopChecks === 3 &&
          updates.androidRequests === 1 && updates.installed[0]?.filename === 'BMFreeMusic-3.0.1.apk' && guarded.ok === false,
        updates);

      const prefRes = await runJs(`(async () => {
        await window.bmfmDesktop.setPreferences({ closeBehavior: 'tray' });
        return window.bmfmDesktop.getPreferences();
      })()`);
      record('关闭行为偏好持久化 IPC', prefRes.closeBehavior === 'tray', prefRes);

      // 3. 状态与账号分离落盘 + 播放意图 / 队列
      await runJs(`(async () => {
        window.bmfm.store.setSettings({ volume: 0.42 });
        window.bmfm.store.setAccount('netease', { cookie: 'MUSIC_U=e2e_test_cookie_123', nickname: 'E2E账号' });
        await window.bmfm.store.flush();
        await window.bmfmDesktop.flushState();
      })()`);
      const stored = ctx.stateService.loadState();
      const legacyState = JSON.parse(fs.readFileSync(ctx.stateService.statePath, 'utf8'));
      const legacyAccounts = JSON.parse(fs.readFileSync(ctx.stateService.accountsPath, 'utf8'));
      const sqliteHeader = fs.readFileSync(ctx.stateService.storagePath).subarray(0, 16).toString();
      record('新状态及账号保存至 SQLite，迁移后的旧文件保留原内容',
        sqliteHeader === 'SQLite format 3\0' && stored.state.settings.volume === 0.42 &&
          !JSON.stringify(stored.state).includes('e2e_test_cookie_123') &&
          stored.accounts.netease.cookie.includes('e2e_test_cookie_123') &&
          legacyState.revision === 7 && legacyAccounts.accounts.netease.cookie === 'legacy-fixture-cookie',
        { backend: stored.storage, volume: stored.state.settings.volume });

      const backupDir = path.join(ctx.stateService.dataDir, 'library-backups');
      fs.mkdirSync(backupDir, { recursive: true });
      for (let i = 1; i <= 8; i++) {
        const oldDate = `2020-01-0${i}`;
        fs.writeFileSync(path.join(backupDir, `daily-${oldDate}.json`),
          JSON.stringify({ backupSchemaVersion: 1, createdAt: Date.parse(oldDate), appVersion: '2.3.0', state: { liked: [] } }));
      }
      // The scheduled first-run backup may have already created today's entry while setup ran.
      const currentDailyFiles = fs.readdirSync(backupDir).filter((name) => /^daily-\d/.test(name) && !name.startsWith('daily-2020-'));
      for (const name of currentDailyFiles) fs.unlinkSync(path.join(backupDir, name));
      const desktopBackups = await runJs(`(async () => {
        const repository = window.bmfm.store.localBackups;
        const first = await repository.createBackup('daily');
        const repeat = await repository.createBackup('daily');
        const manual = await repository.createBackup('manual');
        const restore = await repository.createBackup('restore');
        const entries = await repository.listBackups();
        const document = await repository.readBackup(manual);
        return {
          repeated: first === repeat, daily: entries.filter((entry) => entry.kind === 'daily').length,
          restore: entries.some((entry) => entry.id === restore),
          clean: !JSON.stringify(document).includes('e2e_test_cookie_123'),
          volume: document.state.settings.volume,
        };
      })()`);
      record('Windows 每日备份保留七份，手动和恢复保护备份可读取且没有凭据',
        desktopBackups.repeated && desktopBackups.daily === 7 && desktopBackups.restore &&
          desktopBackups.clean && desktopBackups.volume === 0.42, desktopBackups);

      // 4. 本地文件注册、Range 流与真实播放
      const mediaDir = path.join(ctx.library.getMusicDir(), 'e2e-media');
      fs.mkdirSync(mediaDir, { recursive: true });
      const wav1 = path.join(mediaDir, '万能青年旅店 - 采石(测试A).wav');
      const wav2 = path.join(mediaDir, '万能青年旅店 - 河北墨麒麟(测试B).wav');
      fs.writeFileSync(wav1, makeSineWav(440, 6));
      fs.writeFileSync(wav2, makeSineWav(523.25, 6));
      const txtPath = path.join(mediaDir, 'notes.txt');
      fs.writeFileSync(txtPath, 'not audio');

      const localTest = await runJs(`(async () => {
        const winMod = await import('/src/js/platform/windows.js');
        const infos = await window.bmfmDesktop.registerFiles([
          { path: ${JSON.stringify(wav1)} },
          { path: ${JSON.stringify(wav2)} },
          { path: ${JSON.stringify(txtPath)} }
        ]);
        if (infos.length !== 2) return { error: 'infos length ' + infos.length };
        const tracks = winMod.tracksFromFileInfos(infos);
        const r = await fetch('/api/local?id=' + encodeURIComponent(infos[0].fileId), { headers: { Range: 'bytes=0-99' } });
        const buf = await r.arrayBuffer();
        const r416 = await fetch('/api/local?id=' + encodeURIComponent(infos[0].fileId), { headers: { Range: 'bytes=999999999-' } });
        window.__e2eTracks = tracks;
        window.__e2eFileIds = infos.map(i => i.fileId);
        window.bmfm.player.playList(tracks, 0);
        const t0 = Date.now();
        while (Date.now() - t0 < 10000) {
          const a = window.bmfm.player.audio;
          if (a && !a.paused && a.currentTime > 0.2) break;
          await new Promise(res => setTimeout(res, 100));
        }
        const a = window.bmfm.player.audio;
        return {
          fileIds: infos.map(i => i.fileId),
          noBlob: tracks.every(t => !String(t.extra?.blobUrl || '').startsWith('blob:') && !t.url),
          rangeStatus: r.status,
          rangeBytes: buf.byteLength,
          contentRange: r.headers.get('content-range'),
          badRangeStatus: r416.status,
          playing: !a.paused,
          currentTime: a.currentTime,
          src: a.src,
          currentKey: window.bmfm.player.current?.key,
          audioCount: document.querySelectorAll('audio').length,
        };
      })()`);
      record('本地音频经 bmfm://api/local 支持 Range 206 与越界 416',
        localTest.rangeStatus === 206 && localTest.rangeBytes === 100 && localTest.badRangeStatus === 416, {
          rangeStatus: localTest.rangeStatus, rangeBytes: localTest.rangeBytes, contentRange: localTest.contentRange, badRangeStatus: localTest.badRangeStatus, err: localTest.error,
        });
      record('本地文件真实播放（fileId 流、唯一播放器、非 blob 地址）',
        localTest.playing && localTest.currentTime > 0.15 && localTest.audioCount === 1 && localTest.noBlob && localTest.src.includes('/api/local?id='),
        { playing: localTest.playing, currentTime: localTest.currentTime, src: localTest.src, err: localTest.error });

      // 播放中隐藏到托盘仍继续播放；恢复窗口后状态一致
      ctx.shellCtl.hideWindow();
      const hiddenStart = await runJs('window.bmfm.player.audio.currentTime');
      await sleep(900);
      const hiddenCheck = await runJs('({ t: window.bmfm.player.audio.currentTime, paused: window.bmfm.player.audio.paused })');
      ctx.shellCtl.showWindow();
      record('最小化隐藏到托盘后音频继续播放',
        !ctx.getWindow().isDestroyed() && ctx.getWindow().isVisible() && !hiddenCheck.paused && hiddenCheck.t > hiddenStart + 0.4,
        { hiddenStart, after: hiddenCheck });

      // 文件移动 + 重新定位保持 fileId 并可播
      const subDir = path.join(mediaDir, 'moved-sub');
      fs.mkdirSync(subDir, { recursive: true });
      const moved1 = path.join(subDir, '采石-renamed.wav');
      fs.renameSync(wav1, moved1);
      const fileIds = localTest.fileIds || [];
      const before = await ctx.library.validateFileIds(fileIds);
      const rel = ctx.library.relocateFile(fileIds[0], moved1);
      const after = await ctx.library.validateFileIds(fileIds);
      const relRes = { beforeExisting: before.existing[fileIds[0]], relOk: rel.ok, relFileId: rel.file?.fileId, afterExisting: after.existing[fileIds[0]] };
      record('文件移动后原映射报缺失、重新定位保持同一 fileId 恢复可用',
        relRes.beforeExisting === false && relRes.relOk === true && relRes.relFileId === (await Promise.resolve(localTest.fileIds[0])) && relRes.afterExisting === true,
        relRes);

      // 下载通道同样拒绝内网/环回 SSRF
      const dlSsrf = await runJs(`(async () => {
        try {
          const info = await window.bmfmDesktop.startDownload({ url: 'http://127.0.0.1:9/evil.mp3', filename: 'evil.mp3' });
          await new Promise(r => setTimeout(r, 1200));
          const st = await window.bmfmDesktop.getDownloadStatus(info.taskId || info.id || info);
          return { ok: true, info, st };
        } catch (e) {
          return { rejected: String(e.message || e) };
        }
      })()`);
      const dlText = JSON.stringify(dlSsrf);
      record('下载接口拒绝内网/环回 SSRF 地址', dlSsrf.rejected || /(内网|环回|禁止|失败|failed|error|拒绝)/i.test(dlText), dlSsrf);

      // 队列删除非当前项不切歌（问题 03 契约在桌面端同样成立）
      const qRes = await runJs(`(async () => {
        const { store, player } = window.bmfm;
        const tracks = window.__e2eTracks;
        player.playList([tracks[0], tracks[1], tracks[0], tracks[1]], 0);
        await new Promise(r => setTimeout(r, 300));
        const curBefore = player.current?.key;
        store.removeFromQueue(2);
        await new Promise(r => setTimeout(r, 200));
        return { curBefore, curAfter: player.current?.key, qLen: store.state.queue.length, qIndex: store.state.queueIndex };
      })()`);
      record('删除队列后方重复曲目不打断当前播放', qRes.curBefore === qRes.curAfter && qRes.qLen === 3, qRes);

      const remoteQueue = await runJs(`(() => {
        const state = window.bmfm.store.state;
        return { queue: state.queue, queueEntryIds: state.queueEntryIds, queueIndex: state.queueIndex };
      })()`);
      const remote = await verifyRemotePlayback(ctx, runJs);
      await runJs(`(() => {
        const { player, store } = window.bmfm;
        player.reset();
        Object.assign(store.state, ${JSON.stringify(remoteQueue)});
        store.emit('queue', store.state.queue);
      })()`);
      record('HTTPS 遥控、双向接力、文件接收校验及撤销', remote.revoked, remote);

      const fade = await runJs(`(async () => {
        const { store, player } = window.bmfm;
        const { queue, queueEntryIds, queueIndex, settings } = store.state;
        const prior = { crossfadeSeconds: settings.crossfadeSeconds, repeat: settings.repeat,
          shuffle: settings.shuffle, autoNext: settings.autoNext };
        const waitFor = async (test, ms = 5500) => {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            if (test()) return true;
            await new Promise(resolve => setTimeout(resolve, 35));
          }
          return false;
        };
        try {
          store.setSettings({ crossfadeSeconds: 3, repeat: 'off', shuffle: false, autoNext: true });
          const tracks = window.__e2eTracks;
          await player.playList(tracks, 0);
          const old = player.audio;
          const originalVolume = old.volume;
          const ramp = await waitFor(() => old.volume < originalVolume * .9);
          player.pause();
          const restored = old.paused && Math.abs(old.volume - originalVolume) < .001;
          await player.playList(tracks, 0);
          const next = store.state.queueEntryIds[1];
          const switched = await waitFor(() => player.activeEntryId === next && player.audio !== old, 8000);
          return { ramp, restored, switched, position: player.audio.currentTime,
            singleAttached: document.querySelectorAll('audio').length === 1 };
        } finally {
          player.reset();
          Object.assign(store.state, { queue, queueEntryIds, queueIndex });
          store.setSettings(prior);
          store.emit('queue', queue);
        }
      })()`);
      record('三秒交叉淡化、暂停恢复增益及切换后单一播放条目',
        fade.ramp && fade.restored && fade.switched && fade.singleAttached && fade.position > 1.8, fade);

      const paused = await runJs(`(async () => {
        const { store, player } = window.bmfm;
        await player.jumpTo(1);
        for (let i = 0; i < 40 && !Number.isFinite(player.audio.duration); i++) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        player.seek(2200);
        const { playbackSession } = await import('/src/js/core/player.js');
        await playbackSession.pause();
        const imported = player.importLyrics('[00:02.20]<00:02.20>One <00:02.40>two\\n[00:05.50]Second line');
        window.bmfm.openNowPlaying();
        document.querySelector('#npMore').click();
        [...document.querySelectorAll('.menu__item')].find((button) => button.textContent.includes('校准歌词'))?.click();
        const step = document.querySelector('.np-calibration [data-step="500"]');
        const rect = step?.getBoundingClientRect();
        const interactive = !!rect && !!document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('.np-calibration');
        step?.click();
        [...document.querySelectorAll('.np-calibration-scrim .dialog__actions button')]
          .find((button) => button.textContent === '保存本曲')?.click();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const before = player.currentLyricIndex();
        const beforeHighlight = !!document.querySelector('.np-tri-line.is-active');
        player.seek(2700);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const after = player.currentLyricIndex();
        const afterHighlight = !!document.querySelector('.np-tri-line.is-active');
        const companions = player.importLyricCompanion('translation', '[00:02.20]Fixture translation') &&
          player.importLyricCompanion('romanization', '[00:02.20]Fixture romanization') &&
          !player.importLyricCompanion('romanization', '[00:08.00]Unmatched');
        store.setSettings({ npLyricFont: 'serif', npLyricWeight: 'bold', npLyricSpacing: 'wide',
          npLyricAlign: 'center', npLyricBackground: 'subtle', npLyricOriginal: false, npLyricTranslation: false });
        const box = document.getElementById('npLyrics');
        const activeLine = box.querySelector('.np-tri-line.is-active');
        const appearance = companions && activeLine?.textContent === 'Fixture romanization' &&
          getComputedStyle(activeLine).fontWeight === '700' && getComputedStyle(activeLine).textAlign === 'center' &&
          box.dataset.font === 'serif' && box.dataset.spacing === 'wide' && box.dataset.background === 'subtle';
        store.setSettings({ npLyricRomanization: false });
        const fallback = box.querySelector('.np-tri-line.is-active')?.textContent === 'One two';
        store.setSettings({ npLyricFont: 'system', npLyricWeight: 'normal', npLyricSpacing: 'normal',
          npLyricAlign: 'auto', npLyricBackground: 'clear', npLyricOriginal: true, npLyricTranslation: true, npLyricRomanization: true });
        window.bmfm.closeNowPlaying();
        player.seek(2200);
        await store.flush();
        return { paused: player.audio.paused, position: player.audio.currentTime, imported, interactive,
          before, after, beforeHighlight, afterHighlight, appearance, fallback };
      })()`);
      record('统一暂停命令保存本地曲目和播放位置', paused.paused && Math.abs(paused.position - 2.2) < 0.2, paused);
      if (legacyCheckpoint) {
        await runJs(`localStorage.setItem('bmfm:player-checkpoint:v1', JSON.stringify({
          entryId: window.bmfm.player.activeEntryId, positionMs: 2200
        }))`);
      }
      record('暂停状态下导入逐字歌词，正 500 ms 偏移延后高亮',
        paused.imported && paused.interactive && paused.before === -1 && paused.after === 0 &&
          !paused.beforeHighlight && paused.afterHighlight, paused);
      record('歌词排版与显示偏好实时生效，缺少选定内容时保留原文', paused.appearance && paused.fallback, paused);

      const display = await runJs(`(async () => {
        const { store, player, openNowPlaying, closeNowPlaying } = window.bmfm;
        const { playbackSession } = await import('/src/js/core/player.js');
        const layouts = ['classic', 'flow', 'vinyl', 'minimal', 'lyrics', 'cassette', 'landscape', 'car'];
        const { theme, playerStyle } = store.settings;
        const track = player.current;
        const oldCover = track.cover;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 180;
        const ctx = canvas.getContext('2d');
        const gradient = ctx.createLinearGradient(0, 0, 180, 180);
        gradient.addColorStop(0, '#6479c4');
        gradient.addColorStop(1, '#cc7657');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, 180, 180);
        ctx.lineWidth = 7;
        ctx.strokeStyle = '#f6e7d8';
        for (let radius = 17; radius < 105; radius += 23) {
          ctx.beginPath();
          ctx.arc(131, 72, radius, 0, Math.PI * 2);
          ctx.stroke();
        }
        track.cover = canvas.toDataURL();
        const layer = openNowPlaying();
        const audio = player.audio;
        const start = playbackSession.getSnapshot();
        const position = player.audio.currentTime;
        let layerStayed = true;
        for (let i = 0; i < 20; i++) {
          const layout = layouts[i % layouts.length];
          store.setSettings({ playerStyle: layout });
          layerStayed = layerStayed && document.querySelector('#nowplaying:not(.is-closing)') === layer &&
            layer.dataset.npLayout === layout;
        }
        const end = playbackSession.getSnapshot();
        const stable = player.audio === audio && start.sessionId === end.sessionId && start.entryId === end.entryId &&
          audio.paused && Math.abs(audio.currentTime - position) < 0.01;
        store.setSettings({ playerStyle: 'lyrics' });
        layer.querySelector('#npMore').click();
        const desktopLyricsHidden = ![...document.querySelectorAll('.menu__item')].some((item) => item.textContent.includes('桌面歌词'));
        [...document.querySelectorAll('.menu__item')]
          .find((button) => button.textContent.includes('纯音乐封面模式'))?.click();
        const area = layer.querySelector('.np-lyric-area');
        const coverMode = getComputedStyle(area).display === 'none' &&
          getComputedStyle(layer.querySelector('#npArt')).display !== 'none' &&
          playbackSession.getSnapshot().entryId === start.entryId;
        layer.querySelector('#npLyricsMode').click();
        const lyricsRestored = getComputedStyle(area).display !== 'none' && layer.classList.contains('is-lyrics-open');
        const lines = [...layer.querySelectorAll('#npLyrics .np-lyric-line[data-i]')];
        const moveTo = (line) => line?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
        const visibleTimes = () => [...layer.querySelectorAll('.np-lyric-jump')]
          .filter((button) => getComputedStyle(button).opacity === '1');
        moveTo(lines[0]);
        const firstTime = visibleTimes().length === 1 && visibleTimes()[0].parentElement === lines[0];
        moveTo(lines[1]);
        const secondTime = visibleTimes().length === 1 && visibleTimes()[0].parentElement === lines[1];
        await new Promise(resolve => setTimeout(resolve, 3100));
        const lyricHint = firstTime && secondTime && visibleTimes().length === 0;
        const queueHidden = !layer.querySelector('#npQueue, .np-queue-side');
        store.setSettings({ playerStyle: 'classic' });
        const art = layer.querySelector('#npArt');
        const seek = layer.querySelector('#npSeek');
        const oldNext = player.next;
        let next = 0;
        player.next = () => { next++; };
        art.setPointerCapture = () => {};
        const pointer = (node, type, x, y, pointerId = 1) => {
          node.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId, isPrimary: true,
            pointerType: 'touch', clientX: x, clientY: y }));
        };
        const swipe = () => {
          pointer(art, 'pointerdown', 240, 155);
          pointer(art, 'pointermove', 160, 157);
          pointer(art, 'pointerup', 120, 159);
        };
        try {
          swipe();
          await Promise.resolve();
          const swipeCount = next;
          pointer(seek, 'pointerdown', 240, 155, 2);
          swipe();
          pointer(seek, 'pointercancel', 121, 159, 2);
          await Promise.resolve();
          const seekBlockedSwipe = next === swipeCount;
          await new Promise(resolve => setTimeout(resolve, 50));
          window.finishAppearanceFixture = () => {
            track.cover = oldCover;
            store.setSettings({ theme, playerStyle });
            closeNowPlaying();
            delete window.finishAppearanceFixture;
          };
          return { stable, layerStayed, swipeCount, seekBlockedSwipe, coverMode, lyricsRestored, desktopLyricsHidden, lyricHint, queueHidden,
            sampledCover: !!layer.style.getPropertyValue('--np-primary-rgb') };
        } finally {
          player.next = oldNext;
          delete art.setPointerCapture;
        }
      })()`);
      record('八种播放布局共享播放会话，封面滑动一次切歌且进度拖动时隔离手势',
        display.stable && display.layerStayed && display.swipeCount === 1 && display.seekBlockedSwipe && display.sampledCover, display);
      record('Windows 播放页菜单无桌面歌词入口', display.desktopLyricsHidden, display);
      record('纯音乐模式可从全屏歌词切入并恢复原布局', display.coverMode && display.lyricsRestored, display);
      record('歌词仅显示一行时间并在三秒后隐藏，播放页不显示队列', display.lyricHint && display.queueHidden, display);
      const responsive = [];
      const debuggerClient = win.webContents.debugger;
      debuggerClient.attach('1.3');
      try {
        for (const width of [360, 600, 840, 1280]) {
          const height = width === 360 ? 640 : 720;
          await debuggerClient.sendCommand('Emulation.setDeviceMetricsOverride', {
            width, height, deviceScaleFactor: 1, mobile: false,
          });
          responsive.push(await runJs(`(async () => {
            const layer = document.querySelector('#nowplaying:not(.is-closing)');
            const { store, player } = window.bmfm;
            const original = store.settings.playerStyle;
            const audio = player.audio;
            const entry = player.activeEntryId;
            const failures = [];
            try {
              for (const layout of ['classic', 'lyrics', 'car']) {
                store.setSettings({ playerStyle: layout });
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const text = [...layer.querySelectorAll('.np-title, .np-artist, .nowplaying__label, .np-lyric-line, .progress__time')];
                const sizes = text.map(el => parseFloat(getComputedStyle(el).fontSize));
                for (let i = 0; i < text.length; i++) text[i].style.fontSize = (sizes[i] * 1.5) + 'px';
                const controls = ['#npClose', '#npPrev', '#npPlay', '#npNext', '#npSeek'];
                for (const id of controls) {
                  const bounds = layer.querySelector(id).getBoundingClientRect();
                  const target = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
                  if (bounds.width <= 0 || bounds.height <= 0 || bounds.left < 0 || bounds.top < 0
                      || bounds.right > innerWidth || bounds.bottom > innerHeight || !target?.closest(id)) {
                    failures.push({ layout, id, bounds: bounds.toJSON() });
                  }
                }
                text.forEach(el => el.style.removeProperty('font-size'));
              }
            } finally { store.setSettings({ playerStyle: original }); }
            return { width: innerWidth, height: innerHeight, failures,
              samePlayback: audio === player.audio && entry === player.activeEntryId };
          })()`));
        }
      } finally {
        await debuggerClient.sendCommand('Emulation.clearDeviceMetricsOverride');
        debuggerClient.detach();
      }
      record('播放页 360/600/840/1280 宽度与 150% 文字下主要控件可触达',
        responsive.every((item, index) => item.width === [360, 600, 840, 1280][index]
          && !item.failures.length && item.samePlayback), responsive);
      const cardPath = path.join(outDir, 'share-card.png');
      const { dialog } = require('electron');
      const showSaveDialog = dialog.showSaveDialog;
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: cardPath });
      try {
        const cardReady = await runJs(`(() => {
          document.querySelector('#nowplaying:not(.is-closing) #npMore').click();
          [...document.querySelectorAll('.menu__item')]
            .find((button) => button.textContent.includes('制作文字分享卡片'))?.click();
          const input = document.querySelector('[data-card-text]');
          if (!input || input.value !== '') return false;
          input.value = 'Synthetic share card';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const canvas = document.querySelector('[data-card-preview]');
          if (canvas.hidden || canvas.width !== 960) return false;
          [...document.querySelectorAll('.dialog__actions button')]
            .find((button) => button.textContent === '保存 PNG')?.click();
          return true;
        })()`);
        const hasPngHeader = () => fs.existsSync(cardPath) &&
          fs.readFileSync(cardPath).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
        for (let i = 0; i < 60 && !hasPngHeader(); i++) await sleep(25);
        record('播放页从手工输入生成分享卡片并保存有效 PNG',
          cardReady && hasPngHeader(), { cardReady });
      } finally { dialog.showSaveDialog = showSaveDialog; }
      try {
        await sleep(360);
        for (const theme of ['light', 'dark']) {
          for (const layout of ['classic', 'flow', 'vinyl', 'minimal', 'lyrics', 'cassette', 'landscape', 'car']) {
            await runJs(`window.bmfm.store.setSettings(${JSON.stringify({ theme, playerStyle: layout })})`);
            await sleep(45);
            const snapshot = await win.capturePage();
            fs.writeFileSync(path.join(outDir, `player-${layout}-${theme}.png`), snapshot.toPNG());
          }
        }
      } finally {
        await runJs('window.finishAppearanceFixture()');
      }

      // 截图留档
      await sleep(400);
      const img1 = await win.capturePage();
      fs.writeFileSync(path.join(outDir, 'e2e-pass1-main.png'), img1.toPNG());

      if (process.env.BMFM_E2E_WEBDAV_ENDPOINT) {
        const sync = await runJs(`(async () => {
          const { store } = window.bmfm;
          const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
          const input = (name) => document.querySelector('[data-dav="' + name + '"]');
          const poll = async (predicate) => {
            for (let i = 0; i < 100; i++) {
              const value = predicate();
              if (value) return value;
              await wait(25);
            }
            return null;
          };
          store.toggleLike({ source: 'fixture', id: 'dav-item', key: 'fixture:dav-item', name: 'Synthetic WebDAV favorite' });
          location.hash = '#/settings/sync';
          if (!await poll(() => input('endpoint'))) return { route: false };
          input('endpoint').value = ${JSON.stringify(process.env.BMFM_E2E_WEBDAV_ENDPOINT)};
          input('account').value = 'bmfm-test';
          input('password').value = 'synthetic-webdav-password';
          input('preview').click();
          const previewed = await poll(() => input('apply') && !input('apply').hidden && !input('apply').disabled);
          const initialStatus = input('status').textContent;
          if (previewed) input('apply').click();
          const saved = await poll(() => store.state._sync?.enabled && store.state._sync?.remote);
          await store.flush();
          const backup = store.exportData();
          const expectedId = ${JSON.stringify(process.env.BMFM_E2E_WEBDAV_EXPECT_TRACK || '')};
          return { route: true, previewed, initialStatus, enabled: !!saved, written: saved?.blocks.length || 0,
            clean: !JSON.stringify(backup).includes('synthetic-webdav-password') && !('_sync' in backup),
            clearedPassword: input('password').value === '', status: input('status').textContent,
            expectedTrack: !expectedId || store.state.liked.some((item) => item.id === expectedId) };
        })()`);
        const credentialPath = path.join(ctx.stateService.dataDir, 'sync-credentials.bin');
        const credentials = fs.existsSync(credentialPath) ? fs.readFileSync(credentialPath) : Buffer.alloc(0);
        record('Windows WebDAV 设置连接真实 HTTPS 服务，启用前预览，操作和系统加密凭据落盘',
          sync.route && sync.previewed && sync.enabled && sync.written > 0 && sync.clean && sync.clearedPassword && sync.expectedTrack &&
          credentials.byteLength > 0 && !credentials.includes('synthetic-webdav-password') &&
          ctx.stateService.loadState().state._sync.ops.some((op) => op.value?.id === 'dav-item'), sync);
      }
      if (process.env.BMFM_E2E_PRIVATE_LIBRARY) {
        const privateMusic = await runJs(`(async () => {
          const { privateLibrary } = await import('/src/js/platform/private-library.js');
          const { resolveTrack } = await import('/src/js/api/sources.js');
          const { store } = window.bmfm;
          const service = privateLibrary();
          const keys = [];
          const playlist = store.createPlaylist('Private fixture');
          for (const type of ['subsonic', 'jellyfin']) {
            const profile = await service.connect({
              type, endpoint: ${JSON.stringify(process.env.BMFM_E2E_PRIVATE_LIBRARY)}, secret: 'synthetic-library-key',
            });
            const adapter = service.adapter(profile);
            const libraries = await adapter.listLibraries();
            const { items: [album] } = await adapter.listAlbums({ libraryId: libraries[0].id });
            const { items: [remotePlaylist] } = await adapter.listPlaylists();
            for (const [kind, entry] of [['album', album], ['playlist', remotePlaylist]]) {
              const first = await adapter.listTracks({ kind, id: entry.id, limit: 1 });
              const second = await adapter.listTracks({ kind, id: entry.id, limit: 1, offset: first.nextOffset });
              if (first.items[0]?.id !== 'songA' || first.nextOffset !== 1 ||
                  second.items[0]?.id !== 'songB' || second.nextOffset !== null) return { pagination: false, type, kind };
            }
            const { items } = await adapter.search('tone', { libraryId: libraries[0].id });
            const track = items[0];
            const art = await adapter.artwork(track);
            const artResponse = await fetch(art.url);
            if (!artResponse.ok || artResponse.headers.get('content-type') !== 'image/gif') return { artwork: false, type };
            await artResponse.arrayBuffer();
            let rejected = false;
            try {
              await service.connect({ type, id: profile.id, endpoint: profile.endpoint, secret: 'expired-fixture-key' });
            } catch (error) { rejected = error.code === 'AUTH'; }
            if (!rejected) return { authorization: false, type };
            const { url } = await resolveTrack(track);
            const ranged = await fetch(url, { headers: { Range: 'bytes=0-1' } });
            if (ranged.status !== 206 || await ranged.text() !== 'RI') return { ranged: ranged.status };
            const probe = new Audio(url);
            try {
              await probe.play();
              for (let i = 0; i < 40 && probe.currentTime < 0.04; i++) await new Promise(resolve => setTimeout(resolve, 25));
              if (probe.currentTime < 0.04) return { playback: false };
            } finally {
              probe.pause();
              probe.removeAttribute('src');
              probe.load();
            }
            if (url.includes('synthetic-library-key')) return { leaked: true };
            store.addTracksToPlaylist(playlist.id, [track]);
            keys.push(track.key);
          }
          await store.flush();
          return { keys, saved: playlist.tracks.length, profiles: (await service.list()).length };
        })()`);
        record('私人音乐库两种协议验证分页、封面、授权失败、搜索、Range 和加入歌单', privateMusic.saved === 2 &&
          privateMusic.profiles === 2 && new Set(privateMusic.keys).size === 2, privateMusic);
      }
    } else {
      // pass 2：重启后数据一致（volume 0.42、账号恢复、localStorage 不覆盖磁盘权威状态）
      const re = await runJs(`(async () => {
        const st = window.bmfm.store.state;
        const cap = await window.bmfmDesktop.getCapabilities();
        const acct = (st.accounts && st.accounts.netease) || st.accounts;
        return {
          vol: st.settings.volume,
          settingsVol: window.bmfm.store.settings.volume,
          accountStr: JSON.stringify(st.accounts || {}),
          platform: document.documentElement.dataset.platform,
        };
      })()`);
      record('重启后持久化设置与账号从 SQLite 恢复',
        re.settingsVol === 0.42 && re.accountStr.includes('e2e_test_cookie_123') && re.platform === 'windows', re);
      if (process.env.BMFM_E2E_PRIVATE_LIBRARY) {
        const privateMusic = await runJs(`(async () => {
          const { privateLibrary } = await import('/src/js/platform/private-library.js');
          const { resolveTrack } = await import('/src/js/api/sources.js');
          const tracks = window.bmfm.store.state.playlists.find((p) => p.name === 'Private fixture')?.tracks || [];
          const service = privateLibrary();
          const profiles = await service.list();
          let resolved = 0;
          for (const track of tracks) if ((await resolveTrack(track)).url) resolved++;
          await service.remove(profiles[0].id);
          const removed = await resolveTrack(tracks[0]).then(() => false, () => true);
          return { resolved, removed, retained: tracks.length };
        })()`);
        record('私人曲目重启重新取链，移除服务器后保留歌单引用', privateMusic.resolved === 2 &&
          privateMusic.removed && privateMusic.retained === 2, privateMusic);
      }

      if (process.env.BMFM_E2E_WEBDAV_ENDPOINT) {
        const sync = await runJs(`(async () => {
          const { store } = window.bmfm;
          const { syncService } = await import('/src/js/platform/sync-service.js');
          const service = syncService();
          const status = await service.status();
          await service.synchronize();
          const synced = await service.synchronize();
          await service.pause();
          const pauseKeptConnection = (await service.status()).configured;
          let previewRequired = false;
          try { await service.synchronize(); } catch (error) { previewRequired = error.code === 'PREVIEW_REQUIRED'; }
          const result = await service.disconnect();
          return { configured: status.configured, uploaded: synced.uploaded, disconnected: !result.configured,
            pauseKeptConnection, previewRequired,
            localFavorite: store.state.liked.some((item) => item.id === 'dav-item'), paused: !store.state._sync.enabled };
        })()`);
        record('Windows WebDAV 重启保留身份与日志，重复同步无重复上传，断开保留本机曲库',
          sync.configured && sync.uploaded === 0 && sync.disconnected && sync.localFavorite && sync.paused &&
          sync.pauseKeptConnection && sync.previewRequired &&
          !fs.existsSync(path.join(ctx.stateService.dataDir, 'sync-credentials.bin')), sync);
      }

      const playback = await runJs(`(async () => {
        const { store, player } = window.bmfm;
        for (let i = 0; i < 40 && player.audio.currentTime < 2; i++) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        return {
          paused: player.audio.paused, position: player.audio.currentTime,
          index: store.state.queueIndex, selected: store.state.queueEntryIds[1], active: player.activeEntryId,
          lyricOffset: player.lyricOffsetMs, wordCount: player.lyric.lines[0]?.words?.length,
          translation: player.lyric.lines[0]?.translation, romanization: player.lyric.lines[0]?.romanization,
        };
      })()`);
      record('重启恢复队列选中项与位置且保持暂停',
        playback.paused && Math.abs(playback.position - 2.2) < 0.2 && playback.index === 1 &&
          playback.selected && playback.selected === playback.active, playback);
      const checkpoint = await runJs('window.bmfmDesktop.readCheckpoint()');
      record('播放位置从独立 SQLite 检查点读取',
        checkpoint?.entryId === playback.active && Math.abs(checkpoint.positionMs - 2200) < 200 &&
          fs.readFileSync(path.join(ctx.stateService.dataDir, 'playback.sqlite')).subarray(0, 15).toString() === 'SQLite format 3');
      if (legacyCheckpoint) {
        const cleared = await runJs(`(async () => {
          const legacy = JSON.parse(localStorage.getItem('bmfm:player-checkpoint:v1'));
          window.bmfm.player.reset();
          return { legacy, cleared: (await window.bmfmDesktop.readCheckpoint()) === null };
        })()`);
        await win.webContents.reload();
        let reread;
        for (let i = 0; i < 80; i++) {
          await sleep(30);
          reread = await runJs(`window.bmfm && ({
            old: JSON.parse(localStorage.getItem('bmfm:player-checkpoint:v1')),
            position: window.bmfm.player.audio.currentTime
          })`).catch(() => null);
          if (reread) break;
        }
        record('旧版播放进度迁入 SQLite，清空后重载不会重复导入旧位置',
          cleared.legacy.entryId === checkpoint?.entryId && cleared.cleared &&
          reread?.old?.positionMs === 2200 && reread.position < 0.2);
      }
      record('重启恢复本地歌词及该曲校准偏移', playback.lyricOffset === 500 && playback.wordCount === 2, playback);
      record('重启恢复本曲导入的译文与罗马音',
        playback.translation === 'Fixture translation' && playback.romanization === 'Fixture romanization', playback);

      // 移动端残留聚合站设置即使在 state.json 里也不生效
      const san = await runJs(`(async () => {
        const winMod = await import('/src/js/platform/windows.js');
        const cleaned = winMod.sanitizeWindowsState ? winMod.sanitizeWindowsState({ enabledSources: ['netease', 'gequbao'], queue: [], downloaded: [{ url: 'blob:abc' }] }) : null;
        const searched = await import('/src/js/api/sources.js');
        const out = await searched.searchAll('test', { sources: ['gequbao', 'xiagebao', 'gequhai'], limit: 3 });
        return { cleanedEnabled: cleaned ? cleaned.enabledSources : null, searchCount: Array.isArray(out) ? out.length : -1 };
      })()`);
      record('聚合站禁用清理与全聚合站空搜索返回空数组', san.searchCount === 0, san);

      await sleep(400);
      const img = await win.capturePage();
      fs.writeFileSync(path.join(outDir, 'e2e-pass2-main.png'), img.toPNG());
    }
  } catch (e) {
    failed = true;
    record('未捕获异常', false, { message: String(e?.stack || e) });
  } finally {
    await finish();
  }
};
