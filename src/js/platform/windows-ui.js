/**
 * windows-ui.js — Windows 桌面交互集成（在 app.js 启动完成后由 boot-windows.js 调用一次）
 * 覆盖：原生本地文件导入（fileId）、拖入文件、右键菜单、单击选中/双击播放、鼠标侧键返回、
 * 托盘指令回主窗口 player（唯一 audio）、窗口隐藏暂停视觉/恢复定位当前句、Windows 后台下载、
 * 启动文件核对与重新定位、托盘续播的 Media Session 去重（不在主进程重复注册媒体键）。
 */
import { store } from '../core/store.js';
import { player, playbackSession } from '../core/player.js';
import { getList, openMenu, confirmDialog } from '../ui/components.js';
import { toastSuccess, toastError, toastInfo, toast } from '../ui/toast.js';
import { taskbar } from '../ui/taskbar.js';
import { ensureProgressLoop, pushProgressToViews } from '../core/progressloop.js';
import { tracksFromFileInfos } from './windows.js';

const desk = () => (typeof window !== 'undefined' ? window.bmfmDesktop : null);
const isInteractiveEl = (el) =>
  !!el?.closest?.('button, a, input, textarea, select, label, .chip, .src-chip, [data-act], [data-lx-open]');

function pointAnchor(x, y) {
  return {
    getBoundingClientRect: () => ({ left: x, right: x, top: y, bottom: y, width: 0, height: 0 }),
  };
}

function findTrackOnRow(row) {
  if (row.closest('#queueList')) {
    const qi = Number(row.dataset.qIndex ?? row.dataset.index);
    const t = store.state.queue[qi];
    return t ? { track: t, list: store.state.queue, index: qi, kind: 'queue' } : null;
  }
  const listId = row.dataset.list;
  const list = (listId && getList(listId)) || [];
  const index = Number(row.dataset.index);
  const track = list[index];
  if (!track) return null;
  return { track, list, index, kind: 'list' };
}

function playResolved(res) {
  if (!res) return;
  if (res.kind === 'queue') player.jumpTo(res.index);
  else player.playList(res.list, res.index);
}

export function markTracksMissingState(fileIdsMissing) {
  let changed = 0;
  const mark = (t) => {
    const fid = t?.extra?.localFileId;
    if (!fid) return;
    const next = fileIdsMissing.has(fid);
    if (!!t.missing !== next) { t.missing = next; changed++; }
  };
  (store.state.liked || []).forEach(mark);
  (store.state.queue || []).forEach(mark);
  (store.state.recent || []).forEach(mark);
  (store.state.playlists || []).forEach((p) => (p.tracks || []).forEach(mark));
  if (changed) store.flush();
  return changed;
}

export async function reconcileDesktopFiles() {
  const d = desk();
  if (!d) return { checked: 0, missing: 0 };
  const ids = new Set();
  const collect = (t) => { if (t?.source === 'local' && t.extra?.localFileId) ids.add(t.extra.localFileId); };
  (store.state.liked || []).forEach(collect);
  (store.state.queue || []).forEach(collect);
  (store.state.recent || []).forEach(collect);
  (store.state.playlists || []).forEach((p) => (p.tracks || []).forEach(collect));

  if (!ids.size) return { checked: 0, missing: 0 };
  try {
    const r = await d.reconcileFiles(Array.from(ids));
    const missingSet = new Set(Object.entries(r.existing || {}).filter(([, ok]) => !ok).map(([k]) => k));
    markTracksMissingState(missingSet);
    return { checked: ids.size, missing: missingSet.size };
  } catch (e) {
    console.warn('[windows-ui] 本地文件核对失败', e);
    return { checked: ids.size, missing: 0 };
  }
}

function addTracksToTargetOrPlay(tracks, label = '本地文件') {
  if (!tracks.length) {
    toastError('没有可导入的音频文件');
    return;
  }
  const targetPl = window.__bmfmAddFilesTo;
  if (targetPl) {
    const pl = store.getPlaylist(targetPl);
    if (pl) {
      store.addTracksToPlaylist(targetPl, tracks);
      toastSuccess(`已添加 ${tracks.length} 个文件到「${pl.name}」`);
      window.__bmfmAddFilesTo = null;
      window.dispatchEvent(new Event('hashchange'));
      return;
    }
  }
  store.enqueue(tracks, { next: false });
  player.playList(tracks, 0);
  toastSuccess(`已导入并开始播放 ${tracks.length} 个${label}`);
}

async function pickLocalAudioDialog() {
  const d = desk();
  if (!d) return;
  try {
    const infos = await d.pickAudio();
    if (!infos || !infos.length) return;
    addTracksToTargetOrPlay(tracksFromFileInfos(infos));
  } catch (e) {
    toastError(`导入失败：${e.message}`);
  }
}

window.__bmfmWindowsPickLocalAudio = pickLocalAudioDialog;

async function relocateTrackFile(track) {
  const d = desk();
  const fid = track?.extra?.localFileId;
  if (!d || !fid) return false;
  const res = await d.relocateFile(fid);
  if (!res?.ok) {
    if (res?.reason && res.reason !== '已取消选择') toastError(`重新定位失败：${res.reason}`);
    return false;
  }
  const missingSet = new Set();
  store.state.queue && markTracksMissingState(missingSet);
  void reconcileDesktopFiles().then(() => window.dispatchEvent(new Event('hashchange')));
  toastSuccess('已重新定位文件');
  return true;
}

function openTrackContextMenu(x, y, info) {
  const { track, list, index, kind } = info;
  const liked = store.isLiked(track);
  const items = [
    {
      label: '立即播放', icon: 'play',
      onClick: () => playResolved(info),
    },
    {
      label: '下一首播放', icon: 'next',
      onClick: () => { store.enqueue(track, { next: true }); toastSuccess('将在当前歌曲后播放'); },
    },
    {
      label: '加入播放队列', icon: 'queue',
      onClick: () => { store.enqueue(track, { next: false }); toastSuccess('已加入播放队列'); },
    },
    {
      label: liked ? '取消喜欢' : '加入喜欢', icon: liked ? 'heart_filled' : 'heart',
      onClick: () => store.toggleLike(track),
    },
    { separator: true },
  ];

  if (track.source === 'local' && track.extra?.localFileId) {
    items.push({
      label: track.missing ? '重新定位本地文件（文件已移动）…' : '更改文件位置映射…', icon: 'folder',
      onClick: async () => {
        if (await relocateTrackFile(track)) player.playList([track], 0);
      },
    });
    if (track.missing) {
      items[0].label = '尝试定位并播放';
      items[0].onClick = async () => { if (await relocateTrackFile(track)) playResolved(info); };
    }
  } else if (track.source !== 'local') {
    items.push({
      label: '下载到本地', icon: 'download',
      onClick: () => window.bmfm?.downloadTrack?.(track),
    });
  }

  if (kind === 'queue') {
    items.push({
      label: '从队列移除', icon: 'trash',
      onClick: () => player.removeFromQueue(index),
    });
  } else if (location.hash.startsWith('#/local/')) {
    const plId = decodeURIComponent(location.hash.slice('#/local/'.length).split('?')[0]);
    const pl = store.getPlaylist(plId);
    if (pl && !pl.locked) {
      items.push({
        label: `从「${pl.name}」移除`, icon: 'trash',
        onClick: () => {
          store.removeTrackFromPlaylist(plId, track.key);
          window.dispatchEvent(new Event('hashchange'));
        },
      });
    }
  }

  items.push({ separator: true }, {
    label: '复制歌曲信息', icon: 'link',
    onClick: async () => {
      try { await navigator.clipboard.writeText(`${track.name} - ${track.artist}`); toastSuccess('已复制'); } catch { toast(`${track.name} - ${track.artist}`); }
    },
  });
  void list;
  openMenu(pointAnchor(x, y), items, { align: 'start' });
}

function openBackgroundContextMenu(x, y) {
  openMenu(pointAnchor(x, y), [
    { label: '返回上一页', icon: 'prev', onClick: () => { if (history.length > 1) history.back(); } },
    { label: '刷新当前视图', icon: 'refresh', onClick: () => window.dispatchEvent(new Event('hashchange')) },
    { separator: true },
    { label: '切换深浅色主题', icon: 'theme', onClick: () => document.getElementById('btnTheme')?.click() },
    { label: '最小化到托盘（继续播放）', icon: 'queue', onClick: () => desk()?.minimizeToTray?.() },
    { label: '退出播放器', icon: 'trash', onClick: () => desk()?.quitApp?.() },
  ], { align: 'start' });
}

/* --------------------------------------------------------------------------
   Windows 后台下载（先写 .part 校验后改名，完成并拿到 fileId 才计入「我下载的」）
   -------------------------------------------------------------------------- */
const activeWinTasks = new Map();
let winDownloadSubscribed = false;

function handleWinDownloadStatus(info) {
  if (!info || !info.taskId) return;
  const meta = info.meta || {};
  if (info.status === 'submitted' || info.status === 'running') {
    const entry = activeWinTasks.get(info.taskId);
    if (entry && info.total > 0) {
      entry.t.progress(Math.round((info.received / info.total) * 100), `下载中 ${Math.round((info.received / info.total) * 100)}%`);
    }
    return;
  }
  const entry = activeWinTasks.get(info.taskId);
  if (entry) activeWinTasks.delete(info.taskId);

  const tasks = (store.settings.downloadTasks || []).filter((t) => String(t.taskId) !== String(info.taskId));
  if (info.status === 'completed' && info.fileId) {
    const base = {
      key: meta.key || entry?.task.key, id: meta.id || entry?.task.id, source: meta.source || entry?.task.source,
      name: meta.name || entry?.task.name, artist: meta.artist || entry?.task.artist, album: meta.album || '',
      duration: meta.duration || 0, cover: meta.cover || '', file: info.file || info.taskId,
      fileId: info.fileId, savedAt: Date.now(),
    };
    const downloads = (store.settings.downloads || []).filter((d) => d.key !== base.key && d.fileId !== info.fileId);
    downloads.push(base);
    store.setSettings({ downloadTasks: tasks, downloads: downloads.slice(-500) });
    store.flush();
    entry?.t.done('下载完成');
    toastSuccess(`「${base.name}」下载完成，已加入「我下载的」`);
  } else if (info.status === 'cancelled') {
    store.setSettings({ downloadTasks: tasks });
    store.flush();
    entry?.t.fail('已取消');
    toastInfo('下载已取消');
  } else {
    store.setSettings({ downloadTasks: tasks });
    store.flush();
    entry?.t.fail('下载失败');
    toastError(`下载失败：${info.error || '未知原因'}`);
  }
  store.emit('downloads-changed', store.settings.downloads);
}

export async function startWindowsDownload(track, url, filename) {
  const d = desk();
  if (!d?.startDownload) throw new Error('桌面下载通道不可用');
  if (!winDownloadSubscribed && d.onDownloadStatus) {
    winDownloadSubscribed = true;
    d.onDownloadStatus(handleWinDownloadStatus);
  }
  const meta = {
    key: track.key, id: track.id, source: track.source, name: track.name,
    artist: track.artist, album: track.album || '', duration: track.duration || 0, cover: track.cover || '',
  };
  const r = await d.startDownload({ url, filename, meta });
  const taskId = r?.taskId || r?.id;
  if (!taskId) throw new Error('桌面下载任务创建失败');
  const t = taskbar.push(`正在下载：${track.name}`, { indeterminate: true, message: '写入临时文件…' });
  const rec = { taskId: String(taskId), ...meta, file: filename };
  const tasks = (store.settings.downloadTasks || []).filter((x) => x.key !== track.key && String(x.taskId) !== String(taskId));
  tasks.push(rec);
  store.setSettings({ downloadTasks: tasks });
  activeWinTasks.set(String(taskId), { task: rec, t });
  toast(`已开始下载「${track.name}」`);
  return { ok: true, taskId: String(taskId) };
}

/* --------------------------------------------------------------------------
   启动桌面集成
   -------------------------------------------------------------------------- */
export async function initWindowsUi() {
  const d = desk();
  if (!d) return;

  // 1. 原生「选择本地文件」替代 file input（通过捕获阶段拦截隐藏 input 点击）
  document.addEventListener('click', (e) => {
    if (e.target?.id === 'localFileInput') {
      e.preventDefault();
      e.stopPropagation();
      void pickLocalAudioDialog();
    }
  }, true);

  // 2. 单击选中、双击播放（在 document 捕获阶段拦截，避免 app.js 的行单击立即播放抢先触发）
  document.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    const row = target.closest('.track');
    if (!row || (!row.closest('#view') && !row.closest('#queueList'))) return;
    if (isInteractiveEl(target)) return;
    // 队列行的移除小按钮等不在 .track 内部时另行处理
    e.preventDefault();
    e.stopPropagation();
    document.querySelectorAll('.track.is-selected').forEach((el) => { if (el !== row) el.classList.remove('is-selected'); });
    const searchList = row.closest('#resultBody');
    if (searchList && row.dataset.gkey) searchList.dataset.selectedGroup = row.dataset.gkey;
    row.classList.add('is-selected');
  }, true);

  document.addEventListener('dblclick', (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    const row = target.closest('.track');
    if (!row || (!row.closest('#view') && !row.closest('#queueList'))) return;
    if (isInteractiveEl(target)) return;
    e.preventDefault();
    e.stopPropagation();
    const info = findTrackOnRow(row);
    if (info) playResolved(info);
  }, true);

  // 3. 右键菜单
  document.addEventListener('contextmenu', (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest('.menu, .dialog, input, textarea, [contenteditable="true"]')) return;
    e.preventDefault();
    const row = target.closest('.track');
    if (row) {
      const info = findTrackOnRow(row);
      if (info) { openTrackContextMenu(e.clientX, e.clientY, info); return; }
    }
    if (target.closest('button, a, .icon-btn')) {
      // 顶栏与侧栏按钮右键给全局导航菜单；曲目行内按钮已在上面处理
    }
    openBackgroundContextMenu(e.clientX, e.clientY);
  });

  // 4. 鼠标侧键（后退 button 3 / 前进 button 4）
  window.addEventListener('mousedown', (e) => {
    if (e.button === 3 || e.button === 4) e.preventDefault();
  });
  window.addEventListener('mouseup', (e) => {
    if (e.button === 3) {
      e.preventDefault();
      if (history.length > 1) history.back(); else location.hash = '#/discover';
    } else if (e.button === 4) {
      e.preventDefault();
      history.forward();
    }
  });

  // 5. 拖入音频文件（松手导入；过滤非音频）
  let dragDepth = 0;
  const ensureMask = () => {
    let mask = document.getElementById('winDropOverlay');
    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'winDropOverlay';
      mask.className = 'win-drop-overlay';
      mask.innerHTML = '<div class="win-drop-overlay__box"><strong>松开鼠标导入音频</strong><span>将添加到当前歌单，或立即加入队列播放</span></div>';
      document.body.appendChild(mask);
    }
    return mask;
  };
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    ensureMask().classList.add('is-visible');
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.getElementById('winDropOverlay')?.classList.remove('is-visible');
  });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth = 0;
    document.getElementById('winDropOverlay')?.classList.remove('is-visible');
    const items = d.pathsForFiles(e.dataTransfer.files);
    if (!items.length) { toastError('未能读取拖入文件的路径'); return; }
    try {
      const infos = await d.registerFiles(items);
      addTracksToTargetOrPlay(tracksFromFileInfos(infos));
    } catch (err) {
      toastError(`拖入导入失败：${err.message}`);
    }
  }, true);

  // 6. 托盘指令 → 主窗口唯一 player；不在主进程注册媒体键以免与 Media Session 重复切歌
  d.onCommand?.((cmd) => {
    void playbackSession.send(cmd === 'prev' ? 'previous' : cmd);
  });

  // 7. 当前播放同步给托盘与系统防休眠
  let pushTimer = null;
  const pushNowPlaying = () => {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      const cur = player.current;
      d.notifyNowPlaying({
        name: cur?.name || '',
        artist: cur?.artist || '',
        isPlaying: player.state === 'playing' && !player.audio.paused,
      }).catch(() => {});
    }, 120);
  };
  player.on('track', pushNowPlaying);
  player.on('state', pushNowPlaying);
  player.audio?.addEventListener('play', pushNowPlaying);
  player.audio?.addEventListener('pause', pushNowPlaying);
  player.audio?.addEventListener('playing', pushNowPlaying);

  // 8. 窗口隐藏到托盘：保留音频与 Media Session，停视觉进度/歌词/均衡器动画；恢复时同步进度并定位当前句
  const onHidden = () => {
    window.__BMFM_UI_HIDDEN__ = true;
    document.documentElement.classList.add('is-tray-hidden');
    ensureProgressLoop();
  };
  const onVisible = () => {
    window.__BMFM_UI_HIDDEN__ = false;
    document.documentElement.classList.remove('is-tray-hidden');
    ensureProgressLoop();
    pushProgressToViews();
    window.dispatchEvent(new Event('bmfm:window-restored'));
  };
  d.onWindowHidden?.(onHidden);
  d.onWindowVisibility?.((v) => { if (v === 'hidden') onHidden(); else onVisible(); });
  d.onWindowRestored?.(onVisible);

  // 9. 本地文件核对（标出移动/缺失文件）与下载记录核对；账号导入/完整恢复后重核
  const initialReconcile = await reconcileDesktopFiles();
  if (initialReconcile.missing > 0) {
    toastInfo(`有 ${initialReconcile.missing} 个本地音频已移动或删除，右键曲目可重新定位`, { duration: 4200 });
  }
  store.on('importapplied', () => { void reconcileDesktopFiles(); });

  // 10. 桌面状态落盘保险：页面隐藏/卸载前把未落盘的变更同步写入主进程队列
  window.addEventListener('beforeunload', () => {
    try { store.flush(); } catch { /* noop */ }
  });
  if (sessionStorage.getItem('bmfm:recovered')) {
    sessionStorage.removeItem('bmfm:recovered');
    toastInfo('主配置文件损坏，已从上一份良好备份（state.last-good.json）自动恢复', { duration: 5000 });
  }
}

// 暴露给 E2E 测试调用的桌面辅助函数
export const __windowsTestApi = {
  pickLocalAudioDialog,
  reconcileDesktopFiles,
  markTracksMissingState,
  relocateTrackFile,
  findTrackOnRow,
  confirmDialog,
};
