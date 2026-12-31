"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.GITHUB_RELEASES_PAGE = void 0;
const electron_1 = require("electron");
const node_path_1 = __importDefault(require("node:path"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_crypto_1 = require("node:crypto");
const node_os_1 = require("node:os");
const atomic_file_1 = require("./services/atomic-file");
const remote_listener_1 = require("./services/remote-listener");
const remote_identity_1 = require("./services/remote-identity");
const types_1 = require("./types");
const protocol_1 = require("./protocol");
const gateway_1 = require("./services/gateway");
const library_1 = require("./services/library");
const cover_cache_1 = require("./services/cover-cache");
const state_1 = require("./services/state");
const sqlite_library_1 = require("./services/sqlite-library");
const backups_1 = require("./services/backups");
const webdav_1 = require("./services/webdav");
const private_library_1 = require("./services/private-library");
const shell_1 = require("./services/shell");
const updater_1 = require("./services/updater");
Object.defineProperty(exports, "GITHUB_RELEASES_PAGE", { enumerable: true, get: function () { return updater_1.GITHUB_RELEASES_PAGE; } });
/**
 * 沙箱探针：桌面启动器（BMFreeMusic.exe）首次运行时用它判断本机 Chromium 沙箱是否可用。
 * 部分机器的安全软件会拦截 Chromium 沙箱进程，Electron 在进入本文件之前就以 0x80000003
 * 退出——那种情况下任何 JS 级兜底都无效，只能由启动器补 --no-sandbox。这里能跑完初始化
 * 就说明沙箱没问题，以约定退出码 42 回报。
 */
const SANDBOX_PROBE_FLAG = '--bmfm-sandbox-probe';
const sandboxProbe = process.argv.includes(SANDBOX_PROBE_FLAG);
(0, protocol_1.registerBmfmSchemePrivileges)();
const MIN_W = 860;
const MIN_H = 600;
const DEF_W = 1180;
const DEF_H = 760;
const launchState = { phase: 'boot', reason: '', at: 0 };
// 用户数据目录必须在 requestSingleInstanceLock 之前确定并真实落盘创建：
// 否则 Chromium ProcessSingleton / PathProvider 会先用默认的 %APPDATA%\<name> 去建锁文件，目录不存在时触发原生 CHECK。
function resolveInitialUserData() {
    if (process.env.BMFM_USER_DATA)
        return node_path_1.default.resolve(process.env.BMFM_USER_DATA);
    return node_path_1.default.join(electron_1.app.getPath('appData'), electron_1.app.isPackaged ? 'BMFreeMusic' : 'BMFreeMusic-Dev');
}
const initialUserData = resolveInitialUserData();
// 启动诊断：只在用户数据目录下写一行，Electron 启动即崩溃时连日志都没有，靠它定位
function bootTrace(tag) {
    try {
        node_fs_1.default.mkdirSync(initialUserData, { recursive: true });
        node_fs_1.default.appendFileSync(node_path_1.default.join(initialUserData, 'boot-trace.log'), `${new Date().toISOString()} pid=${process.pid} ${tag}\n`);
    }
    catch { /* noop */ }
}
process.on('uncaughtException', (err) => {
    bootTrace(`UNCAUGHT ${err instanceof Error ? err.stack || err.message : String(err)}`);
});
process.on('unhandledRejection', (err) => {
    bootTrace(`UNHANDLED ${err instanceof Error ? err.stack || err.message : String(err)}`);
});
electron_1.app.on('child-process-gone', (_e, details) => {
    bootTrace(`CHILD-GONE ${details.type} ${details.reason} exit=${details.exitCode}`);
});
bootTrace('module-loaded');
let dataDirError = '';
try {
    node_fs_1.default.mkdirSync(initialUserData, { recursive: true });
}
catch (err) {
    // 数据目录都建不出来时不要静默退出：带上原因继续，由启动失败提示框如实告知用户
    dataDirError = err instanceof Error ? err.message : String(err);
    launchState.phase = 'crashed';
    launchState.reason = `无法创建数据目录 ${initialUserData}：${dataDirError}`;
}
/**
 * 启动失败兜底：把原因摊在原生提示框里，并给出数据目录定位与退出两个出口。
 * 绝不允许「双击后什么都不发生」——桌面版没有控制台，静默退出等于无解。
 */
function showStartupFailure(reason) {
    if (process.env.BMFM_E2E === '1')
        return; // 自动化测试不被弹框卡住
    try {
        const choice = electron_1.dialog.showMessageBoxSync({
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
            electron_1.app.relaunch();
            electron_1.app.exit(0);
            return;
        }
        if (choice === 1) {
            try {
                node_fs_1.default.mkdirSync(initialUserData, { recursive: true });
            }
            catch { /* noop */ }
            void electron_1.shell.openPath(initialUserData);
            electron_1.app.exit(1);
            return;
        }
    }
    catch { /* 连弹框都失败就直接退出 */ }
    electron_1.app.exit(1);
}
electron_1.app.setName('BM Free Music');
electron_1.app.setPath('userData', initialUserData);
electron_1.app.setPath('sessionData', node_path_1.default.join(initialUserData, 'Session'));
try {
    node_fs_1.default.mkdirSync(node_path_1.default.join(initialUserData, 'Session'), { recursive: true });
}
catch { /* Session 目录失败不影响主流程，Chromium 会自行处理 */ }
electron_1.app.commandLine.appendSwitch('user-data-dir', initialUserData);
// 单实例锁必须在一切窗口创建前执行；拿不到锁直接退出，绝不弹第二套播放器
const gotSingleInstanceLock = sandboxProbe
    ? true
    : (process.env.BMFM_SKIP_SINGLE_INSTANCE === '1' || electron_1.app.requestSingleInstanceLock());
if (sandboxProbe) {
    // 探针模式：不建窗口、不装托盘，等初始化完成后用约定退出码回报
    void electron_1.app.whenReady().then(() => electron_1.app.exit(42)).catch(() => electron_1.app.exit(43));
}
else if (!gotSingleInstanceLock) {
    electron_1.app.quit();
}
else {
    bootstrapApp();
}
function bootstrapApp() {
    const diag = (tag) => {
        if (process.env.BMFM_DIAG !== '1')
            return;
        try {
            node_fs_1.default.appendFileSync(node_path_1.default.join(electron_1.app.getPath('temp'), 'bmfm-diag.log'), `${Date.now()} ${tag}\n`);
        }
        catch { /* noop */ }
    };
    process.on('uncaughtException', (err) => {
        if (process.env.BMFM_DIAG === '1') {
            try {
                node_fs_1.default.appendFileSync(node_path_1.default.join(electron_1.app.getPath('temp'), 'bmfm-diag.log'), `UNCAUGHT ${err.stack || err}\n`);
            }
            catch { /* noop */ }
        }
    });
    process.on('unhandledRejection', (err) => {
        if (process.env.BMFM_DIAG === '1') {
            try {
                node_fs_1.default.appendFileSync(node_path_1.default.join(electron_1.app.getPath('temp'), 'bmfm-diag.log'), `UNHANDLED ${err?.stack || err}\n`);
            }
            catch { /* noop */ }
        }
    });
    diag('bootstrapApp enter');
    electron_1.app.setAppUserModelId('com.bmfree.music.windows');
    electron_1.app.setName('BM Free Music');
    let mainWindow = null;
    let stateService = null;
    let playbackCheckpoint = null;
    let webDav = null;
    let privateLibrary = null;
    let library = null;
    let gateway = null;
    let coverCache = null;
    let shellCtl = null;
    let closeFlushInProgress = false;
    let bootWatchdogDone = false;
    const mediaBlockerState = { id: null, lastUpdate: 0 };
    const syncPowerBlocker = (isPlaying) => {
        try {
            if (isPlaying && mediaBlockerState.id === null) {
                mediaBlockerState.id = electron_1.powerSaveBlocker.start('prevent-app-suspension');
            }
            else if (!isPlaying && mediaBlockerState.id !== null) {
                electron_1.powerSaveBlocker.stop(mediaBlockerState.id);
                mediaBlockerState.id = null;
            }
        }
        catch { /* noop */ }
    };
    const remoteCalls = new Map();
    const requestPlayback = (kind, payload) => {
        const target = mainWindow?.webContents;
        if (!target || target.isDestroyed())
            return Promise.reject(new Error('播放器未连接'));
        if (remoteCalls.size >= 16)
            return Promise.reject(new Error('播放器正忙'));
        return new Promise((resolve, reject) => {
            const id = (0, node_crypto_1.randomUUID)();
            const timer = setTimeout(() => {
                remoteCalls.delete(id);
                reject(new Error('播放器响应超时'));
            }, 3000);
            remoteCalls.set(id, (value) => {
                clearTimeout(timer);
                remoteCalls.delete(id);
                if (value === undefined)
                    reject(new Error('遥控服务已关闭'));
                else
                    resolve(value);
            });
            try {
                target.send('bmfm:event:remote-playback', { id, kind, payload });
            }
            catch {
                remoteCalls.get(id)?.(undefined);
            }
        });
    };
    const remote = new remote_listener_1.RemoteListener({
        snapshot: (offset) => requestPlayback('snapshot', offset),
        handoff: (action, payload, deviceId) => requestPlayback('handoff', { action, payload, deviceId }),
        command: (command, deviceId) => {
            const id = command.commandId;
            if (typeof id !== 'string' || !id || id.length > 90) {
                return requestPlayback('command', {});
            }
            return requestPlayback('command', { ...command, commandId: `${deviceId}:${id}` });
        },
    });
    let remoteAddress = null;
    let remoteStartGeneration = 0;
    let startingRemote = false;
    const remoteIdentityFile = () => node_path_1.default.join(stateService.dataDir, 'remote-identity.json');
    const saveRemoteIdentity = (identity) => {
        const payload = JSON.stringify(identity);
        (0, atomic_file_1.atomicWriteVerified)(remoteIdentityFile(), payload, (data) => {
            if (data.toString('utf8') !== payload)
                throw new Error('无法保存遥控证书');
        });
    };
    const validRemoteCertificate = (certificate, host) => !!certificate.checkIP(host) && Date.parse(certificate.validTo) > Date.now()
        && Date.parse(certificate.validFrom) <= Date.now();
    const closeRemote = () => {
        remoteStartGeneration++;
        remote.close();
        remoteAddress = null;
        for (const finish of remoteCalls.values())
            finish(undefined);
    };
    const rendererDir = () => electron_1.app.isPackaged
        ? node_path_1.default.join(process.resourcesPath, 'app-frontend')
        : node_path_1.default.resolve(__dirname, '..', '.build', 'app-frontend');
    // preload/main.cjs 与 .build/index.js 同级在 app.asar 根下；开发态 __dirname=windows/.build，生产 __dirname=app.asar/.build
    const resolvePreload = () => node_path_1.default.resolve(__dirname, '..', 'preload', 'main.cjs');
    const assertTrusted = (event) => {
        const senderUrl = event.senderFrame?.url || event.sender.getURL() || '';
        if (!senderUrl.startsWith('bmfm://app/')) {
            throw new Error('拒绝非主窗口来源的 IPC 调用');
        }
        const win = electron_1.BrowserWindow.fromWebContents(event.sender);
        if (!win || (mainWindow && win.id !== mainWindow.id)) {
            throw new Error('非法调用窗口');
        }
        return win;
    };
    const clampBounds = () => {
        try {
            const { screen } = require('electron');
            const wa = screen.getPrimaryDisplay().workAreaSize;
            const w = Math.min(DEF_W, Math.max(640, wa.width - 40));
            const h = Math.min(DEF_H, Math.max(480, wa.height - 40));
            return {
                width: w,
                height: h,
                minWidth: Math.min(MIN_W, Math.max(640, wa.width - 20)),
                minHeight: Math.min(MIN_H, Math.max(480, wa.height - 20)),
            };
        }
        catch {
            return { width: DEF_W, height: DEF_H, minWidth: MIN_W, minHeight: MIN_H };
        }
    };
    const createMainWindow = () => {
        const bounds = clampBounds();
        const win = new electron_1.BrowserWindow({
            ...bounds,
            title: `BM Free Music ${types_1.WINDOWS_VERSION}`,
            show: false,
            backgroundColor: '#f8fafd',
            autoHideMenuBar: true,
            icon: node_path_1.default.join(rendererDir(), 'assets', 'icon-512.png'),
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
            if ((0, updater_1.isAllowedExternalUrl)(url))
                void electron_1.shell.openExternal(url);
            return { action: 'deny' };
        });
        win.webContents.on('will-navigate', (event, url) => {
            try {
                const u = new URL(url);
                if (u.protocol === 'bmfm:' && u.host === 'app')
                    return;
            }
            catch { /* fallthrough */ }
            event.preventDefault();
            if ((0, updater_1.isAllowedExternalUrl)(url))
                void electron_1.shell.openExternal(url);
        });
        // 权限一律拒绝（桌面版不需要摄像头/麦克风/定位/通知权限）
        win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
        win.once('ready-to-show', () => {
            launchState.phase = 'ready';
            if (process.env.BMFM_E2E_START_HIDDEN !== '1')
                win.show();
        });
        // 页面加载失败同样要给用户一个能看懂的出口，而不是停在白屏
        win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
            if (!isMainFrame)
                return;
            launchState.phase = 'crashed';
            launchState.reason = `界面加载失败：${url || types_1.DESKTOP_ENTRY_URL}（${desc}，${code}）`;
            if (!win.isDestroyed())
                win.show();
            setTimeout(() => showStartupFailure(launchState.reason), 400);
        });
        win.webContents.on('render-process-gone', (_e, details) => {
            launchState.phase = 'crashed';
            launchState.reason = `渲染进程异常退出（${details.reason}）`;
            if (!win.isDestroyed())
                win.show();
            showStartupFailure(launchState.reason);
        });
        // 渲染层自报启动失败：boot-windows.js 立刻把 data-platform 写成 windows，
        // 于是 assertTrusted 只认 bmfm://app/ 来源这一道闸在「界面还是一片白」时也会放行这条通道。
        // 窗口已经正常显示过就只记日志，不弹框打断用户。
        win.webContents.on('did-finish-load', () => {
            bootWatchdogDone = true;
        });
        win.on('close', (event) => {
            if (!shellCtl || shellCtl.isQuitting())
                return;
            event.preventDefault();
            void shellCtl.handleCloseRequest();
        });
        win.on('closed', () => {
            if (mainWindow === win) {
                closeRemote();
                mainWindow = null;
            }
        });
        win.loadURL(types_1.DESKTOP_ENTRY_URL);
        return win;
    };
    const startRemote = async (host, port = 47853) => {
        if (remote.listening || startingRemote)
            throw new Error('遥控正在运行或启动中');
        if (!electron_1.safeStorage.isEncryptionAvailable())
            throw new Error('Windows 安全存储不可用');
        startingRemote = true;
        const generation = ++remoteStartGeneration;
        try {
            const file = remoteIdentityFile();
            let identity = node_fs_1.default.existsSync(file) ? JSON.parse(node_fs_1.default.readFileSync(file, 'utf8')) : null;
            let certificate = identity ? new node_crypto_1.X509Certificate(identity.pfx
                ? Buffer.from(identity.cert, 'base64') : identity.cert) : null;
            if (!certificate || !validRemoteCertificate(certificate, host)) {
                if (identity && !identity.pfx)
                    throw new Error('导入的遥控证书与地址不匹配或已过期');
                const generated = await (0, remote_identity_1.generateRemoteIdentity)(host);
                if (generation !== remoteStartGeneration)
                    throw new Error('已取消启动遥控');
                certificate = new node_crypto_1.X509Certificate(Buffer.from(generated.cert, 'base64'));
                if (!validRemoteCertificate(certificate, host))
                    throw new Error('生成的遥控证书无效');
                identity = { cert: generated.cert, pfx: electron_1.safeStorage.encryptString(generated.pfx).toString('base64') };
                saveRemoteIdentity(identity);
            }
            const decrypt = (value) => electron_1.safeStorage.decryptString(Buffer.from(value, 'base64'));
            const tls = identity.pfx ? { pfx: Buffer.from(decrypt(identity.pfx), 'base64') }
                : { cert: identity.cert, key: decrypt(identity.key) };
            const devicesFile = node_path_1.default.join(stateService.dataDir, 'remote-devices.bin');
            const fingerprint = certificate.fingerprint256;
            const stored = node_fs_1.default.existsSync(devicesFile)
                ? JSON.parse(electron_1.safeStorage.decryptString(node_fs_1.default.readFileSync(devicesFile))) : null;
            remote.pairing.restore(stored?.fingerprint === fingerprint && Array.isArray(stored.devices)
                ? stored.devices : [], (devices) => {
                const encrypted = electron_1.safeStorage.encryptString(JSON.stringify({ fingerprint, devices }));
                (0, atomic_file_1.atomicWriteVerified)(devicesFile, encrypted, (bytes) => {
                    if (!bytes.equals(encrypted))
                        throw new Error('无法保存配对设备');
                });
            });
            const address = await remote.start(host, tls, port);
            if (generation !== remoteStartGeneration)
                throw new Error('已取消启动遥控');
            remoteAddress = { ...address, fingerprint: certificate.fingerprint256 };
            return remoteAddress;
        }
        finally {
            startingRemote = false;
        }
    };
    const registerIpc = () => {
        electron_1.ipcMain.handle('bmfm:remote-playback-result', (event, id, value) => {
            assertTrusted(event);
            if (typeof id === 'string')
                remoteCalls.get(id)?.(value);
        });
        electron_1.ipcMain.handle('bmfm:remote-file-accept', async (event, id) => {
            const win = assertTrusted(event);
            const file = remote.files.summary();
            if (!file || file.id !== id || file.phase !== 'pending')
                return false;
            const choice = await electron_1.dialog.showSaveDialog(win, { title: '保存接收文件', defaultPath: file.name });
            return !!choice.filePath && !choice.canceled && remote.files.accept(id, choice.filePath);
        });
        electron_1.ipcMain.handle('bmfm:remote-file-cancel', (event, id) => {
            assertTrusted(event);
            return typeof id === 'string' && remote.files.cancel(id);
        });
        electron_1.ipcMain.handle('bmfm:remote-status', (event) => {
            assertTrusted(event);
            return { address: remote.listening ? remoteAddress : null, interfaces: (0, remote_listener_1.remoteInterfaces)(),
                configured: node_fs_1.default.existsSync(remoteIdentityFile()), name: (0, node_os_1.hostname)(),
                file: remote.files.summary(), pending: remote.pairing.pendingRequest(), devices: remote.pairing.list() };
        });
        electron_1.ipcMain.handle('bmfm:remote-import-identity', async (event) => {
            const win = assertTrusted(event);
            if (remote.listening || startingRemote)
                throw new Error('请先关闭遥控服务');
            if (!electron_1.safeStorage.isEncryptionAvailable())
                throw new Error('Windows 安全存储不可用');
            const pick = await electron_1.dialog.showOpenDialog(win, {
                title: '导入 PEM 证书与私钥',
                filters: [{ name: 'PEM', extensions: ['pem'] }],
                properties: ['openFile'],
            });
            if (pick.canceled)
                return false;
            if (remote.listening || startingRemote)
                throw new Error('请先关闭遥控服务');
            const file = pick.filePaths[0];
            if (node_fs_1.default.statSync(file).size > 128 * 1024)
                throw new Error('PEM 文件过大');
            const pem = node_fs_1.default.readFileSync(file, 'utf8');
            const certs = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
            const key = pem.match(/-----BEGIN (PRIVATE KEY|RSA PRIVATE KEY|EC PRIVATE KEY)-----[\s\S]*?-----END \1-----/)?.[0];
            if (!certs?.length || !key)
                throw new Error('PEM 必须包含证书和未加密私钥');
            const certificate = new node_crypto_1.X509Certificate(certs[0]);
            if (!certificate.checkPrivateKey((0, node_crypto_1.createPrivateKey)(key)))
                throw new Error('证书和私钥不匹配');
            saveRemoteIdentity({
                cert: certs.join('\n'),
                key: electron_1.safeStorage.encryptString(key).toString('base64'),
            });
            return true;
        });
        electron_1.ipcMain.handle('bmfm:remote-start', (event, host) => {
            assertTrusted(event);
            if (typeof host !== 'string' || !(0, remote_listener_1.remoteInterfaces)().includes(host))
                throw new Error('请选择局域网地址');
            return startRemote(host);
        });
        electron_1.ipcMain.handle('bmfm:remote-stop', (event) => {
            assertTrusted(event);
            closeRemote();
        });
        electron_1.ipcMain.handle('bmfm:remote-invite', (event) => {
            assertTrusted(event);
            if (!remote.listening || !remoteAddress)
                throw new Error('请先开启遥控');
            return { address: remoteAddress, name: (0, node_os_1.hostname)(), ...remote.pairing.invite() };
        });
        electron_1.ipcMain.handle('bmfm:remote-confirm', (event, id, accepted) => {
            assertTrusted(event);
            return typeof id === 'string' && typeof accepted === 'boolean' && remote.pairing.confirm(id, accepted);
        });
        electron_1.ipcMain.handle('bmfm:remote-revoke', (event, id) => {
            assertTrusted(event);
            if (typeof id !== 'string' || !remote.pairing.revoke(id))
                return false;
            remote.files.cancel(undefined, id);
            return true;
        });
        electron_1.ipcMain.handle('bmfm:download-temp-usage', (event) => {
            assertTrusted(event);
            return { bytes: library.downloadTempUsage(), limit: library_1.DOWNLOAD_TEMP_FILE_LIMIT };
        });
        electron_1.ipcMain.handle('bmfm:clear-download-temp', (event) => {
            assertTrusted(event);
            return { bytes: library.clearDownloadTemp(), limit: library_1.DOWNLOAD_TEMP_FILE_LIMIT };
        });
        electron_1.ipcMain.handle('bmfm:cover-cache-usage', (event) => {
            assertTrusted(event);
            return coverCache.usage();
        });
        electron_1.ipcMain.handle('bmfm:clear-cover-cache', (event) => {
            assertTrusted(event);
            coverCache.clear();
            return coverCache.usage();
        });
        electron_1.ipcMain.handle('bmfm:get-capabilities', async (event) => {
            assertTrusted(event);
            const st = stateService.dataDir;
            return {
                ...types_1.DESKTOP_CAPABILITIES,
                dataDir: st,
                musicDir: library.getMusicDir(),
                paths: {
                    userData: electron_1.app.getPath('userData'),
                    dataDir: st,
                    state: stateService.storagePath,
                    lastGood: stateService.lastGoodPath,
                    accounts: stateService.accountsPath,
                    music: library.getMusicDir(),
                },
            };
        });
        electron_1.ipcMain.handle('bmfm:load-state', async (event) => {
            assertTrusted(event);
            const snap = stateService.loadState();
            return {
                schema: 1,
                revision: snap.revision,
                seq: snap.seq,
                state: snap.state || null,
                accounts: snap.accounts || {},
                savedAt: snap.savedAt,
                recoveredFrom: snap.recoveredFrom,
                storage: snap.storage,
            };
        });
        electron_1.ipcMain.handle('bmfm:migration-copies', (event) => {
            assertTrusted(event);
            return stateService.migrationCopies();
        });
        electron_1.ipcMain.handle('bmfm:webdav', async (event, action, args) => {
            assertTrusted(event);
            if (!webDav || !Array.isArray(args))
                return { error: 'BAD_REQUEST' };
            try {
                if (action === 'status')
                    return { value: webDav.status() };
                if (action === 'configure')
                    return { value: webDav.configure(args[0]) };
                if (action === 'disconnect')
                    return { value: webDav.disconnect() };
                if (action === 'cancel') {
                    webDav.cancel(args[0]);
                    return { value: true };
                }
                if (action === 'request') {
                    const opts = args[3];
                    return { value: await webDav.request(args[0], args[1], args[2], opts && typeof opts === 'object' ? opts : {}) };
                }
            }
            catch (error) {
                const code = error instanceof Error ? error.message : '';
                return { error: /^[A-Z_]+$/.test(code) ? code : 'SECURE_STORAGE' };
            }
            return { error: 'BAD_REQUEST' };
        });
        electron_1.ipcMain.handle('bmfm:private-library', async (event, action, args) => {
            assertTrusted(event);
            if (!privateLibrary || !Array.isArray(args))
                return { error: 'INVALID_REQUEST' };
            try {
                if (action === 'list')
                    return { value: privateLibrary.list() };
                if (action === 'connect')
                    return { value: await privateLibrary.connect(args[0]) };
                if (action === 'remove') {
                    privateLibrary.remove(args[0]);
                    return { value: true };
                }
                if (action === 'resource')
                    return { value: privateLibrary.resource(args[0], args[1], args[2]) };
                if (action === 'cancel') {
                    privateLibrary.cancel(args[0]);
                    return { value: true };
                }
                if (action === 'metadata')
                    return { value: await privateLibrary.metadata(args[0], args[1], args[2], args[3]) };
            }
            catch (error) {
                const code = error instanceof Error ? error.message : '';
                return { error: /^[A-Z_]+$/.test(code) ? code : 'SECURE_STORAGE' };
            }
            return { error: 'INVALID_REQUEST' };
        });
        electron_1.ipcMain.handle('bmfm:save-state', async (event, payload) => {
            assertTrusted(event);
            if (!payload || typeof payload !== 'object')
                return { ok: false, reason: '参数无效', revision: stateService.loadState().revision };
            if (!payload.state || typeof payload.state !== 'object' || Array.isArray(payload.state)) {
                return { ok: false, reason: '状态不是对象' };
            }
            const raw = JSON.stringify(payload.state);
            if (raw.length > 20 * 1024 * 1024)
                return { ok: false, reason: '状态体积超限' };
            const clientId = typeof payload.clientId === 'string' && payload.clientId.length <= 64 && payload.clientId ? payload.clientId : 'main';
            const seq = Math.max(1, Math.floor(Number(payload.seq) || 1));
            const baseRevision = Math.max(0, Math.floor(Number(payload.baseRevision ?? payload.revision) || 0));
            return await stateService.saveState({ schema: 1, baseRevision, seq, clientId, state: JSON.parse(raw) });
        });
        electron_1.ipcMain.handle('bmfm:flush-state', async (event) => {
            assertTrusted(event);
            await stateService.flush();
            return { ok: true };
        });
        electron_1.ipcMain.handle('bmfm:read-checkpoint', (event) => {
            assertTrusted(event);
            if (!playbackCheckpoint)
                throw new Error('播放进度存储不可用');
            return playbackCheckpoint.read();
        });
        electron_1.ipcMain.handle('bmfm:save-checkpoint', (event, value) => {
            assertTrusted(event);
            if (!playbackCheckpoint)
                throw new Error('播放进度存储不可用');
            playbackCheckpoint.write(value);
        });
        electron_1.ipcMain.handle('bmfm:local-content-id', (event, id) => {
            assertTrusted(event);
            return typeof id === 'string' && id.length <= 128 ? library.localContentId(id) : null;
        });
        electron_1.ipcMain.handle('bmfm:pick-audio', async (event) => {
            const win = assertTrusted(event);
            const r = await electron_1.dialog.showOpenDialog(win, {
                title: '选择要导入的音频文件',
                properties: ['openFile', 'multiSelections'],
                filters: [
                    { name: '音频文件', extensions: ['mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'ape', 'wma'] },
                ],
            });
            if (r.canceled || !r.filePaths.length)
                return [];
            return library.registerPaths(r.filePaths);
        });
        electron_1.ipcMain.handle('bmfm:register-files', async (event, items) => {
            assertTrusted(event);
            if (!Array.isArray(items) || !items.length)
                return [];
            const paths = items
                .slice(0, 500)
                .map((it) => (it && typeof it.path === 'string' ? node_path_1.default.resolve(it.path) : ''))
                .filter(Boolean);
            return library.registerPaths(paths);
        });
        electron_1.ipcMain.handle('bmfm:relocate-file', async (event, fileId, explicitPath) => {
            const win = assertTrusted(event);
            if (typeof fileId !== 'string' || !/^f_[a-f0-9]{24}$/.test(fileId))
                return { ok: false, reason: '无效的文件 ID' };
            if (typeof explicitPath === 'string' && explicitPath.trim()) {
                return library.relocateFile(fileId, node_path_1.default.resolve(explicitPath.trim()));
            }
            const r = await electron_1.dialog.showOpenDialog(win, {
                title: '重新定位音频文件',
                properties: ['openFile'],
                filters: [{ name: '音频文件', extensions: ['mp3', 'flac', 'm4a', 'aac', 'wav', 'ogg', 'opus'] }],
            });
            if (r.canceled || !r.filePaths[0])
                return { ok: false, reason: '已取消选择' };
            return library.relocateFile(fileId, r.filePaths[0]);
        });
        electron_1.ipcMain.handle('bmfm:reconcile-files', async (event, ids) => {
            assertTrusted(event);
            return library.validateFileIds(Array.isArray(ids) ? ids.slice(0, 20000) : []);
        });
        electron_1.ipcMain.handle('bmfm:reconcile-downloads', async (event, records) => {
            assertTrusted(event);
            return library.reconcileDownloads(Array.isArray(records) ? records.slice(0, 5000) : []);
        });
        electron_1.ipcMain.handle('bmfm:export-backup', async (event, json, defaultName) => {
            const win = assertTrusted(event);
            if (typeof json !== 'string' || json.length > 20 * 1024 * 1024)
                throw new Error('导出内容无效或过大');
            JSON.parse(json); // 确保写出的备份是合法 JSON
            const cleanName = (typeof defaultName === 'string' && defaultName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)) || 'BMFreeMusic-backup.json';
            const r = await electron_1.dialog.showSaveDialog(win, {
                title: '导出备份文件',
                defaultPath: node_path_1.default.join(electron_1.app.getPath('documents'), cleanName.endsWith('.json') ? cleanName : `${cleanName}.json`),
                filters: [{ name: 'JSON 备份', extensions: ['json'] }],
            });
            if (r.canceled || !r.filePath)
                return 'cancelled';
            const tmp = `${r.filePath}.tmp-bmfm`;
            node_fs_1.default.writeFileSync(tmp, json, 'utf8');
            node_fs_1.default.renameSync(tmp, r.filePath);
            return 'saved';
        });
        electron_1.ipcMain.handle('bmfm:save-share-card', async (event, encoded) => {
            const win = assertTrusted(event);
            if (typeof encoded !== 'string' || encoded.length > 4 * 1024 * 1024)
                return 'invalid';
            const png = Buffer.from(encoded, 'base64');
            if (png.length < 8 || !png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
                return 'invalid';
            const target = await electron_1.dialog.showSaveDialog(win, {
                title: '保存分享卡片',
                defaultPath: node_path_1.default.join(electron_1.app.getPath('documents'), `BMFreeMusic-card-${Date.now()}.png`),
                filters: [{ name: 'PNG 图片', extensions: ['png'] }],
            });
            if (target.canceled || !target.filePath)
                return 'cancelled';
            await node_fs_1.default.promises.writeFile(target.filePath, png);
            return 'saved';
        });
        electron_1.ipcMain.handle('bmfm:import-backup', async (event) => {
            const win = assertTrusted(event);
            const r = await electron_1.dialog.showOpenDialog(win, {
                title: '选择备份文件（支持安卓备份 JSON）',
                properties: ['openFile'],
                filters: [{ name: 'JSON 备份', extensions: ['json'] }],
            });
            if (r.canceled || !r.filePaths[0])
                return { ok: false, cancelled: true };
            const fp = r.filePaths[0];
            const st = node_fs_1.default.statSync(fp);
            if (st.size > 25 * 1024 * 1024)
                return { ok: false, error: '备份文件超过 25MB' };
            return { ok: true, text: node_fs_1.default.readFileSync(fp, 'utf8'), name: node_path_1.default.basename(fp) };
        });
        electron_1.ipcMain.handle('bmfm:create-snapshot', async (event, reason) => {
            assertTrusted(event);
            return stateService.createRollbackSnapshot(typeof reason === 'string' ? reason.slice(0, 40) : 'pre-import');
        });
        electron_1.ipcMain.handle('bmfm:create-local-backup', async (event, kind) => {
            assertTrusted(event);
            return new backups_1.LibraryBackups(stateService, types_1.WINDOWS_VERSION).create(kind);
        });
        electron_1.ipcMain.handle('bmfm:list-local-backups', async (event) => {
            assertTrusted(event);
            return new backups_1.LibraryBackups(stateService, types_1.WINDOWS_VERSION).list();
        });
        electron_1.ipcMain.handle('bmfm:read-local-backup', async (event, id) => {
            assertTrusted(event);
            const document = new backups_1.LibraryBackups(stateService, types_1.WINDOWS_VERSION).read(id);
            if (!document)
                throw new Error('找不到可读取的备份。');
            return document;
        });
        electron_1.ipcMain.handle('bmfm:rollback-import', async (event) => {
            assertTrusted(event);
            const r = stateService.rollbackLastImport();
            return {
                ok: r.ok,
                state: r.snapshot?.state || null,
                accounts: r.snapshot?.accounts || {},
                reason: r.reason,
            };
        });
        electron_1.ipcMain.handle('bmfm:get-preferences', async (event) => {
            assertTrusted(event);
            return { ...library.getPreferences(), musicDir: library.getMusicDir() };
        });
        electron_1.ipcMain.handle('bmfm:set-preferences', async (event, patch) => {
            assertTrusted(event);
            if (!patch || typeof patch !== 'object' || Array.isArray(patch))
                return library.getPreferences();
            const clean = {};
            if (patch.closeBehavior === 'ask' || patch.closeBehavior === 'tray' || patch.closeBehavior === 'exit')
                clean.closeBehavior = patch.closeBehavior;
            if (typeof patch.closePromptShown === 'boolean')
                clean.closePromptShown = patch.closePromptShown;
            const res = library.setPreferences(clean);
            return { ...res, musicDir: library.getMusicDir() };
        });
        electron_1.ipcMain.handle('bmfm:pick-music-dir', async (event) => {
            const win = assertTrusted(event);
            const r = await electron_1.dialog.showOpenDialog(win, {
                title: '选择下载与音乐目录（卸载不会删除该目录）',
                properties: ['openDirectory', 'createDirectory'],
            });
            if (r.canceled || !r.filePaths[0])
                return { ok: false, cancelled: true };
            const dir = library.setMusicDir(r.filePaths[0]);
            return { ok: true, dir };
        });
        electron_1.ipcMain.handle('bmfm:open-folder', async (event, kind) => {
            assertTrusted(event);
            if (kind === 'music') {
                const err = await electron_1.shell.openPath(library.getMusicDir());
                return { ok: !err, error: err || undefined };
            }
            if (kind === 'config') {
                electron_1.shell.showItemInFolder(stateService.storagePath);
                return { ok: true };
            }
            if (kind === 'data') {
                const err = await electron_1.shell.openPath(stateService.dataDir);
                return { ok: !err, error: err || undefined };
            }
            return { ok: false };
        });
        electron_1.ipcMain.handle('bmfm:start-download', async (event, req) => {
            assertTrusted(event);
            if (!req || typeof req.url !== 'string')
                throw new Error('下载地址无效');
            const clean = {
                url: req.url,
                referer: typeof req.referer === 'string' ? req.referer : undefined,
                cookie: typeof req.cookie === 'string' ? req.cookie : undefined,
                filename: typeof req.filename === 'string' ? req.filename : 'audio.mp3',
                meta: req.meta && typeof req.meta === 'object' && !Array.isArray(req.meta) ? req.meta : undefined,
            };
            return library.startDownload(clean);
        });
        electron_1.ipcMain.handle('bmfm:download-status', async (event, taskId) => {
            assertTrusted(event);
            if (typeof taskId !== 'string')
                return null;
            return library.getDownloadStatus(taskId);
        });
        electron_1.ipcMain.handle('bmfm:cancel-download', async (event, taskId) => {
            assertTrusted(event);
            if (typeof taskId !== 'string')
                return { ok: false, reason: '任务 ID 无效' };
            return library.cancelDownload(taskId);
        });
        // 渲染层只发指令：play/pause/prev/next 回主窗口 player 处理，托盘绝不自己播放
        electron_1.ipcMain.handle('bmfm:notify-now-playing', async (event, info) => {
            assertTrusted(event);
            if (!info || typeof info !== 'object')
                return { ok: false };
            const name = typeof info.name === 'string' ? info.name.slice(0, 100) : '';
            const artist = typeof info.artist === 'string' ? info.artist.slice(0, 100) : '';
            const isPlaying = !!info.isPlaying;
            shellCtl.updateNowPlaying({ name, artist, isPlaying });
            // 同时驱动系统防休眠（隐藏到托盘也保持）
            syncPowerBlocker(isPlaying);
            return { ok: true };
        });
        electron_1.ipcMain.handle('bmfm:check-update', async (event) => {
            assertTrusted(event);
            return await (0, updater_1.checkWindowsUpdate)(types_1.WINDOWS_VERSION);
        });
        electron_1.ipcMain.handle('bmfm:open-update-link', async (event, url) => {
            assertTrusted(event);
            if (typeof url !== 'string' || (!(0, updater_1.isWindowsInstallerUrl)(url) && !(0, updater_1.isWindowsReleasePage)(url))) {
                return { ok: false };
            }
            await electron_1.shell.openExternal(url);
            return { ok: true };
        });
        electron_1.ipcMain.handle('bmfm:open-external', async (event, url) => {
            assertTrusted(event);
            if (typeof url !== 'string' || !(0, updater_1.isAllowedExternalUrl)(url)) {
                return { ok: false, error: '链接不在允许范围内' };
            }
            await electron_1.shell.openExternal(url);
            return { ok: true };
        });
        electron_1.ipcMain.handle('bmfm:minimize-to-tray', async (event) => {
            assertTrusted(event);
            shellCtl.hideWindow();
            return { ok: true };
        });
        electron_1.ipcMain.handle('bmfm:quit-app', async (event) => {
            assertTrusted(event);
            shellCtl.requestQuit();
            return { ok: true };
        });
        // 渲染层启动失败自报（boot-windows.js 捕获到异常时回调）
        electron_1.ipcMain.handle('bmfm:report-boot-failure', async (event, detail) => {
            assertTrusted(event);
            const text = typeof detail === 'string' ? detail : String(detail?.message || detail || '未知错误');
            bootTrace(`RENDERER-BOOT-FAIL ${text.slice(0, 400)}`);
            launchState.phase = 'crashed';
            launchState.reason = `界面启动失败：${text.slice(0, 400)}`;
            if (mainWindow && !mainWindow.isDestroyed())
                mainWindow.show();
            setTimeout(() => showStartupFailure(launchState.reason), 300);
            return { ok: true };
        });
    };
    electron_1.app.on('second-instance', () => {
        if (mainWindow && !mainWindow.isDestroyed())
            shellCtl?.showWindow();
        else
            mainWindow = createMainWindow();
    });
    electron_1.app.on('window-all-closed', () => {
        // 桌面应用关闭窗口默认最小化到托盘（若用户选择了退出则 app.quit 已触发）
        if (process.platform !== 'darwin' && shellCtl?.isQuitting())
            electron_1.app.quit();
    });
    electron_1.app.on('activate', () => {
        if (!mainWindow)
            mainWindow = createMainWindow();
        else
            shellCtl?.showWindow();
    });
    electron_1.app.on('before-quit', (event) => {
        if (closeFlushInProgress)
            return;
        event.preventDefault();
        closeFlushInProgress = true;
        closeRemote();
        shellCtl?.markQuitting();
        const finish = async () => {
            try {
                await Promise.all([
                    stateService?.flush() || Promise.resolve(),
                    library?.shutdown() || Promise.resolve(),
                ]);
            }
            catch { /* 忽略退出阶段异常，照常退出 */ }
            shellCtl?.destroy();
            if (mediaBlockerState.id !== null) {
                try {
                    electron_1.powerSaveBlocker.stop(mediaBlockerState.id);
                }
                catch { /* noop */ }
                mediaBlockerState.id = null;
            }
            electron_1.app.exit(0);
        };
        void finish();
    });
    electron_1.app.whenReady().then(async () => {
        electron_1.Menu.setApplicationMenu(null);
        const sqliteDir = electron_1.app.isPackaged
            ? node_path_1.default.join(process.resourcesPath, 'sqlite-runtime')
            : node_path_1.default.join(electron_1.app.getAppPath(), '.build', 'sqlite-runtime');
        const sqlite = await (0, sqlite_library_1.initSQLiteRuntime)(sqliteDir).catch((error) => {
            console.warn('[state] SQLite 运行时无法加载', error instanceof Error ? error.message : String(error));
            return null;
        });
        stateService = new state_1.StateService(electron_1.app.getPath('userData'), sqlite);
        if (sqlite)
            playbackCheckpoint = new sqlite_library_1.PlaybackCheckpoint(sqlite, node_path_1.default.join(stateService.dataDir, 'playback.sqlite'));
        webDav = new webdav_1.WebDavService(stateService.dataDir);
        privateLibrary = new private_library_1.PrivateLibraryService(stateService.dataDir);
        library = new library_1.LibraryService(electron_1.app.getPath('userData'), {
            onStatusChange: (info) => {
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('bmfm:event:download-status', info);
                }
            },
        });
        // 下载通道：每次跳转请求都校验公网地址，拒绝内网 SSRF
        library.setStreamFetch(async (url, init) => {
            const headers = { ...init.headers };
            const { response, cleanup } = await (0, gateway_1.safeFetchRaw)(url, {
                method: 'GET',
                headers,
                signal: init.signal,
                maxRedirects: 5,
                headerTimeoutMs: 20000,
            });
            // 成功后由 library 读取并消费 body，无需 cleanup；失败清理控制器
            try {
                if (!response.ok)
                    cleanup();
            }
            catch {
                cleanup();
            }
            return response;
        });
        void gateway_1.assertSafeTarget; // 导出引用保留
        coverCache = new cover_cache_1.CoverCache(stateService.dataDir);
        gateway = new gateway_1.Gateway(library, {
            coverCache,
            resizeCover(bytes, size) {
                const image = electron_1.nativeImage.createFromBuffer(bytes);
                if (image.isEmpty())
                    return null;
                const { width, height } = image.getSize();
                if (Math.max(width, height) <= size)
                    return image.toPNG();
                const dimensions = width >= height ? { width: size } : { height: size };
                return image.resize({ ...dimensions, quality: 'better' }).toPNG();
            },
        });
        (0, protocol_1.installProtocolHandler)({
            rendererDir: rendererDir(),
            apiHandler: (req) => new URL(req.url).pathname.startsWith('/api/private-media/')
                ? privateLibrary.serve(req) : gateway.handle(req),
        });
        registerIpc();
        mainWindow = createMainWindow();
        shellCtl = new shell_1.ShellController({
            prefs: {
                getCloseBehavior: () => library.getPreferences().closeBehavior || 'ask',
                setCloseBehavior: (b) => { library.setPreferences({ closeBehavior: b }); },
            },
            sendCommand: (cmd) => {
                if (mainWindow && !mainWindow.isDestroyed())
                    mainWindow.webContents.send('bmfm:event:command', cmd);
            },
            onWindowHiddenChange: (hidden) => {
                if (mainWindow && !mainWindow.isDestroyed())
                    mainWindow.webContents.send('bmfm:event:visibility', hidden ? 'hidden' : 'visible');
            },
        });
        shellCtl.attachWindow(mainWindow, node_path_1.default.join(rendererDir(), 'assets', 'icon-512.png'));
        void shell_1.defaultTrayIconPath;
        if (process.env.BMFM_E2E === '1') {
            const runnerPath = process.env.BMFM_E2E_RUNNER
                ? node_path_1.default.resolve(process.env.BMFM_E2E_RUNNER)
                : node_path_1.default.resolve(__dirname, '..', '..', 'tests', 'e2e', 'in-app-runner.cjs');
            if (node_fs_1.default.existsSync(runnerPath)) {
                const runInApp = require(runnerPath);
                const getWindow = () => mainWindow;
                setTimeout(() => {
                    void runInApp({ getWindow, stateService, library, gateway, shellCtl, app: electron_1.app, coverCache,
                        startRemoteFixture: async () => {
                            const address = await startRemote('127.0.0.1', 0);
                            const identity = JSON.parse(node_fs_1.default.readFileSync(remoteIdentityFile(), 'utf8'));
                            const certificate = new node_crypto_1.X509Certificate(Buffer.from(identity.cert, 'base64'));
                            return { address, cert: certificate.toString() };
                        },
                    }).catch((e) => {
                        console.error('[E2E fatal]', e);
                        process.exit(99);
                    });
                }, 600);
            }
        }
        // 兜底：界面迟迟没就绪就如实告知，而不是让用户对着任务栏猜
        setTimeout(() => {
            if (launchState.phase !== 'boot')
                return;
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
        electron_1.app.whenReady().then(() => showStartupFailure(launchState.reason)).catch(() => electron_1.app.exit(1));
    }
}
