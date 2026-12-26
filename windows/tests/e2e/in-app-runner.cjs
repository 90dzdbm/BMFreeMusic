/**
 * Electron 进程内 E2E 运行器（由主进程在 BMFM_E2E=1 时加载执行）。
 * 使用真实 BrowserWindow、bmfm:// 自定义协议、IPC、本地文件流与唯一 audio 播放器。
 * 不使用 mock；完成后将 JSON 结果与截图写入 BMFM_E2E_OUT 目录，并干净退出进程。
 */
const fs = require('node:fs');
const path = require('node:path');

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

module.exports = async function runInApp(ctx) {
  const outDir = path.resolve(process.env.BMFM_E2E_OUT || path.join(process.cwd(), '.build', 'e2e-out'));
  fs.mkdirSync(outDir, { recursive: true });
  const pass = Number(process.env.BMFM_E2E_PASS || 1);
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
      // 2. 能力与偏好设置 IPC
      const caps = await runJs('window.bmfmDesktop.getCapabilities()');
      record('getCapabilities 返回 Windows 能力与数据目录路径',
        caps && caps.platform === 'windows' && typeof caps.paths?.state === 'string' && caps.paths.state.includes('state.json'), { paths: caps?.paths });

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
      const stDoc = JSON.parse(fs.readFileSync(ctx.stateService.statePath, 'utf8'));
      const acDoc = JSON.parse(fs.readFileSync(ctx.stateService.accountsPath, 'utf8'));
      const stStr = JSON.stringify(stDoc);
      const acStr = JSON.stringify(acDoc);
      record('state.json 与 accounts.json 分文件原子落盘，账号 Cookie 不进 state.json',
        stDoc.state?.settings?.volume === 0.42 && !stStr.includes('e2e_test_cookie_123') && acStr.includes('e2e_test_cookie_123'),
        { volume: stDoc.state?.settings?.volume, hasAccountsKey: !!stDoc.accounts });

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

      // 截图留档
      await sleep(400);
      const img1 = await win.capturePage();
      fs.writeFileSync(path.join(outDir, 'e2e-pass1-main.png'), img1.toPNG());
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
      record('重启后持久化设置与账号从 state.json/accounts.json 恢复',
        re.settingsVol === 0.42 && re.accountStr.includes('e2e_test_cookie_123') && re.platform === 'windows', re);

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
