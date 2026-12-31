/**
 * views/playlist.js — 歌单详情（在线歌单 / 本地歌单 / 我喜欢的）
 */

import { store, SOURCES } from '../core/store.js';
import { getPlaylist } from '../api/sources.js';
import { imgUrl } from '../api/gateway.js';
import { failInfo, isHideable } from '../core/playfail.js';
import { precheckBatch } from '../core/precheck.js';
import { currentPrecheckPolicy } from '../core/precheck-policy.js';
import {
  tracklistHTML, skeletonTracks, emptyState, coverOf, placeholderCover,
  openMenu, confirmDialog, promptDialog,
} from '../ui/components.js';
import { esc, download, uid, pMap } from '../core/util.js';
import { icon } from '../ui/icons.js';
import { player } from '../core/player.js';
import { toast, toastSuccess, toastError } from '../ui/toast.js';

export async function render(root, params = {}) {
  if (params.local) return renderLocal(root, params.local);
  if (params.source && params.id) return renderOnline(root, params.source, params.id);
  if (params.liked) return renderLiked(root);
}

/* ==========================================================================
   在线歌单
   ========================================================================== */
async function renderOnline(root, source, id) {
  const srcInfo = SOURCES[source] || { name: source, short: source };

  root.innerHTML = `
    <div class="view">
      <div class="pl-head">
        <div class="pl-head__art skeleton" style="border-radius:20px"></div>
        <div class="pl-head__info">
          <div class="skeleton" style="height:12px;width:80px;border-radius:6px"></div>
          <div class="skeleton" style="height:34px;width:60%;border-radius:8px;margin-top:8px"></div>
          <div class="skeleton" style="height:14px;width:40%;border-radius:6px;margin-top:8px"></div>
        </div>
      </div>
      <div class="tracklist">${skeletonTracks(8)}</div>
    </div>`;

  let pl;
  try {
    pl = await getPlaylist(source, id);
  } catch (e) {
    root.innerHTML = `
      <div class="view">
        <div class="view-head">
          <div class="view-head__text">
            <h1>歌单加载失败</h1>
            <p>${esc(e.message)}</p>
          </div>
        </div>
        ${emptyState({
          iconName: 'wifi_off',
          title: '拿不到这个歌单',
          desc: '可能是歌单已删除、需要登录，或当前音源暂时不可用。可以试着在「平台账号」里绑定该平台后重试。',
        })}
        <div style="display:flex;gap:8px;justify-content:center">
          <button class="btn btn--outline" onclick="location.hash='#/accounts'">去绑定账号</button>
          <button class="btn btn--text" onclick="history.back()">返回</button>
        </div>
      </div>`;
    return;
  }

  const cover = pl.cover ? imgUrl(pl.cover, '', 320) : placeholderCover();

  root.innerHTML = `
    <div class="view">
      <div class="pl-head">
        <div class="pl-head__art"><img src="${esc(cover)}" alt=""></div>
        <div class="pl-head__info">
          <div class="pl-head__kind">${esc(srcInfo.name)} · 歌单</div>
          <h1 class="pl-head__title">${esc(pl.name)}</h1>
          <div class="pl-head__meta">
            ${pl.creator ? `<span>${icon('person', 'icon-xs')} ${esc(pl.creator)}</span>` : ''}
            <span>${pl.trackCount || pl.tracks.length} 首</span>
          </div>
          <div class="pl-head__actions">
            <button class="btn btn--filled" id="playAll">${icon('play')} 播放全部</button>
            <button class="btn btn--outline" id="importToMine">${icon('download')} 收藏到我的歌单</button>
            <button class="btn ${store.settings.hideUnplayable ? 'btn--tonal' : 'btn--outline'}" id="plToggleHide" title="开启后列表直接隐藏标记为无法播放的歌曲">${icon('filter', 'icon-sm')}隐藏无法播放</button>
            <span class="precheck-auto" id="plPrecheckAuto"><span class="precheck-auto__dot"></span><span id="plPrecheckText">${store.settings.precheckEnabled === false ? '自动预检已关闭' : '自动预检：准备中…'}</span></span>
            <button class="btn btn--text btn--sm" id="plPrecheck" title="立即重新自动检测前 100 首是否可播">重检</button>
            <button class="btn btn--text" id="exportJson">${icon('upload')} 导出</button>
          </div>
        </div>
      </div>
      <div class="tracklist" id="tracks">${tracklistHTML(pl.tracks, { showAlbum: true })}</div>
    </div>`;

  root.querySelector('#playAll')?.addEventListener('click', () => {
    if (!pl.tracks.length) return toast('这个歌单是空的');
    const list = store.settings.hideUnplayable ? pl.tracks.filter((t) => !isHideable(t)) : pl.tracks;
    player.playList(list.length ? list : pl.tracks, 0);
  });

  root.querySelector('#plToggleHide')?.addEventListener('click', (e) => {
    const next = !store.settings.hideUnplayable;
    store.setSettings({ hideUnplayable: next });
    const btn = e.currentTarget;
    btn.className = `btn ${next ? 'btn--tonal' : 'btn--outline'}`;
    document.querySelectorAll('.track[data-key]').forEach((row) => {
      row.classList.toggle('is-filtered-out', next && isHideable({ key: row.dataset.key }));
    });
    toast(next ? '已开启：隐藏无法播放的歌曲' : '已关闭：显示全部歌曲');
  });

  let autoDisposed = false;
  let precheckController;
  const runAutoCheck = async (force = false) => {
    if (!pl.tracks.length) return;
    const policy = currentPrecheckPolicy(store.settings, force);
    if (!policy.enabled || (!force && !policy.all)) return;
    const textEl = root.querySelector('#plPrecheckText');
    const boxEl = root.querySelector('#plPrecheckAuto');
    const status = (msg, running) => {
      if (autoDisposed) return;
      if (textEl) textEl.textContent = msg;
      boxEl?.classList.toggle('is-running', !!running);
    };
    precheckController?.abort();
    precheckController = new AbortController();
    const { signal } = precheckController;
    status('自动预检中 0/…', true);
    const { done, total, good, bad, swapped } = await precheckBatch(pl.tracks.slice(0, 100), {
      concurrency: policy.concurrency,
      force,
      signal,
      shouldContinue: () => !autoDisposed && currentPrecheckPolicy(store.settings, force).enabled,
      onProgress: (d, t, tr, r, stat) => {
        if (autoDisposed) return;
        syncPlaylistBadges(root, [tr]);
        status(`自动预检中 ${d}/${t}（可播 ${stat.good}${stat.swapped ? `，换源 ${stat.swapped}` : ''}）`, true);
      },
    });
    if (autoDisposed || signal.aborted) return;
    syncPlaylistBadges(root, pl.tracks);
    status(`自动预检完成：${good} 可播${swapped ? `（自动换源 ${swapped}）` : ''}${bad ? ` / ${bad} 暂无可用源` : ''}`, false);
  };

  root.querySelector('#plPrecheck')?.addEventListener('click', () => {
    if (!pl.tracks.length) return toast('这个歌单是空的');
    runAutoCheck(true).catch(() => {});
  });

  // 打开歌单即自动预检（尊重设置里的自动预检开关）
  setTimeout(() => {
    if (!autoDisposed && store.settings.precheckEnabled !== false) runAutoCheck(false).catch(() => {});
  }, 500);

  root.querySelector('#importToMine')?.addEventListener('click', async () => {
    const choice = await openMenuChoice(root.querySelector('#importToMine'), pl);
    if (!choice) return;
    if (choice.create) {
      const created = store.createPlaylist(pl.name);
      store.addTracksToPlaylist(created.id, pl.tracks);
      toastSuccess(`已保存为「${created.name}」（${pl.tracks.length} 首）`);
    } else {
      const added = store.addTracksToPlaylist(choice.id, pl.tracks);
      toastSuccess(`已加入歌单，新增 ${added} 首`);
    }
  });

  root.querySelector('#exportJson')?.addEventListener('click', () => {
    try {
      const r = download(`${pl.name.replace(/[\\/:*?"<>|]/g, '_')}.json`, JSON.stringify({
        name: pl.name, desc: pl.desc, source, id, tracks: pl.tracks,
      }, null, 2));
      toastSuccess(r?.path ? `已导出到 ${r.path}` : '已导出歌单 JSON');
    } catch (e) {
      toastError(`导出失败：${e.message}`, { duration: 4500 });
    }
  });

  return () => { autoDisposed = true; precheckController?.abort(); };
}

function openMenuChoice(anchor, pl) {
  return new Promise((resolve) => {
    const items = [
      { label: `新建歌单「${pl.name.slice(0, 12)}…」`, icon: 'add', onClick: () => resolve({ create: true }) },
      { separator: true },
      ...store.state.playlists.map((p) => ({
        label: p.name,
        icon: 'library',
        onClick: () => resolve({ id: p.id }),
      })),
    ];
    if (!store.state.playlists.length) {
      items.push({ label: '暂无已有歌单', icon: 'info', onClick: () => resolve(null) });
    }
    openMenu(anchor, items, { onClose: () => resolve(null) });
  });
}

/* ==========================================================================
   本地歌单
   ========================================================================== */
function renderLocal(root, id) {
  const pl = store.getPlaylist(id);
  if (!pl) {
    root.innerHTML = `<div class="view">${emptyState({ iconName: 'library', title: '歌单不存在', desc: '它可能已被删除' })}</div>`;
    return;
  }

  const cover = pl.cover ? coverOf({ cover: pl.cover }) : placeholderCover();
  const totalMs = pl.tracks.reduce((a, t) => a + (t.duration || 0), 0);
  const mins = Math.round(totalMs / 60000);
  // 只统计「确认播不了」的；不确定的（洛雪链路没跑完/超时）不算，避免误报误删
  const unplayable = pl.tracks.filter((t) => isHideable(t)).length;

  root.innerHTML = `
    <div class="view">
      <div class="pl-head">
        <div class="pl-head__art"><img src="${esc(cover)}" alt=""></div>
        <div class="pl-head__info">
          <div class="pl-head__kind">我的歌单</div>
          <h1 class="pl-head__title">${esc(pl.name)}</h1>
          <div class="pl-head__meta">
            <span>${pl.tracks.length} 首</span>
            ${mins ? `<span>约 ${mins} 分钟</span>` : ''}
            <span>创建于 ${new Date(pl.createdAt).toLocaleDateString('zh-CN')}</span>
          </div>
          ${pl.desc ? `<p class="pl-desc" style="color:var(--on-surface-muted);font-size:14px">${esc(pl.desc)}</p>` : ''}
          <div class="pl-head__actions">
            <button class="btn btn--filled" id="playAll">${icon('play')} 播放全部</button>
            <span class="precheck-auto" id="plPrecheckAuto"><span class="precheck-auto__dot"></span><span id="plPrecheckText">${store.settings.precheckEnabled === false ? '自动预检已关闭' : '自动预检：准备中…'}</span></span>
            <button class="btn btn--text btn--sm" id="checkHealth" title="立即重新自动检测前 50 首">重检</button>
            <button class="btn btn--text" id="addFiles">${icon('upload')} 添加本地文件</button>
            <button class="btn btn--text" id="renamePl">${icon('settings')} 重命名</button>
            <button class="btn btn--text" id="deletePl" style="color:var(--error)">${icon('trash')} 删除</button>
          </div>
        </div>
      </div>

      ${unplayable ? `
        <div class="health-banner">
          <span>${icon('error', 'icon-sm')} 有 ${unplayable} 首确认不可播放</span>
          <button class="btn btn--text btn--sm" id="purgeBad">一键移除</button>
        </div>` : ''}

      ${pl.tracks.length
        ? `<div class="tracklist" id="tracks">${tracklistHTML(pl.tracks, { showAlbum: true })}</div>`
        : emptyState({
          iconName: 'music',
          title: '歌单还是空的',
          desc: '去搜索页面找几首歌，或者从其它平台一键迁移过来',
        })}
    </div>`;

  root.querySelector('#playAll')?.addEventListener('click', () => {
    if (!pl.tracks.length) return toast('歌单是空的');
    player.playList(pl.tracks, 0);
  });

  let autoDisposed = false;
  const runLocalAuto = (force = false) => runAutoPrecheck(pl, force, {
    limit: 50,
    isAlive: () => !autoDisposed,
    onUpdate: (msg, running, tracks) => {
      if (autoDisposed) return;
      const textEl = root.querySelector('#plPrecheckText');
      const boxEl = root.querySelector('#plPrecheckAuto');
      if (textEl) textEl.textContent = msg;
      boxEl?.classList.toggle('is-running', !!running);
      if (tracks) syncPlaylistBadges(root, tracks);
    },
  });

  root.querySelector('#checkHealth')?.addEventListener('click', () => runLocalAuto(true).catch(() => {}));
  setTimeout(() => {
    if (!autoDisposed && store.settings.precheckEnabled !== false) runLocalAuto(false).catch(() => {});
  }, 500);

  const onHideSetting = () => {
    syncPlaylistBadges(root, pl.tracks);
  };
  document.addEventListener('bmfm-settings', onHideSetting);

  root.querySelector('#purgeBad')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `移除 ${unplayable} 首确认不可播放的曲目？`,
      desc: '只是从这个歌单里去掉，不影响你的喜欢列表和其它歌单。',
      okLabel: '移除',
      danger: true,
    });
    if (!ok) return;
    const before = pl.tracks.length;
    pl.tracks = pl.tracks.filter((t) => !isHideable(t));
    store.save();
    toastSuccess(`已移除 ${before - pl.tracks.length} 首`);
    renderLocal(root, id);
  });

  root.querySelector('#renamePl')?.addEventListener('click', async () => {
    const name = await promptDialog({ title: '重命名歌单', value: pl.name, okLabel: '保存' });
    if (!name) return;
    store.updatePlaylist(id, { name });
    renderLocal(root, id);
  });

  root.querySelector('#deletePl')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: `删除「${pl.name}」？`,
      desc: '这个操作不可撤销，歌单内的曲目不会从你的喜欢列表中移除。',
      okLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    store.deletePlaylist(id);
    toastSuccess('歌单已删除');
    location.hash = '#/library?tab=playlists';
  });

  root.querySelector('#addFiles')?.addEventListener('click', () => {
    window.__bmfmAddFilesTo = id;
    document.getElementById('localFileInput')?.click();
  });

  return () => {
    autoDisposed = true;
    document.removeEventListener('bmfm-settings', onHideSetting);
  };
}

/* ==========================================================================
   我喜欢的音乐
   ========================================================================== */
function renderLiked(root) {
  const liked = store.state.liked;
  root.innerHTML = `
    <div class="view">
      <div class="pl-head">
        <div class="pl-head__art" style="display:grid;place-items:center;background:linear-gradient(135deg,var(--primary-container),var(--secondary-container))">
          ${icon('heart_filled', 'icon-lg')}
        </div>
        <div class="pl-head__info">
          <div class="pl-head__kind">自动歌单</div>
          <h1 class="pl-head__title">我喜欢的音乐</h1>
          <div class="pl-head__meta"><span>${liked.length} 首</span></div>
          <div class="pl-head__actions">
            <button class="btn btn--filled" id="playAll">${icon('play')} 播放全部</button>
            <button class="btn btn--outline" id="exportLiked">${icon('download')} 导出</button>
          </div>
        </div>
      </div>
      ${liked.length
        ? `<div class="tracklist">${tracklistHTML(liked, { showAlbum: true })}</div>`
        : emptyState({ iconName: 'heart', title: '还没有喜欢的歌', desc: '点曲目右侧的爱心即可收藏' })}
    </div>`;

  root.querySelector('#playAll')?.addEventListener('click', () => {
    if (!liked.length) return toast('还没有喜欢的歌');
    player.playList(liked, 0);
  });

  root.querySelector('#exportLiked')?.addEventListener('click', () => {
    try {
      const r = download('我喜欢的音乐.json', JSON.stringify({ name: '我喜欢的音乐', tracks: liked }, null, 2));
      toastSuccess(r?.path ? `已导出到 ${r.path}` : '已导出');
    } catch (e) {
      toastError(`导出失败：${e.message}`, { duration: 4500 });
    }
  });
}

/* ==========================================================================
   歌单自动预检：无需手动点按钮，打开歌单后台自动检测（含洛雪链路），结果直接写预解析地址
   ========================================================================== */
function syncPlaylistBadges(root, tracks) {
  for (const t of tracks || []) {
    if (!t?.key) continue;
    const selector = `.track[data-key="${(window.CSS && CSS.escape) ? CSS.escape(t.key) : t.key.replace(/"/g, '\\"')}"]`;
    root.querySelectorAll(selector).forEach((row) => {
      const f = failInfo(t);
      const failed = !!f;
      row.classList.toggle('is-unplayable', failed);
      row.classList.toggle('is-filtered-out', isHideable(t) && !!store.settings.hideUnplayable);
      const title = row.querySelector('.track__title');
      if (!title) return;
      let warn = title.querySelector('.track__warn');
      if (failed) {
        const reason = f.reason || '';
        const label = f.soft
          ? '可能播不了'
          : (reason.startsWith('预检') ? '预检未通过' : '无法播放');
        if (!warn) {
          warn = document.createElement('span');
          warn.className = 'track__warn';
          title.appendChild(warn);
        }
        warn.textContent = label;
        warn.title = reason || '该音源无法播放';
      } else if (warn) {
        warn.remove();
      }
    });
  }
}

async function runAutoPrecheck(pl, force, { limit = 50, isAlive = () => true, onUpdate = () => {} } = {}) {
  if (!pl?.tracks?.length) return;
  const policy = currentPrecheckPolicy(store.settings, force);
  if (!policy.enabled || (!force && !policy.all)) return;
  const list = pl.tracks.slice(0, limit);
  const { good, done, swapped } = await precheckBatch(list, {
    concurrency: policy.concurrency,
    force,
    swap: force,
    metadataOnly: !force,
    shouldContinue: () => isAlive() && currentPrecheckPolicy(store.settings, force).enabled,
    onProgress: (d, t, tr, r, stat) => {
      if (!isAlive()) return;
      onUpdate(`自动预检中 ${d}/${t}（可播 ${stat.good}${stat.swapped ? `，换源 ${stat.swapped}` : ''}）`, true, [tr]);
    },
  });
  if (!isAlive()) return;
  onUpdate(`自动预检完成：${good} 可播${swapped ? `（自动换源 ${swapped}）` : ''}${done - good ? ` / ${done - good} 暂无可用源` : ''}`, false, pl.tracks);
}
