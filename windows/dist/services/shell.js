"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ShellController = void 0;
exports.defaultTrayIconPath = defaultTrayIconPath;
/**
 * 托盘、关闭行为（询问 / 最小化到托盘 / 退出）、媒体键与电源保持。
 * 托盘只发送播放指令给渲染层唯一 audio/player，绝不创建第二套音频队列。
 */
const electron_1 = require("electron");
const node_path_1 = __importDefault(require("node:path"));
class ShellController {
    tray = null;
    blockerId = null;
    win = null;
    quitting = false;
    promptingClose = false;
    prefs;
    sendCommand;
    onWindowHiddenChange;
    nowInfo = { name: '', artist: '', isPlaying: false };
    constructor(opts) {
        this.prefs = opts.prefs;
        this.sendCommand = opts.sendCommand;
        this.onWindowHiddenChange = opts.onWindowHiddenChange || (() => { });
    }
    markQuitting() { this.quitting = true; }
    attachWindow(win, iconPngPath) {
        if (this.tray) {
            try {
                this.tray.destroy();
            }
            catch { /* noop */ }
            this.tray = null;
        }
        this.win = win;
        const icon = electron_1.nativeImage.createFromPath(iconPngPath);
        const trayIcon = icon.isEmpty() ? electron_1.nativeImage.createEmpty() : icon.resize({ width: 24, height: 24 });
        this.tray = new electron_1.Tray(trayIcon);
        this.tray.setToolTip('BM Free Music');
        this.tray.on('click', () => this.showWindow());
        this.tray.on('double-click', () => this.showWindow());
        this.refreshTrayMenu();
    }
    refreshTrayMenu() {
        if (!this.tray)
            return;
        const np = this.nowInfo;
        const label = np.name
            ? `${np.name}${np.artist ? ' — ' + np.artist : ''}`.slice(0, 64)
            : '未在播放';
        const template = [
            { label, enabled: false },
            { type: 'separator' },
            { label: np.isPlaying ? '暂停' : '播放', click: () => this.sendCommand(np.isPlaying ? 'pause' : 'play') },
            { label: '上一首', click: () => this.sendCommand('prev') },
            { label: '下一首', click: () => this.sendCommand('next') },
            { type: 'separator' },
            { label: '显示主窗口', click: () => this.showWindow() },
            { type: 'separator' },
            { label: '退出 BM Free Music（停止播放）', click: () => this.requestQuit() },
        ];
        this.tray.setContextMenu(electron_1.Menu.buildFromTemplate(template));
    }
    updateNowPlaying(info) {
        this.nowInfo = { ...this.nowInfo, ...info };
        if (this.tray)
            this.tray.setToolTip(this.nowInfo.name ? `${this.nowInfo.name} - ${this.nowInfo.artist} · BM Free Music` : 'BM Free Music');
        this.syncBlocker();
        this.refreshTrayMenu();
    }
    setPlaying(isPlaying) {
        this.nowInfo.isPlaying = isPlaying;
        this.syncBlocker();
        this.refreshTrayMenu();
    }
    syncBlocker() {
        if (this.nowInfo.isPlaying && this.blockerId === null) {
            this.blockerId = electron_1.powerSaveBlocker.start('prevent-app-suspension');
        }
        else if (!this.nowInfo.isPlaying && this.blockerId !== null) {
            try {
                electron_1.powerSaveBlocker.stop(this.blockerId);
            }
            catch { /* noop */ }
            this.blockerId = null;
        }
    }
    isQuitting() { return this.quitting; }
    showWindow() {
        if (!this.win || this.win.isDestroyed())
            return;
        const win = this.win;
        if (win.isMinimized())
            win.restore();
        win.show();
        win.focus();
        this.onWindowHiddenChange(false);
        try {
            win.webContents.send('bmfm:event:window-restored');
        }
        catch { /* noop */ }
    }
    hideWindow() {
        if (!this.win || this.win.isDestroyed())
            return;
        this.win.hide();
        this.onWindowHiddenChange(true);
        try {
            this.win.webContents.send('bmfm:event:window-hidden');
        }
        catch { /* noop */ }
    }
    requestQuit() {
        this.quitting = true;
        electron_1.app.quit();
    }
    /**
     * 返回 true 表示允许真正关闭窗口；false 表示已拦截（转入托盘或弹出询问）。
     */
    async handleCloseRequest() {
        if (this.quitting)
            return true;
        const behavior = this.prefs.getCloseBehavior();
        if (behavior === 'exit') {
            this.quitting = true;
            electron_1.app.quit();
            return true;
        }
        if (behavior === 'tray') {
            this.hideWindow();
            return false;
        }
        if (this.promptingClose || !this.win || this.win.isDestroyed())
            return false;
        this.promptingClose = true;
        try {
            const res = await electron_1.dialog.showMessageBox(this.win, {
                type: 'question',
                title: '关闭 BM Free Music',
                message: '要最小化到系统托盘继续播放，还是退出播放器？',
                detail: '最小化到托盘后音乐会继续播放，点击托盘图标可随时恢复窗口。你也可以在「设置 → 数据」里随时更改此行为。',
                buttons: ['最小化到托盘（继续播放）', '退出并停止播放', '取消'],
                defaultId: 0,
                cancelId: 2,
                checkboxLabel: '记住我的选择',
                checkboxChecked: false,
                noLink: true,
            });
            if (res.response === 2)
                return false;
            const chosen = res.response === 0 ? 'tray' : 'exit';
            if (res.checkboxChecked)
                this.prefs.setCloseBehavior(chosen);
            if (chosen === 'tray') {
                this.hideWindow();
                return false;
            }
            this.quitting = true;
            electron_1.app.quit();
            return false;
        }
        finally {
            this.promptingClose = false;
        }
    }
    destroy() {
        if (this.blockerId !== null) {
            try {
                electron_1.powerSaveBlocker.stop(this.blockerId);
            }
            catch { /* noop */ }
            this.blockerId = null;
        }
        if (this.tray) {
            this.tray.destroy();
            this.tray = null;
        }
        this.win = null;
    }
}
exports.ShellController = ShellController;
/** 默认托盘图标路径（打包/开发均兼容） */
function defaultTrayIconPath() {
    return node_path_1.default.join(__dirname, '..', '..', 'assets', 'icon-512.png');
}
