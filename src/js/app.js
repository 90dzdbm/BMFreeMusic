/**
 * app.js — 应用入口：路由、播放条、全局交互
 */

import { store, SOURCES } from './core/store.js';
import { createHandoffMailbox, createHandoffSource } from './core/sync/handoff.js';
import { identifyHandoffQueue } from './core/sync/local-identity.js';
import { initTheme, toggleTheme, applyTheme } from './core/theme.js';
import { player, playbackSession } from './core/player.js';
import { connectAndroidAudio, takeEngineHandoff } from './platform/android-audio.js';
import { hydrateIcons, icon, setIcon } from './ui/icons.js';
import { toast, toastSuccess, toastError, toastInfo } from './ui/toast.js';
import {
  lists, getList, openMenu, openDialog, closeDialog,
  coverOf, placeholderCover, trackRowHTML,
} from './ui/components.js';
import { esc, fmtTime, uid } from './core/util.js';
import { jobs } from './core/jobs.js';
import { openNowPlaying, closeNowPlaying, isOpen as npIsOpen } from './views/nowplaying.js';
import { showArtistBio } from './ui/artistbio.js';
import { resolveTrack } from './api/sources.js';
import { taskbar } from './ui/taskbar.js';
import { deskLyrics } from './ui/desklyrics.js';
import { isHideable, onPlayfailChange } from './core/playfail.js';
import {
  bindSeekSlider, onProgressFrame, isSeekDragging, readAudioProgress, setProgressFill, isReducedMotion,
} from './core/progressloop.js';

/* ==========================================================================
   导航定义
   ========================================================================== */
const NAV = [
  { key: 'discover', label: '发现', icon: 'explore', hash: '#/discover' },
  { key: 'search', label: '搜索', icon: 'search', hash: '#/search' },
  { key: 'library', label: '音乐库', icon: 'library', hash: '#/library' },
  { key: 'transfer', label: '迁移', icon: 'transfer', hash: '#/transfer' },
  { key: 'accounts', label: '账号', icon: 'account', hash: '#/accounts' },
  { key: 'settings', label: '设置', icon: 'settings', hash: '#/settings' },
];

const viewRoot = () => document.getElementById('view');
const mainEl = () => document.getElementById('main');

let currentRoute = null;

/* ==========================================================================
   路由
   ========================================================================== */
function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/discover';
  const [pathPart, queryPart] = raw.split('?');
  const query = Object.fromEntries(new URLSearchParams(queryPart || ''));
  const seg = pathPart.split('/').filter(Boolean);

  if (!seg.length) return { name: 'discover', params: {} };
  const [first, second, third] = seg;

  if (first === 'discover') return { name: 'discover', params: query };
  if (first === 'search') return { name: 'search', params: { ...query, q: query.q || '' } };
  if (first === 'library') return { name: 'library', params: query };
  if (first === 'private-library') return { name: 'private-library', params: query };
  if (first === 'playlist' && second && third) return { name: 'playlist', params: { source: second, id: third } };
  if (first === 'local' && second) return { name: 'playlist', params: { local: second } };
  if (first === 'liked') return { name: 'playlist', params: { liked: true } };
  if (first === 'recent') return { name: 'library', params: { tab: 'recent' } };
  if (first === 'accounts') return { name: 'accounts', params: query };
  if (first === 'transfer') return { name: 'transfer', params: query };
  if (first === 'settings') return { name: 'settings', params: { ...query, page: second || '' } };
  if (first === 'sponsor') return { name: 'sponsor', params: query };

  return { name: 'discover', params: {} };
}

const VIEWS = {
  discover: () => import('./views/discover.js'),
  search: () => import('./views/search.js'),
  library: () => import('./views/library.js'),
  'private-library': () => import('./views/private-library.js'),
  playlist: () => import('./views/playlist.js'),
  accounts: () => import('./views/accounts.js'),
  transfer: () => import('./views/transfer.js'),
  settings: () => import('./views/settings.js'),
  sponsor: () => import('./views/sponsor.js'),
};

let cleanup = null;
let routeSeq = 0;
const NAV_ORDER = ['discover', 'search', 'library', 'transfer', 'accounts', 'settings'];
const navStack = [location.hash || '#/discover'];
let navPos = 0;
let prevHashKey = location.hash || '#/discover';
let prevRouteName = '';
const scrollPosMap = new Map();
export const routeStateForTest = { get seq() { return routeSeq; } };

async function route() {
  const { name, params } = parseHash();
  const h = location.hash || '#/discover';
  const rt = ++routeSeq;

  // 1) 同步确定历史前进/返回与转场方向，首次挂载前就定好方向，绝不二次入场
  let isBack = false;
  if (navPos > 0 && navStack[navPos - 1] === h) {
    isBack = true;
    navPos--;
  } else if (navPos + 1 < navStack.length && navStack[navPos + 1] === h) {
    navPos++;
  } else if (navStack[navPos] !== h) {
    navStack.splice(navPos + 1);
    navStack.push(h);
    navPos++;
    if (navStack.length > 80) { navStack.shift(); navPos--; }
  }

  const prevNavIdx = NAV_ORDER.indexOf(prevRouteName);
  const navIdx = NAV_ORDER.indexOf(name);
  const isSubPage = name === 'playlist' || (name === 'settings' && !!params.page) || name === 'sponsor' || (name === 'accounts' && prevRouteName && prevNavIdx >= 0);
  let direction = 'is-tab';
  if (name === prevRouteName && h !== prevHashKey && name === 'search') {
    direction = 'is-tab';
  } else if (isBack && (isSubPage || navIdx < 0)) {
    direction = 'is-back';
  } else if (isSubPage) {
    // 设置内同级分类标签互切是同级标签切换，不是深入子页
    direction = (name === 'settings' && prevRouteName === 'settings') ? 'is-tab' : 'is-forward';
  } else if (navIdx >= 0 && prevNavIdx >= 0 && navIdx === prevNavIdx && name !== prevRouteName) {
    direction = 'is-tab';
  }

  const savedScroll = isBack ? (scrollPosMap.get(h) ?? 0) : 0;
  if (prevHashKey) scrollPosMap.set(prevHashKey, mainEl()?.scrollTop || 0);
  if (scrollPosMap.size > 120) scrollPosMap.delete(scrollPosMap.keys().next().value);
  prevHashKey = h;
  prevRouteName = name;
  currentRoute = name;

  // 2) 立即执行旧页面清理并同步清空旧 DOM，不等新页面渲染完
  if (cleanup) { try { cleanup(); } catch { /* noop */ } cleanup = null; }
  const root = viewRoot();
  root.innerHTML = '';
  root.classList.remove('is-forward', 'is-back', 'is-tab');
  if (direction) { void root.offsetWidth; root.classList.add(direction); } // 强制重算以重启动画

  // 高亮侧栏与底部标签栏
  const navHighlight = ({ playlist: 'library', local: 'library', liked: 'library', recent: 'library', 'private-library': 'library' })[name] || name;
  document.querySelectorAll('.rail__item, .tabbar__item').forEach((el) => {
    el.classList.toggle('is-active', el.dataset.nav === navHighlight);
  });
  const tbTitle = document.getElementById('topbarTitle');
  if (tbTitle) tbTitle.textContent = ({
    discover: '发现', search: '搜索', library: '音乐库', playlist: '歌单', accounts: '平台账号',
    transfer: '歌单迁移', settings: '设置', sponsor: '赞助支持', 'private-library': '私人音乐库',
  })[name] || 'BM Free Music';
  if (!player.current || !player.audio?.src) document.title = name === 'discover' ? 'BM Free Music' : titleOf(name);

  const loadView = VIEWS[name] || VIEWS.discover;
  let renderErr = null;
  let retCleanup = null;
  try {
    const view = await loadView();
    if (rt !== routeSeq) return;
    retCleanup = await view.render(root, params, { back: isBack });
  } catch (e) {
    renderErr = e;
  }

  // 3) await 返回后核对路由序号：过期则立刻清掉刚注册的清理函数，绝不写 DOM/title/滚动
  if (rt !== routeSeq) {
    if (typeof retCleanup === 'function') { try { retCleanup(); } catch { /* noop */ } }
    return;
  }

  if (renderErr) {
    console.error(renderErr);
    root.innerHTML = `<div class="view"><div class="empty">${icon('error', 'icon-lg')}
      <h3>页面加载出错</h3><p>${esc(renderErr.message)}</p></div></div>`;
  }
  cleanup = typeof retCleanup === 'function' ? retCleanup : null;

  hydrateIcons(root);
  applyHideFilter();

  const main = mainEl();
  if (main) {
    if (isBack && savedScroll > 0 && !cleanup?.restoresScroll) {
      // 返回恢复原来的滚动位置（不再先滚到顶再滚回）；等异步封面/列表撑开后再对齐一次
      main.scrollTop = savedScroll;
      const reapply = () => { if (rt === routeSeq && Math.abs(main.scrollTop - savedScroll) > 2) main.scrollTop = savedScroll; };
      setTimeout(reapply, 60);
      setTimeout(reapply, 220);
    } else {
      main.scrollTop = 0;
    }
  }
  if (!player.current || !player.audio?.src) document.title = name === 'discover' ? 'BM Free Music' : titleOf(name);
}

function titleOf(name) {
  const map = {
    discover: '发现', search: '搜索', library: '我的音乐',
    playlist: '歌单', accounts: '平台账号', transfer: '歌单迁移',
    settings: '设置', sponsor: '赞助支持', 'private-library': '私人音乐库',
  };
  return `${map[name] || ''} · BM Free Music`;
}

/* ==========================================================================
   导航栏渲染
   ========================================================================== */
function renderRail() {
  const rail = document.getElementById('rail');
  rail.innerHTML = NAV.map((n) => `
    <a class="rail__item" href="${n.hash}" data-nav="${n.key}" data-link title="${n.label}">
      ${icon(n.icon)}
      <span>${n.label}</span>
    </a>`).join('');

  // 窄屏底部标签栏：HIG tab-bars.md 建议 3–5 个标签，避免“更多”隐藏常用目的地；
  // 平台账号仍可通过顶栏账号按钮与侧栏进入，标签内不做重复入口。
  const tabbar = document.getElementById('tabbar');
  if (tabbar) {
    const tabKeys = ['discover', 'search', 'library', 'transfer', 'settings'];
    const shortLabel = { library: '音乐库', transfer: '迁移' };
    tabbar.innerHTML = tabKeys.map((key) => {
      const n = NAV.find((item) => item.key === key);
      if (!n) return '';
      return `<a class="tabbar__item" href="${n.hash}" data-nav="${n.key}" data-link>
        ${icon(n.icon)}
        <span>${shortLabel[n.key] || n.label}</span>
      </a>`;
    }).join('');
  }
}

/* ==========================================================================
   顶栏
   ========================================================================== */
function initTopbar() {
  const form = document.getElementById('globalSearch');
  const input = document.getElementById('searchInput');
  const clearBtn = document.getElementById('searchClear');

  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const kbd = document.getElementById('searchKbd');
  if (kbd) kbd.textContent = isMac ? '⌘ K' : 'Ctrl K';

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    location.hash = `#/search?q=${encodeURIComponent(q)}`;
    input.blur();
  });

  input.addEventListener('input', () => {
    clearBtn.hidden = !input.value;
  });

  clearBtn.addEventListener('click', () => {
    input.value = '';
    clearBtn.hidden = true;
    input.focus();
  });

  // 搜索页时同步输入框
  document.addEventListener('route-change', () => {
    const { name, params } = parseHash();
    if (name === 'search' && params.q) {
      input.value = params.q;
      clearBtn.hidden = false;
    }
  });

  document.getElementById('btnTheme').addEventListener('click', (e) => {
    const next = toggleTheme(e);
    toastInfo(next === 'dark' ? '已切换到暗色主题' : '已切换到亮色主题');
  });

  document.getElementById('btnTransfer').addEventListener('click', () => {
    location.hash = '#/transfer';
  });
  document.getElementById('btnAccounts').addEventListener('click', () => {
    location.hash = '#/accounts';
  });
  document.getElementById('btnSettings').addEventListener('click', () => {
    location.hash = '#/settings';
  });

  // 滚动时给顶栏加分隔线
  mainEl().addEventListener('scroll', () => {
    document.getElementById('topbar').classList.toggle('is-scrolled', mainEl().scrollTop > 4);
  }, { passive: true });
}

/* ==========================================================================
   播放条
   ========================================================================== */
function initPlaybar() {
  const cover = document.getElementById('pbCover');
  const coverImg = document.getElementById('pbCoverImg');
  const titleEl = document.getElementById('pbTitle');
  const artistEl = document.getElementById('pbArtist');
  const likeBtn = document.getElementById('pbLike');
  const btnPlay = document.getElementById('btnPlay');
  const btnPlayIcon = document.getElementById('btnPlayIcon');
  const seek = document.getElementById('seek');
  const timeCur = document.getElementById('timeCur');
  const timeDur = document.getElementById('timeDur');
  const volume = document.getElementById('volume');
  const btnMute = document.getElementById('btnMute');
  const btnShuffle = document.getElementById('btnShuffle');
  const btnRepeat = document.getElementById('btnRepeat');
  const btnQueue = document.getElementById('btnQueue');
  const btnNext = document.getElementById('btnNext');
  const btnPrev = document.getElementById('btnPrev');
  const btnExpand = document.getElementById('btnExpand');

  /* --- 曲目变化 --- */
  player.on('track', (track) => {
    if (!track) {
      titleEl.textContent = '未在播放';
      artistEl.textContent = '点歌曲开始播放';
      document.title = 'BM Free Music';
      updateLike();
      renderQueue();
      return;
    }
    coverImg.src = coverOf(track);
    titleEl.textContent = track.name;
    artistEl.textContent = `${track.artist}`;
    cover.classList.add('is-playing');
    document.title = `${track.name} - ${track.artist} · BM Free Music`;
    updateLike();
    renderQueue();
  });

  player.on('state', (state) => {
    setIcon(btnPlayIcon, state === 'playing' ? 'pause' : 'play');
    cover.classList.toggle('is-playing', state === 'playing');
    if (state === 'error' || state === 'idle') {
      cover.classList.remove('is-playing');
    }
  });

  let lastCurSec = -1;
  let lastDurSec = -1;
  let lastSeekVal = -1;
  const renderPbProgress = ({ current, duration }, force = false) => {
    if (isSeekDragging() && !force) return;
    const d = duration || 0;
    if (d > 0) {
      const curSec = Math.floor(current / 1000);
      const durSec = Math.floor(d / 1000);
      if (force || curSec !== lastCurSec) { timeCur.textContent = fmtTime(current); lastCurSec = curSec; }
      if (force || durSec !== lastDurSec) { timeDur.textContent = fmtTime(d); lastDurSec = durSec; }
      setProgressFill(seek, current / d);
      const sv = Math.round(Math.min(1, Math.max(0, current / d)) * 1000);
      if (force || sv !== lastSeekVal) { seek.value = String(sv); lastSeekVal = sv; }
    } else if (force || lastCurSec !== 0) {
      timeCur.textContent = '0:00';
      lastCurSec = 0;
    }
  };

  player.on('time', (p) => renderPbProgress(p));
  onProgressFrame((p) => renderPbProgress(p));

  player.on('error', ({ message, track }) => {
    toastError(`${track?.name || '曲目'} 播放失败：${message}`);
    updateTrackBadge(track, true, message);
  });

  player.on('playable', (track) => {
    updateTrackBadge(track, false);
  });

  player.on('fallback', ({ matched, lxName, via }) => {
    if (lxName) toastInfo(`已由洛雪「${lxName}」解析播放`);
    else if (matched) toastInfo(`已自动换源：${SOURCES[matched.source]?.short || matched.source}`);
    else if (via?.source) toastInfo(`已自动换源：${SOURCES[via.source]?.short || via.source}`);
  });

  player.on('skipfailed', ({ from }) => {
    toastInfo(`「${from?.name || '当前曲目'}」暂无可用音源，已自动切换下一首`, 3200);
  });

  player.on('trial', () => {
    toastInfo('仅有试听片段', 3600);
  });

  player.on('blocked', () => {
    toastInfo('已暂停，点击页面任意处继续');
  });

  /* --- 控件 --- */
  btnPlay.addEventListener('click', () => player.toggle());
  btnNext.addEventListener('click', () => player.next(true));
  btnPrev.addEventListener('click', () => player.prev());

  btnShuffle.addEventListener('click', () => {
    const on = player.toggleShuffle();
    btnShuffle.classList.toggle('is-on', on);
    toastInfo(on ? '随机播放已开启' : '随机播放已关闭');
  });

  btnRepeat.addEventListener('click', () => {
    const mode = player.cycleRepeat();
    btnRepeat.classList.toggle('is-on', mode !== 'off');
    setIcon(btnRepeat.querySelector('svg'), mode === 'one' ? 'repeat_one' : 'repeat');
    toastInfo(mode === 'one' ? '单曲循环' : mode === 'all' ? '列表循环' : '不循环');
  });

  bindSeekSlider(seek, {
    onPreview: (ratio) => {
      // 冻结期间当前时间文字与滑块填充一起按预览比例更新（--val 与 value 已由 bindSeekSlider 写好）
      const d = player.audio.duration || ((player.current?.duration || 0) / 1000);
      if (d) {
        timeCur.textContent = fmtTime(ratio * d * 1000);
        timeDur.textContent = fmtTime(d);
      }
    },
    onCommit: (ratio) => {
      const d = player.audio.duration || 0;
      if (d) player.seek(ratio * d * 1000);
      renderPbProgress(readAudioProgress(), true);
    },
    onCancel: () => renderPbProgress(readAudioProgress(), true),
  });

  volume.addEventListener('input', () => {
    const v = Number(volume.value) / 100;
    player.setVolume(v);
    volume.style.setProperty('--val', `${volume.value}%`);
    setIcon(btnMute.querySelector('svg'), v === 0 ? 'mute' : 'volume');
  });

  btnMute.addEventListener('click', () => {
    const muted = player.toggleMute();
    setIcon(btnMute.querySelector('svg'), muted ? 'mute' : 'volume');
    volume.value = muted ? 0 : Math.round((store.settings.volume ?? 0.8) * 100);
    volume.style.setProperty('--val', `${volume.value}%`);
  });

  btnQueue.addEventListener('click', () => toggleQueue());
  document.getElementById('queueClose').addEventListener('click', () => toggleQueue(false));
  document.getElementById('queueClear').addEventListener('click', () => {
    // 先 reset 播放器（递增请求序号让正在解析的曲目失效、停掉并清掉 audio），再清空队列数据
    player.reset();
    store.clearQueue();
    renderQueue();
    toast('队列已清空');
  });

  btnExpand.addEventListener('click', () => openNowPlaying());
  cover.addEventListener('click', () => openNowPlaying());
  titleEl.addEventListener('click', () => openNowPlaying());

  /* --- 喜欢 --- */
  const updateLike = () => {
    const t = player.current;
    const liked = t ? store.isLiked(t) : false;
    likeBtn.classList.toggle('is-liked', liked);
    setIcon(likeBtn.querySelector('svg'), liked ? 'heart_filled' : 'heart');
  };

  likeBtn.addEventListener('click', () => {
    const t = player.current;
    if (!t) return toastInfo('还没有在播放的歌曲');
    const liked = store.toggleLike(t);
    updateLike();
    toastSuccess(liked ? '已加入我喜欢的音乐' : '已取消喜欢');
  });

  store.on('liked', updateLike);

  /* --- 初始化状态 --- */
  const s = store.settings;
  volume.value = Math.round((s.muted ? 0 : (s.volume ?? 0.8)) * 100);
  volume.style.setProperty('--val', `${volume.value}%`);
  btnShuffle.classList.toggle('is-on', !!s.shuffle);
  btnRepeat.classList.toggle('is-on', (s.repeat || 'off') !== 'off');
  setIcon(btnRepeat.querySelector('svg'), s.repeat === 'one' ? 'repeat_one' : 'repeat');

  if (store.state.queue.length && store.state.queueIndex >= 0 && store.state.queueIndex < store.state.queue.length) {
    const t = store.state.queue[store.state.queueIndex];
    if (t) {
      coverImg.src = coverOf(t);
      titleEl.textContent = t.name || '';
      artistEl.textContent = t.artist || '';
    }
  }

  // 队列抽屉
  renderQueue();
  store.on('queue', renderQueue);
}

/* ==========================================================================
   曲目「无法播放」标记的即时更新
   ========================================================================== */
export function updateTrackBadge(track, failed, reason = '', soft = false) {
  if (!track?.key) return;
  const selector = `.track[data-key="${(window.CSS && CSS.escape) ? CSS.escape(track.key) : track.key.replace(/"/g, '\\"')}"]`;
  document.querySelectorAll(selector).forEach((row) => {
    row.classList.toggle('is-unplayable', !!failed);
    row.classList.toggle('is-filtered-out', !!failed && isHideable(track) && !!store.settings.hideUnplayable);
    const title = row.querySelector('.track__title');
    if (!title) return;

    let warn = title.querySelector('.track__warn');
    if (failed) {
      // 不确定的失败不写「无法播放」，免得和确定播不了的混在一起
      const label = soft
        ? '可能播不了'
        : (reason.startsWith('预检') ? '预检未通过' : '无法播放');
      if (!warn) {
        warn = document.createElement('span');
        warn.className = 'track__warn';
        title.appendChild(warn);
      }
      warn.innerHTML = `${icon('error', 'icon-xs')}${label}`;
      warn.title = reason || '该音源无法播放';
    } else if (warn) {
      warn.remove();
    }
  });
}

/** 把设置里的「隐藏无法播放」同步到当前页面所有曲目行 */
export function applyHideFilter() {
  const hide = !!store.settings.hideUnplayable;
  document.querySelectorAll('.track[data-key]').forEach((row) => {
    row.classList.toggle('is-filtered-out', hide && isHideable({ key: row.dataset.key }));
  });
}

/* ==========================================================================
   播放队列
   ========================================================================== */
function toggleQueue(force) {
  const drawer = document.getElementById('queueDrawer');
  const open = force === undefined ? !drawer.classList.contains('is-open') : force;
  drawer.classList.toggle('is-open', open);
  drawer.setAttribute('aria-hidden', String(!open));
  if (open) renderQueue();
}

function renderQueue() {
  const list = document.getElementById('queueList');
  if (!list) return;
  const q = store.state.queue;
  const idx = store.state.queueIndex;
  document.getElementById('queueCount').textContent = `${q.length} 首`;

  if (!q.length) {
    list.innerHTML = `<div class="empty" style="padding:var(--sp-10) var(--sp-4)">
      ${icon('queue', 'icon-lg')}
      <h3>队列是空的</h3>
      <p>在任意歌曲上点「加入播放队列」即可</p>
    </div>`;
    return;
  }

  list.innerHTML = q.map((t, i) => `
    <div class="track ${i === idx ? 'is-current' : ''}" data-q-index="${i}" tabindex="0">
      <div class="track__index">
        ${i === idx ? '<span class="eq"><i></i><i></i><i></i></span>' : String(i + 1).padStart(2, '0')}
      </div>
      <div class="track__main">
        <img class="track__cover" loading="lazy" src="${esc(coverOf(t))}" alt="">
        <div class="track__text">
          <div class="track__title">${esc(t.name)}</div>
          <div class="track__artist">${esc(t.artist)}</div>
        </div>
      </div>
      <div class="track__album"></div>
      <div class="track__dur">${t.duration ? fmtTime(t.duration) : ''}</div>
      <div class="track__actions">
        <button class="icon-btn icon-btn--sm" data-q-act="remove" title="从队列移除">
          ${icon('close', 'icon-sm')}
        </button>
      </div>
    </div>`).join('');
}

/* ==========================================================================
   全局列表交互
   ========================================================================== */
function initListInteraction() {
  const handler = async (e) => {
    // 队列抽屉
    const qRow = e.target.closest('[data-q-index]');
    if (qRow) {
      const i = Number(qRow.dataset.qIndex);
      const act = e.target.closest('[data-q-act]');
      if (act?.dataset.qAct === 'remove') {
        await player.removeFromQueue(i);
        renderQueue();
        return;
      }
      player.jumpTo(i);
      return;
    }

    const row = e.target.closest('.track');
    if (!row) return;

    const act = e.target.closest('[data-act]');
    const listId = row.dataset.list;
    const index = Number(row.dataset.index);
    const trackList = listId ? getList(listId) : [];
    const track = trackList[index];
    if (!track) return;

    if (act) {
      e.preventDefault();
      e.stopPropagation();
      switch (act.dataset.act) {
        case 'like': {
          const liked = store.toggleLike(track);
          act.style.color = liked ? 'var(--google-red-500)' : '';
          act.innerHTML = icon(liked ? 'heart_filled' : 'heart', 'icon-sm');
          toastSuccess(liked ? '已加入我喜欢的音乐' : '已取消喜欢');
          break;
        }
        case 'queue-add': {
          store.enqueue(track, { next: false });
          toastSuccess('已加入播放队列');
          break;
        }
        case 'more': {
          openTrackMenu(act, track);
          break;
        }
        default:
          break;
      }
      return;
    }

    // 点击行 → 播放
    if (trackList.length) {
      await player.playList(trackList, index);
    }
  };

  document.getElementById('view').addEventListener('click', handler);
  document.getElementById('queueList').addEventListener('click', handler);

  // 键盘可达
  document.getElementById('view').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('.track');
    if (!row) return;
    e.preventDefault();
    const listId = row.dataset.list;
    const index = Number(row.dataset.index);
    const list = listId ? getList(listId) : [];
    if (list[index]) player.playList(list, index);
  });
}

/* ==========================================================================
   下载：优先走原生 DownloadManager，网页版退化成 blob 下载
   ========================================================================== */
function safeFilename(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|\n\r\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'audio';
}

async function downloadTrack(track) {
  toast(`正在准备「${track.name}」…`, { duration: 5000 });
  try {
    const res = await resolveTrack(track, { allowFallback: true });
    const url = res.rawUrl || res.url;
    if (!url || url.startsWith('blob:')) throw new Error('该曲目没有可直接下载的地址');

    const extMatch = url.match(/\.(flac|m4a|wav)(\?|$)/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : 'mp3';
    const filename = `${safeFilename(track.name)} - ${safeFilename(track.artist)}.${ext}`;

    if (window.BMFMAndroid?.download) {
      const bridge = window.BMFMAndroid;
      const rawId = bridge.download(url, filename);
      const taskId = rawId === undefined || rawId === null ? '' : String(rawId).trim();

      // 新版原生桥返回 DownloadManager 任务 ID 与 getDownloadStatus：
      // 只有确认 STATUS_SUCCESSFUL 后才计入「我下载的」。
      if (taskId && typeof bridge.getDownloadStatus === 'function') {
        const meta = {
          taskId,
          key: track.key,
          id: track.id,
          source: track.source,
          name: track.name,
          artist: track.artist,
          album: track.album || '',
          duration: track.duration || 0,
          cover: track.cover || '',
          file: filename,
          startedAt: Date.now(),
        };
        const tasks = (store.settings.downloadTasks || []).filter((t) => t.taskId !== taskId);
        tasks.push(meta);
        store.setSettings({ downloadTasks: tasks });
        store.flush();
        ensureDownloadPoller();
        toastSuccess(`「${track.name}」开始下载，完成后自动加入「我下载的」`, { duration: 3600 });
        return;
      }

      if (rawId !== undefined && (taskId === '' || taskId === '-1')) {
        throw new Error('系统下载任务创建失败，请检查存储/下载权限');
      }

      // 兼容没有状态查询接口的旧原生壳
      const list = (store.settings.downloads || []).filter((d) => d.key !== track.key);
      list.push({
        key: track.key,
        id: track.id,
        source: track.source,
        name: track.name,
        artist: track.artist,
        album: track.album || '',
        duration: track.duration || 0,
        cover: track.cover || '',
        file: filename,
        savedAt: Date.now(),
      });
      store.setSettings({ downloads: list.slice(-500) });
      store.flush();
      toastSuccess('已加入下载队列，在通知栏查看进度');
      return;
    }

    toast('正在下载…', { duration: 4000 });
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 15000);
    toastSuccess('下载完成');
  } catch (e) {
    toastError(`下载失败：${e.message}`);
  }
}

/* --------------------------------------------------------------------------
   原生下载任务状态跟踪（问题 13：确认成功才计入下载，失败/取消清理记录）
   -------------------------------------------------------------------------- */
let _dlPollTimer = null;

/** 处理一次任务状态：status = pending | running | success | failed | canceled */
export function applyDownloadStatus(info) {
  if (!info) return;
  const status = typeof info === 'string' ? JSON.parse(info).status : info.status;
  const obj = typeof info === 'string' ? JSON.parse(info) : info;
  const id = String(obj.id ?? obj.taskId ?? '');
  if (!id || !status) return;

  const tasks = (store.settings.downloadTasks || []).slice();
  const idx = tasks.findIndex((t) => String(t.taskId) === id);
  if (idx < 0) return; // 已经处理过或不是本应用跟踪的任务
  const task = tasks[idx];

  if (status === 'success') {
    const exists = (() => {
      try {
        return typeof window.BMFMAndroid?.downloadExists !== 'function'
          || window.BMFMAndroid.downloadExists(task.file);
      } catch { return true; }
    })();
    tasks.splice(idx, 1);
    const restDownloads = (store.settings.downloads || []).filter((d) => d.key !== task.key);
    if (exists) {
      restDownloads.push({
        key: task.key, id: task.id, source: task.source, name: task.name,
        artist: task.artist, album: task.album, duration: task.duration,
        cover: task.cover, file: task.file, savedAt: Date.now(),
      });
    }
    store.setSettings({ downloadTasks: tasks, downloads: exists ? restDownloads.slice(-500) : restDownloads });
    store.flush();
    if (exists) toastSuccess(`「${task.name}」下载完成，已加入「我下载的」`);
    else toastError(`「${task.name}」下载后未找到文件，未计入下载列表`);
    store.emit('downloads-changed', store.settings.downloads);
  } else if (status === 'failed' || status === 'canceled') {
    tasks.splice(idx, 1);
    store.setSettings({ downloadTasks: tasks });
    store.flush();
    toastError(`「${task.name}」${status === 'canceled' ? '下载已取消' : `下载失败${obj.reason ? `：${obj.reason}` : ''}`}`, { duration: 4000 });
    store.emit('downloads-changed', store.settings.downloads);
  }
}

function pollPendingDownloads() {
  const bridge = (() => { try { return window.BMFMAndroid; } catch { return null; } })();
  const tasks = store.settings.downloadTasks || [];
  if (!bridge || !tasks.length) {
    if (_dlPollTimer) { clearInterval(_dlPollTimer); _dlPollTimer = null; }
    return;
  }
  if (typeof bridge.getDownloadStatus !== 'function') return;
  for (const t of tasks) {
    // 超过 30 分钟仍未完成的任务视为超时失败，清掉
    if (Date.now() - (t.startedAt || 0) > 30 * 60 * 1000) {
      applyDownloadStatus({ id: t.taskId, status: 'failed', reason: '下载超时' });
      continue;
    }
    try {
      const raw = bridge.getDownloadStatus(String(t.taskId));
      const st = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (st) applyDownloadStatus({ ...st, id: st.id ?? t.taskId });
    } catch { /* 查询失败下轮再试 */ }
  }
}

function ensureDownloadPoller() {
  if (_dlPollTimer) return;
  _dlPollTimer = setInterval(pollPendingDownloads, 2000);
}

/** 启动时核对一次未完成的下载任务，并清理本地文件已不存在的下载索引 */
function reconcileDownloads() {
  const bridge = (() => { try { return window.BMFMAndroid; } catch { return null; } })();
  if (!bridge) return;
  try {
    if (typeof bridge.downloadExists === 'function' && Array.isArray(store.settings.downloads)) {
      const valid = store.settings.downloads.filter((d) => d?.file && bridge.downloadExists(d.file));
      if (valid.length !== store.settings.downloads.length) {
        store.setSettings({ downloads: valid });
        store.flush();
      }
    }
    if ((store.settings.downloadTasks || []).length) {
      ensureDownloadPoller();
      pollPendingDownloads();
    }
  } catch { /* noop */ }
}

// 原生 DownloadReceiver 完成/取消时回调这里
window.__bmfmDownloadResult = (json) => {
  try { applyDownloadStatus(json); } catch { /* noop */ }
};

function openTrackMenu(anchor, track) {
  const liked = store.isLiked(track);
  const playlists = store.state.playlists;
  const items = [
    {
      label: '立即播放',
      icon: 'play',
      onClick: () => player.playList([track], 0),
    },
    {
      label: '下一首播放',
      icon: 'queue',
      onClick: () => {
        store.enqueue(track, { next: true });
        toastSuccess('已插到下一首');
      },
    },
    {
      label: '加入播放队列',
      icon: 'add',
      onClick: () => {
        store.enqueue(track, { next: false });
        toastSuccess('已加入播放队列');
      },
    },
    {
      label: liked ? '取消喜欢' : '加入我喜欢的音乐',
      icon: liked ? 'heart_filled' : 'heart',
      onClick: () => {
        store.toggleLike(track);
        toastSuccess(store.isLiked(track) ? '已加入喜欢' : '已取消喜欢');
      },
    },
    {
      label: '下载到本地',
      icon: 'download',
      onClick: () => downloadTrack(track),
    },
    {
      label: '歌手简介',
      icon: 'artist',
      onClick: () => showArtistBio(track.artist),
    },
    { separator: true },
    {
      label: '复制歌曲信息',
      icon: 'link',
      onClick: async () => {
        const text = `${track.name} - ${track.artist} [${SOURCES[track.source]?.name || track.source}]`;
        try {
          await navigator.clipboard.writeText(text);
          toastSuccess('已复制到剪贴板');
        } catch {
          toast(text);
        }
      },
    },
  ];

  if (playlists.length) {
    items.push({ separator: true });
    playlists.slice(0, 8).forEach((pl) => {
      items.push({
        label: `加入「${pl.name}」`,
        icon: 'library',
        onClick: () => {
          const n = store.addTracksToPlaylist(pl.id, [track]);
          toastSuccess(n ? `已加入「${pl.name}」` : '这首歌已在歌单里');
        },
      });
    });
  } else {
    items.push({ separator: true });
    items.push({
      label: '新建歌单并加入',
      icon: 'add',
      onClick: () => {
        const pl = store.createPlaylist(`歌单 ${store.state.playlists.length + 1}`);
        store.addTracksToPlaylist(pl.id, [track]);
        toastSuccess(`已创建并加入「${pl.name}」`);
      },
    });
  }

  openMenu(anchor, items);
}

/* ==========================================================================
   本地文件
   ========================================================================== */
function initLocalFiles() {
  const input = document.getElementById('localFileInput');
  const buildTrack = (file, extra) => {
    const base = file.name.replace(/\.[^.]+$/, '');
    const m = base.match(/^(.+?)\s*[-–—]\s*(.+)$/);
    const id = file.id || uid('f');
    return {
      key: `local:${id}`, id, source: 'local',
      name: m ? m[2].trim() : base,
      artist: m ? m[1].trim() : '本地音乐',
      album: '本地文件', duration: 0, cover: '',
      extra: { ...extra, fileName: file.name, size: file.size },
    };
  };

  input.addEventListener('change', async () => {
    const files = Array.from(input.files || []);
    if (!files.length) return;
    input.value = '';

    acceptTracks(files.map((file) => buildTrack(file, { blobUrl: URL.createObjectURL(file) })));
  });

  if (window.BMFMAndroid?.pickLocalAudio) {
    input.addEventListener('click', (event) => {
      event.preventDefault();
      window.BMFMAndroid.pickLocalAudio();
    });
    window.__bmfmLocalAudio = (files) => {
      if (!files.length) { toastError('未取得可保留的音频访问权限'); return; }
      acceptTracks(files.map((file) => buildTrack(file, { androidUri: file.uri })));
    };
  }

  function acceptTracks(tracks) {
    const targetPl = window.__bmfmAddFilesTo;
    if (targetPl) {
      const pl = store.getPlaylist(targetPl);
      if (pl) {
        store.addTracksToPlaylist(targetPl, tracks);
        toastSuccess(`已添加 ${tracks.length} 个文件到「${pl.name}」`);
        window.__bmfmAddFilesTo = null;
        if (currentRoute === 'playlist') route();
        return;
      }
    }

    store.enqueue(tracks);
    player.playList(tracks, 0);
    toastSuccess(`已开始播放 ${tracks.length} 个本地文件`);
  }
}

/* ==========================================================================
   快捷键
   ========================================================================== */
function initHotkeys() {
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    const editable = tag === 'input' || tag === 'textarea' || e.target.isContentEditable;

    // Ctrl/⌘ + K 聚焦搜索
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      document.getElementById('searchInput')?.focus();
      document.getElementById('searchInput')?.select();
      return;
    }

    if (editable) return;

    switch (e.key) {
      case ' ':
        e.preventDefault();
        player.toggle();
        break;
      case 'ArrowRight':
        e.preventDefault();
        player.seek((player.audio.currentTime + 5) * 1000);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        player.seek(Math.max(0, player.audio.currentTime - 5) * 1000);
        break;
      case 'ArrowUp':
        e.preventDefault();
        player.setVolume(Math.min(1, (store.settings.volume ?? 0.8) + 0.05));
        document.getElementById('volume').value = Math.round((store.settings.volume ?? 0.8) * 100);
        break;
      case 'ArrowDown':
        e.preventDefault();
        player.setVolume(Math.max(0, (store.settings.volume ?? 0.8) - 0.05));
        document.getElementById('volume').value = Math.round((store.settings.volume ?? 0.8) * 100);
        break;
      case 'f':
      case 'F':
        npIsOpen() ? closeNowPlaying() : openNowPlaying();
        break;
      case 'm':
      case 'M':
        player.toggleMute();
        break;
      case 's':
      case 'S':
        document.getElementById('btnShuffle').click();
        break;
      case 'r':
      case 'R':
        document.getElementById('btnRepeat').click();
        break;
      case 'q':
      case 'Q':
        toggleQueue();
        break;
      case 'n':
        if (e.shiftKey) player.next(true);
        break;
      case 'p':
        if (e.shiftKey) player.prev();
        break;
      case 'Escape':
        if (npIsOpen()) closeNowPlaying();
        else toggleQueue(false);
        break;
      default:
        break;
    }
  });
}

/* ==========================================================================
   后台任务
   ========================================================================== */
function initJobs() {
  const btn = document.getElementById('btnJobs');
  if (!btn) return;

  const update = () => {
    const running = jobs.running;
    btn.hidden = running.length === 0;
    btn.title = running.length
      ? `${running[0].title} · ${running[0].percent}%`
      : '后台任务';
  };

  jobs.on(update);
  update();

  btn.addEventListener('click', () => {
    const list = jobs.jobs;
    if (!list.length) return toast('暂无后台任务');

    const rows = list.map((j) => `
      <div style="padding:10px 0;border-bottom:1px solid var(--outline-variant)">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:center">
          <span style="font:var(--text-body);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(j.title)}</span>
          <span style="font:var(--text-caption);color:var(--on-surface-muted);flex:0 0 auto">
            ${j.status === 'running' ? `${j.percent}%` : jobStatusText(j.status)}
          </span>
        </div>
        <div class="linear-progress" style="margin-top:6px"><i style="transform:scaleX(${Math.max(0, Math.min(100, j.percent)) / 100})"></i></div>
        <div style="font:var(--text-caption);color:var(--on-surface-muted);margin-top:4px;min-height:15px">${esc(j.message || '')}</div>
      </div>`).join('');

    openDialog({
      title: '后台任务',
      bodyHTML: `<div style="max-height:52vh;overflow-y:auto;margin:0 -4px">${rows}</div>`,
      actions: [
        { label: '清除已完成', onClick: () => jobs.clearFinished() },
        { label: '关闭' },
      ],
    });
  });
}

function jobStatusText(s) {
  if (s === 'done') return '已完成';
  if (s === 'canceled') return '已取消';
  if (s === 'error') return '失败';
  return '进行中';
}

/* ==========================================================================
   系统返回键桥接
   ========================================================================== */
function computeCanBack() {
  if (document.querySelector('.qr-zoom')) return true;
  if (npIsOpen()) return true;
  if (document.querySelector('.scrim')) return true;
  const drawer = document.getElementById('queueDrawer');
  if (drawer && drawer.classList.contains('is-open')) return true;
  return hasRouteHistory();
}

function hasRouteHistory() {
  const h = location.hash || '';
  return h !== '' && h !== '#/discover' && h !== '#/';
}

function initBackBridge() {
  // Android 返回键会调用它，返回 true 表示「已消费」，false 交给系统退出
  window.__bmfmBack = function () {
    const zoom = document.querySelector('.qr-zoom');
    if (zoom) { zoom.remove(); return true; }
    if (npIsOpen()) { closeNowPlaying(); return true; }
    if (document.querySelector('.scrim')) { closeDialog(); return true; }
    const drawer = document.getElementById('queueDrawer');
    if (drawer && drawer.classList.contains('is-open')) { toggleQueue(false); return true; }
    if (hasRouteHistory()) { history.back(); return true; }
    return false;
  };

  let last = null;
  setInterval(() => {
    const can = computeCanBack();
    if (can === last) return;
    last = can;
    try { window.BMFMAndroid?.setCanGoBack?.(can); } catch { /* 非 APK 环境 */ }
  }, 400);
}

/* ==========================================================================
   自动播放被拦 → 任意手势续播
   ========================================================================== */
function initGestureResume() {
  let pending = false;

  document.addEventListener('pointerdown', () => {
    if (player._waitingGesture) pending = true;
  }, true);

  const settle = () => {
    if (!pending) return;
    pending = false;
    // 等一拍，让播放按钮自己的 toggle 先执行完
    setTimeout(() => {
      if (player._waitingGesture && player.state !== 'playing') {
        player._waitingGesture = false;
        player.resume();
      }
    }, 120);
  };

  document.addEventListener('click', settle, true);
  document.addEventListener('keydown', settle, true);
}

/* ==========================================================================
   通知栏播放控制
   ========================================================================== */
function initNotification() {
  if (!window.BMFMAndroid?.updatePlayback) return;

  let last = '';
  const push = () => {
    if (player.audio === player.nativeAudio) return;
    const t = player.current;
    if (!t) {
      try { window.BMFMAndroid.hidePlayback?.(); } catch { /* noop */ }
      return;
    }
    const cover = t.cover && !t.cover.startsWith('data:')
      ? `${location.origin}${coverOf(t)}`
      : '';

    const payload = JSON.stringify({
      title: t.name || '',
      artist: t.artist || '',
      album: t.album || '',
      cover,
      playing: player.isPlaying,
      duration: Math.round((player.audio.duration || 0) * 1000),
      position: Math.round((player.audio.currentTime || 0) * 1000),
    });
    if (payload === last) return;
    last = payload;
    try { window.BMFMAndroid.updatePlayback(payload); } catch { /* noop */ }
  };

  player.on('track', push);
  player.on('state', push);

  // 通知栏 / 锁屏 / 耳机线控发过来的命令
  window.__bmfmCommand = (action) => {
    void playbackSession.send(action === 'prev' ? 'previous' : action);
  };
}

/* ==========================================================================
   启动
   ========================================================================== */
/**
 * 启动时把已绑定的平台账号挨个验一遍。
 * 登录态过期时各平台一般是返回未登录而不是报错，所以这里只看 valid 字段。
 */
async function checkBoundAccounts() {
  const accounts = store.state.accounts || {};
  const keys = Object.keys(accounts).filter((k) => accounts[k]?.cookie);
  if (!keys.length) return;

  const { verifyAccount } = await VIEWS.accounts();
  const bad = [];
  for (const key of keys) {
    try {
      const r = await verifyAccount(key, accounts[key].cookie);
      if (r && r.ok === false) bad.push(key);
    } catch {
      /* 网络问题不算失效，别误报 */
    }
  }
  if (!bad.length) return;

  const names = bad.map((k) => SOURCES[k]?.name || k).join('、');
  openDialog({
    title: '账号登录已失效',
    bodyHTML: `<p style="margin:0;color:var(--on-surface-muted);line-height:1.7">
      ${esc(names)} 的登录凭证已过期或失效，重新登录后才能继续读取歌单和提升音质。
    </p>`,
    actions: [
      { label: '稍后', variant: 'text', onClick: () => closeDialog() },
      { label: '去重新登录', variant: 'filled', onClick: () => {
        closeDialog();
        location.hash = '#/accounts';
      } },
    ],
  });
}

/**
 * 用 JS 实测可视高度写进 --app-h。
 *
 * 华为等 WebView 里 100dvh 不认、100vh 又会按「最大视口」算，
 * 结果 .app 高度是错的：shell 撑不出高度，body 又是 overflow:hidden，
 * 整页就变成了「滑不动」。这一行彻底绕开 vh 语义。
 */
function fixAppHeight() {
  const apply = () => {
    const h = window.innerHeight || document.documentElement.clientHeight;
    if (h > 0) document.documentElement.style.setProperty('--app-h', h + 'px');
  };
  apply();
  window.addEventListener('resize', apply);
  window.addEventListener('orientationchange', () => setTimeout(apply, 120));
  if (window.visualViewport) window.visualViewport.addEventListener('resize', apply);
}

function applyRenderingPreferences() {
  const lowMemory = store.settings.lowMemoryMode === true;
  const cores = navigator.hardwareConcurrency || 8;
  const memory = navigator.deviceMemory || 8;
  const classes = document.documentElement.classList;
  classes.toggle('low-end', lowMemory || cores <= 4 || memory <= 3);
  classes.toggle('no-anim', lowMemory || store.settings.animations === false);
}

async function boot() {
  window.bmfmStartup?.mark('mounted', '正在初始化界面');
  window.bmfmStartup?.mark('storage', '读取本地数据');
  if (await store.prepareAndroidLibrary() || await store.prepareBrowserLibrary()) {
    player.restoreVolume();
    player.restoreRate();
  }
  fixAppHeight();
  hydrateIcons(document);   // 先把静态 HTML 里的 data-icon 换成 SVG

  // APK 里 WebView 的原生桥可能晚于模块执行，这里补读一次历史数据
  try { store.tryRestoreFromNative(); } catch { /* noop */ }

  initTheme();              // 主题切换按钮要操作已存在的 svg
  window.bmfmStartup?.mark('data', '本地数据可用');
  applyRenderingPreferences();
  renderRail();
  initTopbar();
  initPlaybar();
  initListInteraction();
  initLocalFiles();
  initHotkeys();
  const desktop = window.bmfmDesktop;
  const handoffSource = createHandoffSource({
    snapshot: playbackSession.getSnapshot,
    pause: () => playbackSession.pause(),
  });
  const incomingHandoff = createHandoffMailbox({
    prepare: (offer, signal) => player.prepareHandoff(offer, signal),
    start: (staged, final) => player.startHandoff(staged, final),
  });
  let handoffOwner = null;
  async function remoteHandoff({ action, payload, deviceId }) {
    if (action === 'push') {
      const accepted = incomingHandoff.submit(deviceId, payload);
      const offer = accepted && incomingHandoff.invitation();
      if (offer) {
        const title = offer.queue.find((entry) => entry.entryId === offer.currentEntryId)?.name || '当前曲目';
        openDialog({
          title: '接收手机播放接力',
          bodyHTML: `<p>接收「${esc(title)}」和手机播放队列？</p>`,
          actions: [
            { label: '拒绝', variant: 'text', onClick: () => {
              incomingHandoff.decline(offer.transferId);
              closeDialog();
            } },
            { label: '接收', variant: 'filled', onClick: async () => {
              closeDialog();
              if (!await incomingHandoff.accept(offer.transferId)) toastInfo('电脑无法准备这首曲目');
            } },
          ],
        });
      }
      return { accepted };
    }
    if (action === 'status') return incomingHandoff.state(deviceId, payload.transferId);
    if (action === 'commit') return incomingHandoff.commit(deviceId, payload);
    if (action === 'withdraw') return { accepted: incomingHandoff.cancel(deviceId, payload.transferId) };
    if (action === 'offer') {
      const session = playbackSession.getSnapshot();
      const { queue, queueEntryIds, settings } = store.state;
      if (payload.sessionId !== session.sessionId || payload.entryId !== session.entryId
          || payload.expectedRevision !== session.revision || queue.length > 200) {
        throw new Error('无法接力当前播放队列');
      }
      const identifiedQueue = await identifyHandoffQueue(queue, queueEntryIds.indexOf(session.entryId));
      const latest = playbackSession.getSnapshot();
      if (latest.entryId !== session.entryId || latest.queueRevision !== session.queueRevision) {
        throw new Error('接力准备时播放队列已变化');
      }
      const offer = handoffSource.offer({ session: latest, queue: identifiedQueue, queueEntryIds, settings });
      handoffOwner = deviceId;
      return offer;
    }
    if (handoffOwner !== deviceId) throw new Error('接力设备不匹配');
    if (action === 'ready') return handoffSource.ready(payload.transferId);
    if (action === 'finish') return { accepted: handoffSource.finish(payload.transferId) };
    if (action === 'cancel') return { accepted: handoffSource.cancel(payload.transferId) };
    throw new Error('未知接力操作');
  }
  desktop?.onRemotePlayback?.(async ({ id, kind, payload }) => {
    try {
      const result = kind === 'snapshot'
        ? playbackSession.getRemoteSnapshot(payload)
        : kind === 'handoff' ? await remoteHandoff(payload) : await playbackSession.dispatchRemote(payload);
      await desktop.remotePlaybackResult(id, result);
    } catch {
      await desktop.remotePlaybackResult(id, undefined).catch(() => {});
    }
  });
  initJobs();
  taskbar.init();
  if (store.settings.deskLyrics) deskLyrics.enable();
  initBackBridge();
  const android = window.BMFMAndroid;
  if (android?.nativeAudioAvailable?.()) {
    if (store.settings.androidPlaybackEngine === 'web') {
      android.cancelNativeAudio();
    } else {
      const audio = await connectAndroidAudio(android);
      if (audio) {
        android.useNativeAudio(true);
        player.attachAndroidAudio(audio);
        audio.addEventListener('native-next', () => playbackSession.next());
        audio.addEventListener('native-previous', () => playbackSession.previous());
      } else toastInfo('原生播放器连接失败，已切换到兼容内核');
    }
  }
  initNotification();
  initGestureResume();
  const handoff = android ? takeEngineHandoff() : null;
  if (handoff) void player.restoreEngineHandoff(handoff);
  else void player.restorePausedLocalQueue();
  window.addEventListener('pagehide', () => player.checkpoint());

  // 预检/播放失败标记的实时联动：更新徽标并广播给搜索页刷新统计
  let hideScheduled = false;
  onPlayfailChange((track, failedNow, reason, meta) => {
    if (track) updateTrackBadge(track, failedNow, reason, !!meta?.soft);
    document.dispatchEvent(new CustomEvent('bmfm-playfail', { detail: { track, failed: failedNow, reason } }));
    if (store.settings.hideUnplayable && !hideScheduled) {
      hideScheduled = true;
      requestAnimationFrame(() => { hideScheduled = false; applyHideFilter(); });
    }
  });
  store.on('settings', () => {
    applyRenderingPreferences();
    applyHideFilter();
    document.dispatchEvent(new CustomEvent('bmfm-settings'));
  });

  window.addEventListener('hashchange', () => {
    document.dispatchEvent(new CustomEvent('route-change'));
    route();
  });

  // 内部链接接管（避免整页刷新）
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-link]');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (!href.startsWith('#')) return;
    e.preventDefault();
    if (location.hash === href) {
      document.dispatchEvent(new CustomEvent('route-change'));
      route();
    } else {
      location.hash = href;
    }
  });

  // 图片加载失败统一兜底（封面挂了不要撑坏布局）
  document.addEventListener('error', (e) => {
    const t = e.target;
    if (t && t.tagName === 'IMG') {
      t.classList.add('is-broken');
      if (!t.dataset.phDone && !String(t.src || '').startsWith('data:')) {
        t.dataset.phDone = '1';
        t.src = placeholderCover();
      }
    }
  }, true);

  if (!location.hash) history.replaceState(history.state, '', '#/discover');
  document.dispatchEvent(new CustomEvent('route-change'));
  const initialRoute = route();
  if (parseHash().name === 'discover') await initialRoute;
  window.bmfmStartup?.ready();
  if (android?.consumeWidgetOpen) {
    window.__bmfmOpenWidget = () => {
      if (android.consumeWidgetOpen()) openNowPlaying();
    };
    window.__bmfmOpenWidget();
  }
  const afterFirstPaint = (work, fallbackDelay) => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(work, { timeout: 4000 });
      } else setTimeout(work, fallbackDelay);
    }));
  };
  afterFirstPaint(reconcileDownloads, 800);
  if (store.localBackups) {
    const backUp = async () => {
      try {
        await store.localBackups.createBackup('daily');
      }
      catch (error) { console.warn('[backup] 日备份未完成', error.message); }
    };
    afterFirstPaint(backUp, 1200);
  }

  // 检查更新（12 小时内只查一次）
  afterFirstPaint(() => import('./api/update.js').then(({ initUpdateCheck }) => initUpdateCheck())
    .catch((error) => console.warn('[update] 无法初始化更新检查', error)), 1600);
  if (window.bmfmDesktop?.webDavRequest || window.BMFMAndroid?.webDavAvailable?.()) {
    const startSync = () => import('./platform/sync-service.js').then(({ syncService }) => syncService())
      .catch(() => console.warn('[sync] 无法初始化同步服务'));
    afterFirstPaint(startSync, 2000);
  }

  // 启动时校验一次已绑定的账号，过期了就提醒重登
  setTimeout(() => checkBoundAccounts()
    .catch((error) => console.warn('[accounts] 无法检查登录状态', error)), 6000);

  // 更新下载进度回调
  window.__bmfmUpdateProgress = (pct) => {
    if (pct >= 100) return;
    const t = window.__bmfmUpdateTask;
    if (t && typeof t.progress === 'function') t.progress(pct, `更新下载中 ${pct}%`);
  };

  // 首次提示
  try {
    if (!localStorage.getItem('bmfm:welcomed')) {
      localStorage.setItem('bmfm:welcomed', '1');
      setTimeout(() => toastInfo('提示：按空格播放/暂停，按 F 打开全屏播放页'), 1400);
    }
  } catch { /* preferences are optional */ }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}

/* 调试入口（浏览器控制台可用） */
window.bmfm = {
  store, player, route, toast,
  openNowPlaying, closeNowPlaying,
  showArtistBio, downloadTrack,
};
