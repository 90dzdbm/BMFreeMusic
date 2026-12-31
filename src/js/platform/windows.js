/**
 * windows.js — Windows 桌面运行时核心（纯逻辑 + Store 桥）
 * 设计要点：
 *  - 启动时由 boot-windows.js 先 loadState 注入内存快照，再动态 import app.js（Store 构造保持同步）；
 *  - 状态写盘走 StateService 串行写，使用 revision、clientId 和 seq 防止过期覆盖；
 *  - 本地文件只以稳定 fileId 引用，不写死绝对路径、不用 blob: 临时地址，移动后可用 fileId 重新定位；
 *  - 导入安卓备份前过滤聚合站源、桌面歌词、proxyPrefix、blob: URL、安卓下载任务与路径。
 */
import { WIN_UNSUPPORTED_SOURCE_KEYS } from './detect.js';

const UNSUPPORTED_SET = new Set(WIN_UNSUPPORTED_SOURCE_KEYS);
const DESK_LYRIC_KEYS = ['deskLyrics', 'deskLyricsColor', 'deskLyricsAlpha', 'deskLyricsDraggable'];

const isObj = (v) => !!(v && typeof v === 'object' && !Array.isArray(v));

function cleanTrackForDesktop(t, report) {
  if (!isObj(t)) return t;
  const out = { ...t };
  const ex = isObj(out.extra) ? { ...out.extra } : {};
  if (typeof ex.blobUrl === 'string' && ex.blobUrl) {
    delete ex.blobUrl;
    if (report) report.droppedBlobUrls++;
  }
  // 预检缓存是上次会话的签名临时链接，跨设备/跨会话不可依赖
  delete ex.preResolved;
  // 清掉写死的 Windows/安卓本地绝对路径，统一交给 fileId 与重新定位
  for (const k of ['path', 'filePath', 'localPath', 'androidPath']) {
    if (typeof ex[k] === 'string' && (ex[k].includes('\\') || ex[k].startsWith('/') || /^[a-zA-Z]:/.test(ex[k]))) {
      delete ex[k];
      if (report) report.droppedAndroidPaths++;
    }
  }
  out.extra = ex;
  if (typeof out.url === 'string' && (out.url.startsWith('blob:') || out.url.startsWith('file:') || /^[a-zA-Z]:[\\/]/.test(out.url))) {
    delete out.url;
    if (report) report.droppedBlobUrls++;
  }
  return out;
}

/**
 * 清理导入/恢复的数据以符合 Windows 桌面能力（不修改入参）
 * 返回 { data, report }
 */
export function sanitizeWindowsBackup(input) {
  const report = {
    skippedSources: 0,
    droppedDeskLyrics: false,
    droppedBlobUrls: 0,
    droppedDownloads: 0,
    droppedAndroidPaths: 0,
  };
  if (!isObj(input)) return { data: input, report };
  const data = JSON.parse(JSON.stringify(input));

  if (isObj(data.settings)) {
    const s = data.settings;
    if (s.proxyPrefix !== undefined && s.proxyPrefix !== '/api') {
      s.proxyPrefix = '/api';
      report.droppedAndroidPaths++;
    }
    s.proxyPrefix = '/api';

    for (const key of ['enabledSources', 'prefSources']) {
      if (Array.isArray(s[key])) {
        const before = s[key].length;
        s[key] = s[key].filter((k) => !UNSUPPORTED_SET.has(k));
        report.skippedSources += (before - s[key].length);
      }
    }

    if (DESK_LYRIC_KEYS.some((k) => k in s)) report.droppedDeskLyrics = true;
    s.deskLyrics = false;
    delete s.deskLyricsColor;
    delete s.deskLyricsAlpha;
    delete s.deskLyricsDraggable;

    if (Array.isArray(s.downloadTasks) && s.downloadTasks.length) {
      report.droppedDownloads += s.downloadTasks.length;
      s.downloadTasks = [];
    } else if (!Array.isArray(s.downloadTasks)) {
      s.downloadTasks = [];
    }

    if (Array.isArray(s.downloads)) {
      const kept = [];
      for (const d of s.downloads) {
        // 安卓下载项只有文件名/任务记录，没有桌面登记的 fileId；不能伪装成桌面已下载文件
        if (isObj(d) && typeof d.fileId === 'string' && d.fileId) {
          const item = { ...d };
          delete item.path;
          kept.push(item);
        } else {
          report.droppedDownloads++;
        }
      }
      s.downloads = kept;
    }
  }

  for (const listKey of ['liked', 'recent', 'queue']) {
    if (Array.isArray(data[listKey])) {
      data[listKey] = data[listKey].map((t) => cleanTrackForDesktop(t, report));
    }
  }
  if (Array.isArray(data.playlists)) {
    data.playlists = data.playlists.map((p) => {
      if (!isObj(p)) return p;
      return {
        ...p,
        tracks: Array.isArray(p.tracks) ? p.tracks.map((t) => cleanTrackForDesktop(t, report)) : [],
      };
    });
  }
  return { data, report };
}

/** 从主进程快照构造初始 Store state（同步返回纯对象） */
export function buildInitialDesktopState(snap) {
  const snapState = isObj(snap?.state) ? snap.state : {};
  const merged = { ...snapState };
  if (isObj(snap?.accounts) && Object.keys(snap.accounts).length) {
    merged.accounts = { ...(isObj(snapState.accounts) ? snapState.accounts : {}), ...snap.accounts };
  }
  if (!merged._savedAt) merged._savedAt = Number(snap?.savedAt) || Date.now();
  const { data } = sanitizeWindowsBackup(merged);
  return data;
}

/** 本地文件登记信息 → 统一 Track（以 fileId 为稳定 id，不写 blob URL） */
export function localFileInfoToTrack(fi) {
  if (!fi || typeof fi.fileId !== 'string') return null;
  const fileName = String(fi.name || '未命名音频');
  const base = fileName.replace(/\.[^.]+$/, '');
  const m = base.match(/^(.+?)\s*[-–—]\s*(.+)$/);
  return {
    key: `local:${fi.fileId}`,
    id: fi.fileId,
    source: 'local',
    name: (m ? m[2] : base).trim(),
    artist: (m ? m[1] : '本地音乐').trim() || '本地音乐',
    album: '本地文件',
    duration: Number(fi.duration) || 0,
    cover: '',
    missing: !!fi.missing,
    extra: {
      localFileId: fi.fileId,
      fileName,
      size: Number(fi.size) || 0,
      desktopLocal: true,
    },
  };
}

/** 从本地文件信息列表构建可播放曲目（自动剔除登记失败的项） */
export function tracksFromFileInfos(list) {
  return (Array.isArray(list) ? list : []).map(localFileInfoToTrack).filter(Boolean);
}

/**
 * 创建供 store.js 调用的同步读写桥：
 *  - loadSync() 返回最近一次内存快照（同步，满足 Store 构造器）；
 *  - save(state) 立即序列化进内存，再通过串行队列合并连续变更写文件；
 *  - 遇到 baseRevision/seq 过期拒绝，只更新基线后把最新 pending 快照重投一次，绝不拿旧状态覆盖新状态。
 */
export function createDesktopStoreBridge(desk, initialSnapshot, initialState) {
  let revision = Number(initialSnapshot?.revision) || 0;
  let seq = Number(initialSnapshot?.seq) || 0;
  const clientId = `win_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  let memoryState = initialState;
  let pending = null;
  let running = false;
  let lastError = null;
  const idleWaiters = [];

  const notifyIdle = () => {
    if (running || pending) return;
    const list = idleWaiters.splice(0);
    for (const fn of list) fn();
  };

  const pump = async () => {
    if (running) return;
    running = true;
    try {
      while (pending) {
        const batch = pending;
        pending = null;
        const payload = {
          schema: 1,
          baseRevision: revision,
          seq: ++seq,
          clientId,
          state: batch,
        };
        let res;
        try {
          res = await desk.saveState(payload);
        } catch (err) {
          lastError = err?.message || String(err);
          break;
        }
        if (res && res.ok) {
          revision = Number(res.revision) || revision;
          lastError = null;
        } else if (res?.conflict) {
          lastError = res.reason || '曲库在其他会话中已更新';
        } else if (res && res.stale) {
          // 过期：对齐主进程最新 revision / seq，直接把该批次重投一次；更新期间若有新 save 会在下一轮发送
          revision = Math.max(revision, Number(res.revision) || 0);
          seq = Math.max(seq, Number(res.seq) || 0);
          try {
            const retry = await desk.saveState({ schema: 1, baseRevision: revision, seq: ++seq, clientId, state: batch });
            if (retry?.ok) { revision = Number(retry.revision) || revision; lastError = null; }
            else lastError = retry?.reason || res.reason || '状态写入被拒绝';
          } catch (err) { lastError = err?.message || String(err); }
        } else {
          lastError = res?.reason || '状态写入被拒绝';
        }
      }
    } finally {
      running = false;
      notifyIdle();
    }
  };

  return {
    loadSync() { return memoryState; },
    readOnly: initialSnapshot?.storage === 'read-only',
    migrationCopies: () => desk.migrationCopies?.() ?? [],
    backups: typeof desk.createLocalBackup === 'function' ? {
      createBackup: (kind) => desk.createLocalBackup(kind),
      listBackups: () => desk.listLocalBackups(),
      readBackup: (id) => desk.readLocalBackup(id),
    } : null,
    save(state) {
      try {
        const copy = JSON.parse(JSON.stringify(state));
        if (!Number.isFinite(Number(copy._savedAt))) copy._savedAt = Date.now();
        memoryState = copy;
        pending = copy;
        void pump();
      } catch (e) {
        console.warn('[windows-store] 快照序列化失败', e);
      }
    },
    async flush() {
      if (!running && pending) void pump();
      while (running || pending) {
        await new Promise((resolve) => idleWaiters.push(resolve));
      }
      try { await desk.flushState(); } catch { /* noop */ }
      return { ok: !lastError, error: lastError, revision };
    },
    getRevision: () => revision,
    getLastError: () => lastError,
  };
}
