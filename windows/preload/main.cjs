/**
 * 预加载桥：只暴露具名白名单方法，contextIsolation + sandbox，绝不暴露通用 ipc / Node 能力。
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel) {
  return (fn) => {
    if (typeof fn !== 'function') return () => {};
    const listener = (_event, payload) => {
      try { fn(payload); } catch { /* noop */ }
    };
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('bmfmDesktop', {
  // 状态与能力
  getCapabilities: () => ipcRenderer.invoke('bmfm:get-capabilities'),
  downloadTempUsage: () => ipcRenderer.invoke('bmfm:download-temp-usage'),
  clearDownloadTemp: () => ipcRenderer.invoke('bmfm:clear-download-temp'),
  acceptRemoteFile: (id) => ipcRenderer.invoke('bmfm:remote-file-accept', id),
  cancelRemoteFile: (id) => ipcRenderer.invoke('bmfm:remote-file-cancel', id),
  remoteStatus: () => ipcRenderer.invoke('bmfm:remote-status'),
  importRemoteIdentity: () => ipcRenderer.invoke('bmfm:remote-import-identity'),
  startRemote: (host) => ipcRenderer.invoke('bmfm:remote-start', host),
  stopRemote: () => ipcRenderer.invoke('bmfm:remote-stop'),
  remoteInvite: () => ipcRenderer.invoke('bmfm:remote-invite'),
  confirmRemote: (id, accepted) => ipcRenderer.invoke('bmfm:remote-confirm', id, accepted),
  revokeRemote: (id) => ipcRenderer.invoke('bmfm:remote-revoke', id),
  onRemotePlayback: subscribe('bmfm:event:remote-playback'),
  remotePlaybackResult: (id, result) => ipcRenderer.invoke('bmfm:remote-playback-result', id, result),
  coverCacheUsage: () => ipcRenderer.invoke('bmfm:cover-cache-usage'),
  clearCoverCache: () => ipcRenderer.invoke('bmfm:clear-cover-cache'),
  loadState: () => ipcRenderer.invoke('bmfm:load-state'),
  migrationCopies: () => ipcRenderer.invoke('bmfm:migration-copies'),
  saveState: (snapshot) => ipcRenderer.invoke('bmfm:save-state', snapshot),
  flushState: () => ipcRenderer.invoke('bmfm:flush-state'),
  readCheckpoint: () => ipcRenderer.invoke('bmfm:read-checkpoint'),
  saveCheckpoint: (value) => ipcRenderer.invoke('bmfm:save-checkpoint', value),
  webDavStatus: () => ipcRenderer.invoke('bmfm:webdav', 'status', []),
  configureWebDav: (value) => ipcRenderer.invoke('bmfm:webdav', 'configure', [value]),
  webDavRequest: (id, method, name, options) => ipcRenderer.invoke('bmfm:webdav', 'request', [id, method, name, options]),
  cancelWebDavRequest: (id) => ipcRenderer.invoke('bmfm:webdav', 'cancel', [id]),
  disconnectWebDav: () => ipcRenderer.invoke('bmfm:webdav', 'disconnect', []),
  privateLibrary: (action, ...args) => ipcRenderer.invoke('bmfm:private-library', action, args),

  // 本地文件（只传 ID，主进程保存路径映射）
  localContentId: (id) => ipcRenderer.invoke('bmfm:local-content-id', id),
  pickAudio: () => ipcRenderer.invoke('bmfm:pick-audio'),
  registerFiles: (items) => ipcRenderer.invoke('bmfm:register-files', items),
  relocateFile: (fileId) => ipcRenderer.invoke('bmfm:relocate-file', fileId),
  reconcileFiles: (ids) => ipcRenderer.invoke('bmfm:reconcile-files', ids),
  reconcileDownloads: (records) => ipcRenderer.invoke('bmfm:reconcile-downloads', records),
  // 拖拽文件：路径由 preload 的 webUtils 在沙箱内解析，再交主进程校验 realpath
  pathsForFiles: (files) => {
    const out = [];
    const list = Array.from(files || []);
    for (const f of list) {
      try {
        const p = webUtils.getPathForFile(f);
        if (p) out.push({ path: p, name: f.name });
      } catch { /* ignore */ }
    }
    return out;
  },

  // 备份与回滚（返回 'saved' | 'cancelled' 符合接口约定）
  exportBackup: (json, defaultName) => ipcRenderer.invoke('bmfm:export-backup', json, defaultName),
  saveShareCard: (encoded) => ipcRenderer.invoke('bmfm:save-share-card', encoded),
  importBackup: () => ipcRenderer.invoke('bmfm:import-backup'),
  createRollbackSnapshot: (reason) => ipcRenderer.invoke('bmfm:create-snapshot', reason),
  createLocalBackup: (kind) => ipcRenderer.invoke('bmfm:create-local-backup', kind),
  listLocalBackups: () => ipcRenderer.invoke('bmfm:list-local-backups'),
  readLocalBackup: (id) => ipcRenderer.invoke('bmfm:read-local-backup', id),
  rollbackImport: () => ipcRenderer.invoke('bmfm:rollback-import'),

  // 目录与偏好
  getPreferences: () => ipcRenderer.invoke('bmfm:get-preferences'),
  setPreferences: (patch) => ipcRenderer.invoke('bmfm:set-preferences', patch),
  pickMusicDir: () => ipcRenderer.invoke('bmfm:pick-music-dir'),
  openFolder: (kind) => ipcRenderer.invoke('bmfm:open-folder', kind),

  // 下载任务
  startDownload: (req) => ipcRenderer.invoke('bmfm:start-download', req),
  getDownloadStatus: (taskId) => ipcRenderer.invoke('bmfm:download-status', taskId),
  cancelDownload: (taskId) => ipcRenderer.invoke('bmfm:cancel-download', taskId),
  onDownloadStatus: subscribe('bmfm:event:download-status'),

  // 托盘 / 窗口 / 播放指令（托盘只发指令，播放由主窗口 player 执行）
  onCommand: subscribe('bmfm:event:command'),
  onWindowRestored: subscribe('bmfm:event:window-restored'),
  onWindowHidden: subscribe('bmfm:event:window-hidden'),
  onWindowVisibility: subscribe('bmfm:event:visibility'),
  notifyNowPlaying: (info) => ipcRenderer.invoke('bmfm:notify-now-playing', info),
  minimizeToTray: () => ipcRenderer.invoke('bmfm:minimize-to-tray'),
  quitApp: () => ipcRenderer.invoke('bmfm:quit-app'),

  // Windows 独立手动更新检查与外链
  checkUpdate: () => ipcRenderer.invoke('bmfm:check-update'),
  openUpdateLink: (url) => ipcRenderer.invoke('bmfm:open-update-link', url),
  openExternalUrl: (url) => ipcRenderer.invoke('bmfm:open-external', url),

  // 启动失败自报：渲染层任何一步抛错都要能弹出原生提示框，而不是停在白屏
  reportBootFailure: (detail) => ipcRenderer.invoke('bmfm:report-boot-failure', detail),
});
