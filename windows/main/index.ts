import { app, BrowserWindow, ipcMain, dialog, shell, session, Menu, powerSaveBlocker } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { DESKTOP_CAPABILITIES, WINDOWS_VERSION, DESKTOP_ENTRY_URL } from './types';
import { registerBmfmSchemePrivileges, installProtocolHandler } from './protocol';
import { Gateway, safeFetchRaw, assertSafeTarget } from './services/gateway';
import { LibraryService } from './services/library';
import { StateService } from './services/state';
import { ShellController, defaultTrayIconPath } from './services/shell';
import type { CloseBehavior } from './services/shell';
import { checkWindowsUpdate, isAllowedExternalUrl, GITHUB_RELEASES_PAGE } from './services/updater';
import type { DownloadRequest } from './types';

/**
 * 沙箱探针：桌面启动器（BMFreeMusic.exe）首次运行时用它判断本机 Chromium 沙箱是否可用。
 * 部分机器的安全软件会拦截 Chromium 沙箱进程，Electron 在进入本文件之前就以 0x80000003
 * 退出——那种情况下任何 JS 级兜底都无效，只能由启动器补 --no-sandbox。这里能跑完初始化
 * 就说明沙箱没问题，以约定退出码 42 回报。
 */
const SANDBOX_PROBE_FLAG = '--bmfm-sandbox-probe';
const sandboxProbe = process.argv.includes(SANDBOX_PROBE_FLAG);

registerBmfmSchemePrivileges();

const MIN_W = 860;
const MIN_H = 600;
const DEF_W = 1180;
const DEF_H = 760;

type LaunchPhase = 'boot' | 'ready' | 'crashed';
const launchState: { phase: LaunchPhase; reason: string; at: number } = { phase: 'boot', reason: '', at: 0 };

// 用户数据目录必须在 requestSingleInstanceLock 之前确定并真实落盘创建：
// 否则 Chromium ProcessSingleton / PathProvider 会先用默认的 %APPDATA%\<name> 去建锁文件，目录不存在时触发原生 CHECK。
function resolveInitialUserData(): string {
  if (process.env.BMFM_USER_DATA) return path.resolve(process.env.BMFM_USER_DATA);
  return path.join(app.getPath('appData'), app.isPackaged ? 'BMFreeMusic' : 'BMFreeMusic-Dev');
}
const initialUserData = resolveInitialUserData();

// 启动诊断：只在用户数据目录下写一行，Electron 启动即崩溃时连日志都没有，靠它定位
function bootTrace(tag: string): void {
  try {
    fs.mkdirSync(initialUserData, { recursive: true });
    fs.appendFileSync(path.join(initialUserData, 'boot-trace.log'), `${new Date().toISOString()} pid=${process.pid} ${tag}\n`);
  } catch { /* noop */ }
}

process.on('uncaughtException', (err) => {
  bootTrace(`UNCAUGHT ${err instanceof Error ? err.stack || err.message : String(err)}`);
});
process.on('unhandledRejection', (err) => {
  bootTrace(`UNHANDLED ${err instanceof Error ? err.stack || err.message : String(err)}`);
});
app.on('child-process-gone', (_e, details) => {
  bootTrace(`CHILD-GONE ${details.type} ${details.reason} exit=${details.exitCode}`);
});
bootTrace('module-loaded');
let dataDirError = '';
try {
  fs.mkdirSync(initialUserData, { recursive: true });
} catch (err) {
  // 数据目录都建不出来时不要静默退出：带上原因继续，由启动失败提示框如实告知用户
  dataDirError = err instanceof Error ? err.message : String(err);
  launchState.phase = 'crashed';
  launchState.reason = `无法创建数据目录 ${initialUserData}：${dataDirError}`;
}

/**
 * 启动失败兜底：把原因摊在原生提示框里，并给出数据目录定位与退出两个出口。
 * 绝不允许「双击后什么都不发生」——桌面版没有控制台，静默退出等于无解。
 */
function showStartupFailure(reason: string): void {
  if (process.env.BMFM_E2E === '1') return; // 自动化测试不被弹框卡住
  try {
    const choice = dialog.showMessageBoxSync({
      type: 'error',
      title: 'BM Free Music 启动失败',
      message: 'BM Free Music 没能正常启动',
      detail: `${reason}\n\n数据目录：${initialUserData}\n\n可以先重试一次；若反复失败，请在当前目录下找到 data 子目录并备份后反馈问题。`,
      buttons: ['重试', '打开数据目录', '退出'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (choice === 0) {
      app.relaunch();
      app.exit(0);
      return;
    }
    if (choice === 1) {
      try { fs.mkdirSync(initialUserData, { recursive: true }); } catch { /* noop */ }
      void shell.openPath(initialUserData);
      app.exit(1);
      return;
    }
  } catch { /* 连弹框都失败就直接退出 */ }
  app.exit(1);
}

app.setName('BM Free Music');
app.setPath('userData', initialUserData);
app.setPath('sessionData', path.join(initialUserData, 'Session'));
try {
  fs.mkdirSync(path.join(initialUserData, 'Session'), { recursive: true });
} catch { /* Session 目录失败不影响主流程，Chromium 会自行处理 */ }
app.commandLine.appendSwitch('user-data-dir', initialUserData);

// 单实例锁必须在一切窗口创建前执行；拿不到锁直接退出，绝不弹第二套播放器
const gotSingleInstanceLock = sandboxProbe
  ? true
  : (process.env.BMFM_SKIP_SINGLE_INSTANCE === '1' || app.requestSingleInstanceLock());
if (sandboxProbe) {
  // 探针模式：不建窗口、不装托盘，等初始化完成后用约定退出码回报
  void app.whenReady().then(() => app.exit(42)).catch(() => app.exit(43));
} else if (!gotSingleInstanceLock) {
  app.quit();
} else {
  bootstrapApp();
}

function bootstrapApp(): void {
  const diag = (tag: string) => {
    if (process.env.BMFM_DIAG !== '1') return;
    try { fs.appendFileSync(path.join(app.getPath('temp'), 'bmfm-diag.log'), `${Date.now()} ${tag}\n`); } catch { /* noop */ }
  };
  process.on('uncaughtException', (err) => {
    if (process.env.BMFM_DIAG === '1') {
      try { fs.appendFileSync(path.join(app.getPath('temp'), 'bmfm-diag.log'), `UNCAUGHT ${err.stack || err}\n`); } catch { /* noop */ }
    }
  });
  process.on('unhandledRejection', (err: any) => {
    if (process.env.BMFM_DIAG === '1') {
      try { fs.appendFileSync(path.join(app.getPath('temp'), 'bmfm-diag.log'), `UNHANDLED ${err?.stack || err}\n`); } catch { /* noop */ }
    }
  });
  diag('bootstrapApp enter');
  app.setAppUserModelId('com.bmfree.music.windows');
  app.setName('BM Free Music');

  let mainWindow: BrowserWindow | null = null;
  let stateService: StateService | null = null;
  let library: LibraryService | null = null;
  let gateway: Gateway | null = null;
  let shellCtl: ShellController | null = null;
  let closeFlushInProgress = false;
  let bootWatchdogDone = false;
  const mediaBlockerState = { id: null as number | null, lastUpdate: 0 };

  const syncPowerBlocker = (isPlaying: boolean) => {
    try {
      if (isPlaying && mediaBlockerState.id === null) {
        mediaBlockerState.id = powerSaveBlocker.start('prevent-app-suspension');
      } else if (!isPlaying && mediaBlockerState.id !== null) {
        powerSaveBlocker.stop(mediaBlockerState.id);
        mediaBlockerState.id = null;
      }
    } catch { /* noop */ }
  };

  const rendererDir = (): string =>
    app.isPackaged
      ? path.join(process.resourcesPath, 'app-frontend')
      : path.resolve(__dirname, '..', '.build', 'app-frontend');

  // preload/main.cjs 与 .build/index.js 同级在 app.asar 根下；开发态 __dirname=windows/.build，生产 __dirname=app.asar/.build
  const resolvePreload = (): string => path.resolve(__dirname, '..', 'preload', 'main.cjs');

  const assertTrusted = (event: IpcMainInvokeEvent): BrowserWindow => {
    const senderUrl = event.senderFrame?.url || event.sender.getURL() || '';
    if (!senderUrl.startsWith('bmfm://app/')) {
      throw new Error('拒绝非主窗口来源的 IPC 调用');
    }
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || (mainWindow && win.id !== mainWindow.id)) {
      throw new Error('非法调用窗口');
    }
    return win;
  };

  const clampBounds = () => {
    try {
      const { screen } = require('electron') as typeof import('electron');
      const wa = screen.getPrimaryDisplay().workAreaSize;
      const w = Math.min(DEF_W, Math.max(640, wa.width - 40));
      const h = Math.min(DEF_H, Math.max(480, wa.height - 40));
      return {
        width: w,
        height: h,
        minWidth: Math.min(MIN_W, Math.max(640, wa.width - 20)),
        minHeight: Math.min(MIN_H, Math.max(480, wa.height - 20)),
      };
    } catch {
      return { width: DEF_W, height: DEF_H, minWidth: MIN_W, minHeight: MIN_H };
    }
  };

  const createMainWindow = (): BrowserWindow => {
    const bounds = clampBounds();
    const win = new BrowserWindow({
      ...bounds,
      title: `BM Free Music ${WINDOWS_VERSION}`,
      show: false,
      backgroundColor: '#f8fafd',
      autoHideMenuBar: true,
      icon: path.join(rendererDir(), 'assets', 'icon-512.png'),
      webPreferences: {
        preload: resolvePreload(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        // 后台托盘仍需要音频与媒体键继续工作；视图的 rAF 与 visibility 不暂停
        backgroundThrottling: false,
        devTools: process.env.BMFM_DEVTOOLS === '1' || process.env.BMFM_E2E === '1',
      },
    });
    win.setMenuBarVisibility(false);

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedExternalUrl(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });

    win.webContents.on('will-navigate', (event, url) => {
      try {
        const u = new URL(url);
        if (u.protocol === 'bmfm:' && u.host === 'app') return;
      } catch { /* fallthrough */ }
      event.preventDefault();
      if (isAllowedExternalUrl(url)) void shell.openExternal(url);
    });

    // 权限一律拒绝（桌面版不需要摄像头/麦克风/定位/通知权限）
    win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

    win.once('ready-to-show', () => {
      launchState.phase = 'ready';
      if (process.env.BMFM_E2E_START_HIDDEN !== '1') win.show();
    });

    // 页面加载失败同样要给用户一个能看懂的出口，而不是停在白屏
    win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (!isMainFrame) return;
      launchState.phase = 'crashed';
      launchState.reason = `界面加载失败：${url || DESKTOP_ENTRY_URL}（${desc}，${code}）`;
      if (!win.isDestroyed()) win.show();
      setTimeout(() => showStartupFailure(launchState.reason), 400);
    });

    win.webContents.on('render-process-gone', (_e, details) => {
      launchState.phase = 'crashed';
      launchState.reason = `渲染进程异常退出（${details.reason}）`;
      if (!win.isDestroyed()) win.show();
      showStartupFailure(launchState.reason);
    });

    // 渲染层自报启动失败：boot-windows.js 立刻把 data-platform 写成 windows，
    // 于是 assertTrusted 只认 bmfm://app/ 来源这一道闸在「界面还是一片白」时也会放行这条通道。
    // 窗口已经正常显示过就只记日志，不弹框打断用户。
    win.webContents.on('did-finish-load', () => {
      bootWatchdogDone = true;
    });

    win.on('close', (event) => {
      if (!shellCtl || shellCtl.isQuitting()) return;
      event.preventDefault();
      void shellCtl.handleCloseRequest();
    });

    win.on('closed', () => {
      if (mainWindow === win) mainWindow = null;
    });

    win.loadURL(DESKTOP_ENTRY_URL);
    return win;
  };

  const registerIpc = (): void => {
    ipcMain.handle('bmfm:get-capabilities', async (event) => {
      assertTrusted(event);
      const st = stateService!.dataDir;
      return {
        ...DESKTOP_CAPABILITIES,
        dataDir: st,
        musicDir: library!.getMusicDir(),
        paths: {
          userData: app.getPath('userData'),
          dataDir: st,
          state: stateService!.statePath,
          lastGood: stateService!.lastGoodPath,
          accounts: stateService!.accountsPath,
          music: library!.getMusicDir(),
        },
      };
    });

    ipcMain.handle('bmfm:load-state', async (event) => {
      assertTrusted(event);
      const snap = stateService!.loadState();
      return {
        schema: 1,
        revision: snap.revision,
        seq: snap.seq,
        state: snap.state || null,
        accounts: snap.accounts || {},
        savedAt: snap.savedAt,
        recoveredFrom: snap.recoveredFrom,
      };
    });

    ipcMain.handle('bmfm:save-state', async (event, payload: any) => {
      assertTrusted(event);
      if (!payload || typeof payload !== 'object') return { ok: false, reason: '参数无效', revision: stateService!.loadState().revision };
      if (!payload.state || typeof payload.state !== 'object' || Array.isArray(payload.state)) {
        return { ok: false, reason: '状态不是对象' };
      }
      const raw = JSON.stringify(payload.state);
      if (raw.length > 20 * 1024 * 1024) return { ok: false, reason: '状态体积超限' };
      const clientId = typeof payload.clientId === 'string' && payload.clientId.length <= 64 && payload.clientId ? payload.clientId : 'main';
      const seq = Math.max(1, Math.floor(Number(payload.seq) || 1));
      const baseRevision = Math.max(0, Math.floor(Number(payload.baseRevision ?? payload.revision) || 0));
      return await stateService!.saveState({ schema: 1, baseRevision, seq, clientId, state: JSON.parse(raw) });
    });

    ipcMain.handle('bmfm:flush-state', async (event) => {
      assertTrusted(event);
      await stateService!.flush();
      return { ok: true };
    });

    ipcMain.handle('bmfm:pick-audio', async (event) => {
      const win = assertTrusted(event);
      const r = await dialog.showOpenDialog(win, {
        title: '选择要导入的音频文件',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '音频文件', extensions: ['mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'ape', 'wma'] },
        ],
      });
      if (r.canceled || !r.filePaths.length) return [];
      return library!.registerPaths(r.filePaths);
    });

    ipcMain.handle('bmfm:register-files', async (event, items: any) => {
      assertTrusted(event);
      if (!Array.isArray(items) || !items.length) return [];
      const paths = items
        .slice(0, 500)
        .map((it) => (it && typeof it.path === 'string' ? path.resolve(it.path) : ''))
        .filter(Boolean);
      return library!.registerPaths(paths);
    });

    ipcMain.handle('bmfm:relocate-file', async (event, fileId: any, explicitPath?: any) => {
      const win = assertTrusted(event);
      if (typeof fileId !== 'string' || !/^f_[a-f0-9]{24}$/.test(fileId)) return { ok: false, reason: '无效的文件 ID' };
      if (typeof explicitPath === 'string' && explicitPath.trim()) {
        return library!.relocateFile(fileId, path.resolve(explicitPath.trim()));
      }
      const r = await dialog.showOpenDialog(win, {
        title: '重新定位音频文件',
        properties: ['openFile'],
        filters: [{ name: '音频文件', extensions: ['mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg', 'opus'] }],
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false, reason: '已取消选择' };
      return library!.relocateFile(fileId, r.filePaths[0]);
    });

    ipcMain.handle('bmfm:reconcile-files', async (event, ids: any) => {
      assertTrusted(event);
      return library!.validateFileIds(Array.isArray(ids) ? ids.slice(0, 20000) : []);
    });

    ipcMain.handle('bmfm:reconcile-downloads', async (event, records: any) => {
      assertTrusted(event);
      return library!.reconcileDownloads(Array.isArray(records) ? records.slice(0, 5000) : []);
    });

    ipcMain.handle('bmfm:export-backup', async (event, json: any, defaultName?: any) => {
      const win = assertTrusted(event);
      if (typeof json !== 'string' || json.length > 20 * 1024 * 1024) throw new Error('导出内容无效或过大');
      JSON.parse(json); // 确保写出的备份是合法 JSON
      const cleanName = (typeof defaultName === 'string' && defaultName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)) || 'BMFreeMusic-backup.json';
      const r = await dialog.showSaveDialog(win, {
        title: '导出备份文件',
        defaultPath: path.join(app.getPath('documents'), cleanName.endsWith('.json') ? cleanName : `${cleanName}.json`),
        filters: [{ name: 'JSON 备份', extensions: ['json'] }],
      });
      if (r.canceled || !r.filePath) return 'cancelled';
      const tmp = `${r.filePath}.tmp-bmfm`;
      fs.writeFileSync(tmp, json, 'utf8');
      fs.renameSync(tmp, r.filePath);
      return 'saved';
    });

    ipcMain.handle('bmfm:import-backup', async (event) => {
      const win = assertTrusted(event);
      const r = await dialog.showOpenDialog(win, {
        title: '选择备份文件（支持安卓备份 JSON）',
        properties: ['openFile'],
        filters: [{ name: 'JSON 备份', extensions: ['json'] }],
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
      const fp = r.filePaths[0];
      const st = fs.statSync(fp);
      if (st.size > 25 * 1024 * 1024) return { ok: false, error: '备份文件超过 25MB' };
      return { ok: true, text: fs.readFileSync(fp, 'utf8'), name: path.basename(fp) };
    });

    ipcMain.handle('bmfm:create-snapshot', async (event, reason?: any) => {
      assertTrusted(event);
      return stateService!.createRollbackSnapshot(typeof reason === 'string' ? reason.slice(0, 40) : 'pre-import');
    });

    ipcMain.handle('bmfm:rollback-import', async (event) => {
      assertTrusted(event);
      const r = stateService!.rollbackLastImport();
      return {
        ok: r.ok,
        state: r.snapshot?.state || null,
        accounts: r.snapshot?.accounts || {},
        reason: r.reason,
      };
    });

    ipcMain.handle('bmfm:get-preferences', async (event) => {
      assertTrusted(event);
      return { ...library!.getPreferences(), musicDir: library!.getMusicDir() };
    });

    ipcMain.handle('bmfm:set-preferences', async (event, patch: any) => {
      assertTrusted(event);
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return library!.getPreferences();
      const clean: Record<string, unknown> = {};
      if (patch.closeBehavior === 'ask' || patch.closeBehavior === 'tray' || patch.closeBehavior === 'exit') clean.closeBehavior = patch.closeBehavior;
      if (typeof patch.closePromptShown === 'boolean') clean.closePromptShown = patch.closePromptShown;
      const res = library!.setPreferences(clean);
      return { ...res, musicDir: library!.getMusicDir() };
    });

    ipcMain.handle('bmfm:pick-music-dir', async (event) => {
      const win = assertTrusted(event);
      const r = await dialog.showOpenDialog(win, {
        title: '选择下载与音乐目录（卸载不会删除该目录）',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
      const dir = library!.setMusicDir(r.filePaths[0]);
      return { ok: true, dir };
    });

    ipcMain.handle('bmfm:open-folder', async (event, kind: any) => {
      assertTrusted(event);
      if (kind === 'music') {
        const err = await shell.openPath(library!.getMusicDir());
        return { ok: !err, error: err || undefined };
      }
      if (kind === 'config') {
        shell.showItemInFolder(stateService!.statePath);
        return { ok: true };
      }
      if (kind === 'data') {
        const err = await shell.openPath(stateService!.dataDir);
        return { ok: !err, error: err || undefined };
      }
      return { ok: false };
    });

    ipcMain.handle('bmfm:start-download', async (event, req: any) => {
      assertTrusted(event);
      if (!req || typeof req.url !== 'string') throw new Error('下载地址无效');
      const clean: DownloadRequest = {
        url: req.url,
        referer: typeof req.referer === 'string' ? req.referer : undefined,
        cookie: typeof req.cookie === 'string' ? req.cookie : undefined,
        filename: typeof req.filename === 'string' ? req.filename : 'audio.mp3',
        meta: req.meta && typeof req.meta === 'object' && !Array.isArray(req.meta) ? req.meta : undefined,
      };
      return library!.startDownload(clean);
    });

    ipcMain.handle('bmfm:download-status', async (event, taskId: any) => {
      assertTrusted(event);
      if (typeof taskId !== 'string') return null;
      return library!.getDownloadStatus(taskId);
    });

    ipcMain.handle('bmfm:cancel-download', async (event, taskId: any) => {
      assertTrusted(event);
      if (typeof taskId !== 'string') return { ok: false, reason: '任务 ID 无效' };
      return library!.cancelDownload(taskId);
    });

    // 渲染层只发指令：play/pause/prev/next 回主窗口 player 处理，托盘绝不自己播放
    ipcMain.handle('bmfm:notify-now-playing', async (event, info: any) => {
      assertTrusted(event);
      if (!info || typeof info !== 'object') return { ok: false };
      const name = typeof info.name === 'string' ? info.name.slice(0, 100) : '';
      const artist = typeof info.artist === 'string' ? info.artist.slice(0, 100) : '';
      const isPlaying = !!info.isPlaying;
      shellCtl!.updateNowPlaying({ name, artist, isPlaying });
      // 同时驱动系统防休眠（隐藏到托盘也保持）
      syncPowerBlocker(isPlaying);
      return { ok: true };
    });

    ipcMain.handle('bmfm:check-update', async (event) => {
      assertTrusted(event);
      return await checkWindowsUpdate(WINDOWS_VERSION);
    });

    ipcMain.handle('bmfm:open-external', async (event, url: any) => {
      assertTrusted(event);
      if (typeof url !== 'string' || !isAllowedExternalUrl(url)) {
return { ok: false, error: '链接不在允许范围内' };
      }
      await shell.openExternal(url);
      return { ok: true };
    });

    ipcMain.handle('bmfm:minimize-to-tray', async (event) => {
      assertTrusted(event);
      shellCtl!.hideWindow();
      return { ok: true };
    });

    ipcMain.handle('bmfm:quit-app', async (event) => {
      assertTrusted(event);
      shellCtl!.requestQuit();
      return { ok: true };
    });

    // 渲染层启动失败自报（boot-windows.js 捕获到异常时回调）
    ipcMain.handle('bmfm:report-boot-failure', async (event, detail: any) => {
      assertTrusted(event);
      const text = typeof detail === 'string' ? detail : String(detail?.message || detail || '未知错误');
      bootTrace(`RENDERER-BOOT-FAIL ${text.slice(0, 400)}`);
      launchState.phase = 'crashed';
      launchState.reason = `界面启动失败：${text.slice(0, 400)}`;
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
      setTimeout(() => showStartupFailure(launchState.reason), 300);
      return { ok: true };
    });
  };

  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) shellCtl?.showWindow();
    else mainWindow = createMainWindow();
  });

  app.on('window-all-closed', () => {
    // 桌面应用关闭窗口默认最小化到托盘（若用户选择了退出则 app.quit 已触发）
    if (process.platform !== 'darwin' && shellCtl?.isQuitting()) app.quit();
  });

  app.on('activate', () => {
    if (!mainWindow) mainWindow = createMainWindow();
    else shellCtl?.showWindow();
  });

  app.on('before-quit', (event) => {
    if (closeFlushInProgress) return;
    event.preventDefault();
    closeFlushInProgress = true;
    shellCtl?.markQuitting();
    const finish = async () => {
      try {
        await Promise.all([
          stateService?.flush() || Promise.resolve(),
          library?.shutdown() || Promise.resolve(),
        ]);
      } catch { /* 忽略退出阶段异常，照常退出 */ }
      shellCtl?.destroy();
      if (mediaBlockerState.id !== null) {
        try { powerSaveBlocker.stop(mediaBlockerState.id); } catch { /* noop */ }
        mediaBlockerState.id = null;
      }
      app.exit(0);
    };
    void finish();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    stateService = new StateService(app.getPath('userData'));
    library = new LibraryService(app.getPath('userData'), {
      onStatusChange: (info) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('bmfm:event:download-status', info);
        }
      },
    });
    // 下载通道：每次跳转请求都校验公网地址，拒绝内网 SSRF
    library.setStreamFetch(async (url, init) => {
      const headers = { ...init.headers };
      const { response, cleanup } = await safeFetchRaw(url, {
        method: 'GET',
        headers,
        signal: init.signal,
        maxRedirects: 5,
        headerTimeoutMs: 20000,
      });
      // 成功后由 library 读取并消费 body，无需 cleanup；失败清理控制器
      try {
        if (!response.ok) cleanup();
      } catch { cleanup(); }
      return response;
    });
    void assertSafeTarget; // 导出引用保留
    gateway = new Gateway(library);

    installProtocolHandler({
      rendererDir: rendererDir(),
      apiHandler: (req: Request) => gateway!.handle(req),
    });

    registerIpc();
    mainWindow = createMainWindow();

    shellCtl = new ShellController({
      prefs: {
        getCloseBehavior: (): CloseBehavior => library!.getPreferences().closeBehavior || 'ask',
        setCloseBehavior: (b: CloseBehavior) => { library!.setPreferences({ closeBehavior: b }); },
      },
      sendCommand: (cmd) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('bmfm:event:command', cmd);
      },
      onWindowHiddenChange: (hidden) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('bmfm:event:visibility', hidden ? 'hidden' : 'visible');
      },
    });
    shellCtl.attachWindow(mainWindow, path.join(rendererDir(), 'assets', 'icon-512.png'));
    void defaultTrayIconPath;

    if (process.env.BMFM_E2E === '1') {
      const runnerPath = process.env.BMFM_E2E_RUNNER
        ? path.resolve(process.env.BMFM_E2E_RUNNER)
        : path.resolve(__dirname, '..', '..', 'tests', 'e2e', 'in-app-runner.cjs');
      if (fs.existsSync(runnerPath)) {
        const runInApp = require(runnerPath) as (ctx: Record<string, unknown>) => Promise<void>;
        const getWindow = () => mainWindow;
        setTimeout(() => {
          void runInApp({ getWindow, stateService, library, gateway, shellCtl, app }).catch((e) => {
            console.error('[E2E fatal]', e);
            process.exit(99);
          });
        }, 600);
      }
    }

    // 兜底：界面迟迟没就绪就如实告知，而不是让用户对着任务栏猜
    setTimeout(() => {
      if (launchState.phase !== 'boot') return;
      launchState.phase = 'crashed';
      launchState.reason = '界面在 20 秒内没有加载完成（可能是数据目录权限异常或渲染进程被拦截）。';
      showStartupFailure(launchState.reason);
    }, 20000);
  }).catch((err) => {
    launchState.phase = 'crashed';
    launchState.reason = `主进程初始化失败：${err instanceof Error ? err.stack || err.message : String(err)}`;
    showStartupFailure(launchState.reason);
  });

  // 数据目录都建不出来时，whenReady 里的服务初始化必然失败，直接给提示
  if (dataDirError) {
    app.whenReady().then(() => showStartupFailure(launchState.reason)).catch(() => app.exit(1));
  }
}

export { GITHUB_RELEASES_PAGE };
