/**
 * views/nowplaying.js — 全屏正在播放（v2.3 动效与交互重构）
 *
 * 交互与动画契约（对应 问题.md）：
 * - 迷你播放器 ↔ 全屏：展开 310ms / 收起 235ms；封面用临时 fixed 层只做 transform 平移缩放交接，
 *   结束后交还真封面；标题/控件后半程淡入；清理统一走 setTimeout 兜底，绝不依赖 animationend。
 * - 会话隔离：每个 layer 拥有独立 session（offs / timers / rafs / seq）。关闭先解绑全部播放监听并保留 DOM
 *   加 .is-closing 反向过渡；快速重开时旧定时器只删旧节点，不解锁新页面的 body overflow。
 * - isOpen() 在 closing 时返回 false（activeSession 立即置 null，重复触发 open 会开新会话）。
 * - 封面换歌交叉淡化 190ms，连续切歌只提交最后一首（图片 decode 完成且 token 最新才切换）；背景仅过渡 opacity。
 * - 歌词三行窗口：4 个可复用槽位（3 可见 + 1 屏外候补）固定行高整组平移，当前句中心不动；翻译行高预留稳定。
 * - 歌词全文：相邻行平滑滚动 ≤ min(320ms, 下句间隔×60%)，间隔 <180ms 只更新高亮；跨多行直接定位；
 *   手动触摸/滚轮进入 manual 模式（阅读宽限 2.5s），期间只 paintActive 不 centerLine，提供「回到当前句」按钮；
 *   点跳转 / seek / 切歌 / 关闭页面会清理 manual timer 与滚动 rAF。
 * - 行中心缓存（首次/尺寸变化/翻译变化后批量读 getBoundingClientRect 计算），滚动停止用二分查找最近行，
 *   时间提示只显示在一行，停止操作三秒后隐藏。
 */

import { player, playbackSession } from '../core/player.js';
import { store } from '../core/store.js';
import { isWindowsDesktop } from '../platform/detect.js';
import { coverOf } from '../ui/components.js';
import { esc, fmtTime } from '../core/util.js';
import { icon } from '../ui/icons.js';
import { showArtistBio } from '../ui/artistbio.js';
import { openMenu } from '../ui/components.js';
import { deskLyrics } from '../ui/desklyrics.js';
import { toast } from '../ui/toast.js';
import { importLocalLyric, openLyricCalibration } from '../ui/lyric-tools.js';
import { openShareCard } from '../ui/share-card.js';
import { lyricChoice } from '../core/lyrics/appearance.js';
import { PLAYBACK_LAYOUTS, playbackLayout, applyCoverPalette, coverPalette } from '../ui/player-appearance.js';
import {
  bindSeekSlider, onProgressFrame, setProgressFill, isReducedMotion, isSeekDragging,
} from '../core/progressloop.js';

const TRI_H = 54;           // 与 CSS .np-lyrics --np-line-h 对应（窗口行高固定）
const MANUAL_GRACE_MS = 2500;
const EASE_OPEN = 'cubic-bezier(0.2, 0, 0, 1)';
const EASE_EXIT = 'cubic-bezier(0.4, 0, 1, 1)';

let activeSession = null;    // 仅指向「打开且未在关闭」的会话；closing 时立即置 null
let bodyLockOwner = null;    // body overflow 锁的所有者（防止旧关闭回调解锁新会话）
let bodyHandoffOwner = null; // 小封面交接隐去的所有者
let openSeq = 0;

const raf = (fn) => (typeof requestAnimationFrame === 'function'
  ? requestAnimationFrame(fn) : setTimeout(() => fn(Date.now()), 16));
const caf = (id) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id));

function isLowEnd() {
  try { return !!document.documentElement?.classList?.contains('low-end'); } catch { return false; }
}

function animOff() {
  return isReducedMotion() || isLowEnd();
}

function rectOf(el) {
  if (!el || !el.getBoundingClientRect) return null;
  try {
    const r = el.getBoundingClientRect();
    return r && r.width > 2 && r.height > 2 ? r : null;
  } catch { return null; }
}

export function isOpen() {
  return !!activeSession;
}

export function isExpanded() {
  return !!activeSession?.expanded;
}

/* ==========================================================================
   打开与关闭
   ========================================================================== */
export function openNowPlaying() {
  if (activeSession && !activeSession.closed) return activeSession.el;

  expandedReset();
  const seq = ++openSeq;
  const miniCover = document.getElementById('pbCover');
  const fromRect = rectOf(miniCover);

  const el = document.createElement('div');
  el.className = 'nowplaying' + (isLowEnd() ? ' is-lowend' : '');
  el.id = 'nowplaying';
  el.dataset.npStyle = store.settings.npStyle || 'blur';
  el.innerHTML = `
    <div class="nowplaying__bg" id="npBgA"></div>
    <div class="nowplaying__bg" id="npBgB"></div>
    <div class="np-flow" aria-hidden="true"></div>
    <div class="nowplaying__inner">
      <div class="nowplaying__bar">
        <button class="icon-btn" id="npClose" title="收起">${icon('collapse')}</button>
        <span class="nowplaying__label" id="npLabel">正在播放</span>
        <div style="display:flex;gap:4px">
          <button class="icon-btn" id="npLyricsMode" title="展开完整歌词" aria-label="展开完整歌词" aria-pressed="false">${icon('lyrics')}</button>
          <button class="icon-btn" id="npMore" title="更多">${icon('more')}</button>
        </div>
      </div>
      <div class="nowplaying__body">
        <div class="np-art" id="npArt" role="button" tabindex="0" aria-label="切换歌词">
          <img class="np-cover-img np-cover-main" id="npCover" src="" alt="" draggable="false">
          <img class="np-cover-img np-cover-next" id="npCoverNext" src="" alt="" aria-hidden="true" draggable="false">
        </div>
        <div class="np-info">
          <h1 class="np-title" id="npTitle">未在播放</h1>
          <div class="np-artist" id="npArtist">选择一首歌开始</div>
          <div class="np-lyric-area">
            <div class="np-lyrics is-window" id="npLyrics" role="button" tabindex="0"
              title="点击展开完整歌词（滚动歌词请轻触滑动）"></div>
            <button type="button" class="np-back-line" id="npBackToLine" hidden>${icon('sync', 'icon-xs')} 回到当前句</button>
          </div>
        </div>
      </div>
      <div class="np-bottom">
        <div class="np-progress">
          <span class="progress__time" id="npCur">0:00</span>
          <input class="slider" type="range" id="npSeek" aria-label="播放进度" min="0" max="1000" value="0">
          <span class="progress__time" id="npDur">0:00</span>
        </div>
        <div class="np-transport">
          <button class="transport__btn" id="npShuffle" title="随机">${icon('shuffle', 'icon-sm')}</button>
          <button class="transport__btn" id="npPrev" title="上一首">${icon('prev')}</button>
          <button class="transport__btn transport__play" id="npPlay" title="播放/暂停">
            <svg class="icon" viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>
          </button>
          <button class="transport__btn" id="npNext" title="下一首">${icon('next')}</button>
          <button class="transport__btn" id="npRepeat" title="循环">${icon('repeat', 'icon-sm')}</button>
        </div>
      </div>
    </div>
  `;

  const s = {
    seq,
    el,
    offs: [],
    timers: new Set(),
    rafs: new Set(),
    closed: false,
    finalized: false,
    expanded: false,
    follow: 'follow',          // 'follow' | 'manual' | 'jump'
    manualTimer: 0,
    triTimer: 0,
    triBase: -1,
    triEls: [],
    triToken: 0,
    lastIdx: -2,
    lyricHint: null,
    lyricHintTimer: 0,
    lineEls: [],
    lineCenters: [],
    scrollAnim: 0,
    autoScrolling: false,
    centerTimer: 0,
    coverToken: 0,
    bgFrontB: false,
    shownCover: '',
    paletteCover: '',
    lastCurSec: -1,
    lastDurSec: -1,
    artAnim: null,
    flipCleanup: null,
    ro: null,
    q: (sel) => el.querySelector(sel),
  };

  s.timer = (fn, ms) => {
    const id = setTimeout(() => { s.timers.delete(id); fn(); }, ms);
    s.timers.add(id);
    return id;
  };
  s.raf = (fn) => {
    const id = raf(() => { s.rafs.delete(id); if (!s.closed) fn(); });
    s.rafs.add(id);
    return id;
  };
  s.cancelFrame = (id) => { s.rafs.delete(id); caf(id); };

  activeSession = s;
  bodyLockOwner = s;
  document.body.style.overflow = 'hidden';
  document.body.appendChild(el);

  bind(s);
  applyNpStyle(s);
  renderLyric(s, player.lyric);
  syncTrack(s, player.current, { immediate: true });
  syncState(s, player.state);
  syncVolume(s);
  onProgressFrameTick(s, true);

  // 展开 FLIP：从迷你播放条封面飞到全屏封面
  if (fromRect && !animOff()) {
    startOpenFlip(s, fromRect, miniCover);
  }

  return el;
}

function expandedReset() { /* 状态由各自 session 持有，无需模块级重置 */ }

function startOpenFlip(s, fromRect, miniCover) {
  const artImg = s.q('#npCover');
  if (!artImg) return;
  const toRect = rectOf(artImg);
  if (!toRect) return;

  const fly = document.createElement('img');
  fly.className = 'np-flip-cover';
  fly.src = (miniCover && miniCover.querySelector('img')?.src) || artImg.src || '';
  fly.alt = '';
  Object.assign(fly.style, {
    left: `${toRect.left}px`,
    top: `${toRect.top}px`,
    width: `${toRect.width}px`,
    height: `${toRect.height}px`,
    borderRadius: '18px',
  });
  const dx = fromRect.left - toRect.left;
  const dy = fromRect.top - toRect.top;
  const sx = fromRect.width / toRect.width;
  const sy = fromRect.height / toRect.height;
  const fromTf = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
  fly.style.transform = fromTf;
  document.body.appendChild(fly);

  artImg.classList.add('is-flip-hidden');
  bodyHandoffOwner = s;
  document.body.classList.add('np-handoff-playing');

  let done = false;
  let anim = null;
  const finish = () => {
    if (done) return;
    done = true;
    try { anim?.cancel?.(); } catch { /* noop */ }
    fly.remove();
    artImg.classList.remove('is-flip-hidden');
    if (bodyHandoffOwner === s) {
      bodyHandoffOwner = null;
      document.body.classList.remove('np-handoff-playing');
    }
    if (s.flipCleanup === finish) s.flipCleanup = null;
  };
  s.flipCleanup = finish;
  s.timer(finish, 330); // timeout 兜底，绝不依赖 animationend

  try {
    if (fly.animate) {
      anim = fly.animate(
        [{ transform: fromTf }, { transform: 'translate(0px, 0px) scale(1, 1)' }],
        { duration: 310, easing: EASE_OPEN },
      );
      anim.finished?.then(finish, finish);
    } else {
      finish();
    }
  } catch { finish(); }
}

export function closeNowPlaying() {
  const s = activeSession;
  if (!s || s.closed) return;

  // 1) 立即标记关闭并解绑播放监听（isOpen() 从此刻起返回 false）
  s.closed = true;
  activeSession = null;
  for (const fn of s.offs.splice(0)) { try { fn(); } catch { /* noop */ } }
  for (const id of s.timers) clearTimeout(id);
  s.timers.clear();
  for (const id of s.rafs) s.cancelFrame(id);
  s.rafs.clear();
  try { s.ro?.disconnect?.(); } catch { /* noop */ }
  cancelScrollAnim(s);
  try { s.artAnim?.cancel?.(); } catch { /* noop */ }
  s.flipCleanup?.();

  // 2) 保留 DOM 做反向过渡
  const el = s.el;
  el.classList.add('is-closing');

  const noAnim = animOff();
  // 收起封面交接：先把封面从当前位置（含展开歌词缩小态）飞回迷你播放条小封面
  if (!noAnim) {
    const coverImg = s.q('#npCover');
    const pb = document.getElementById('pbCover');
    const fromR = rectOf(coverImg);
    const toR = rectOf(pb);
    if (coverImg && fromR && toR) {
      coverImg.classList.add('is-flip-hidden');
      const fly = document.createElement('img');
      fly.className = 'np-flip-cover';
      fly.src = coverImg.src || '';
      fly.alt = '';
      Object.assign(fly.style, {
        left: `${fromR.left}px`, top: `${fromR.top}px`,
        width: `${fromR.width}px`, height: `${fromR.height}px`,
        borderRadius: '18px',
      });
      document.body.appendChild(fly);
      bodyHandoffOwner = s;
      document.body.classList.add('np-handoff-playing');
      const dx = toR.left - fromR.left;
      const dy = toR.top - fromR.top;
      const sx = toR.width / fromR.width;
      const sy = toR.height / fromR.height;
      const toTf = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      let anim = null;
      const finishFly = () => {
        try { anim?.cancel?.(); } catch { /* noop */ }
        fly.remove();
        if (s.flipCleanup === finishFly) s.flipCleanup = null;
      };
      s.flipCleanup = finishFly;
      // 后半程让小封面淡回来，减少双封面叠加突兀感
      const restoreMiniTimer = setTimeout(() => {
        if (bodyHandoffOwner === s) {
          bodyHandoffOwner = null;
          document.body.classList.remove('np-handoff-playing');
        }
      }, 140);
      const prevFlip = s.flipCleanup;
      s.flipCleanup = () => { clearTimeout(restoreMiniTimer); prevFlip(); };
      try {
        if (fly.animate) {
          anim = fly.animate([{ transform: 'translate(0px, 0px) scale(1, 1)' }, { transform: toTf }], { duration: 235, easing: EASE_EXIT });
        } else { finishFly(); }
      } catch { finishFly(); }
    }
  }

  // 3) 统一超时清理（不依赖 animationend），token/引用守卫保证不误删新会话、不误解锁新会话
  const finalize = () => {
    if (s.finalized) return;
    s.finalized = true;
    s.flipCleanup?.();
    el.remove();
    if (bodyHandoffOwner === s) {
      bodyHandoffOwner = null;
      document.body.classList.remove('np-handoff-playing');
    }
    if (bodyLockOwner === s) {
      bodyLockOwner = null;
      document.body.style.overflow = '';
    }
  };
  if (noAnim) finalize();
  else setTimeout(finalize, 250);
}

function onKey(e) {
  if (e.key !== 'Escape') return;
  if (document.querySelector('.np-calibration-scrim:not(.is-closing)')) return;
  if (activeSession?.expanded) toggleLyrics();
  else closeNowPlaying();
}

function bindCoverGestures(s, on) {
  const art = s.q('#npArt');
  let gesture = null;
  let ignoreClickUntil = 0;
  on(art, 'pointerdown', (event) => {
    if (!event.isPrimary || event.pointerType === 'mouse' || isSeekDragging()) return;
    if (event.clientX < 24 || event.clientX > window.innerWidth - 24) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, axis: null };
    art.setPointerCapture?.(event.pointerId);
  });
  on(art, 'pointermove', (event) => {
    if (!gesture || gesture.id !== event.pointerId || gesture.axis) return;
    const x = Math.abs(event.clientX - gesture.x);
    const y = Math.abs(event.clientY - gesture.y);
    if (x >= 14 && x > y * 1.25) gesture.axis = 'x';
    if (y >= 14 && y > x * 1.25) gesture.axis = 'y';
  });
  on(art, 'pointerup', (event) => {
    if (!gesture || gesture.id !== event.pointerId) return;
    const { x, y, axis } = gesture;
    gesture = null;
    const dx = event.clientX - x;
    const dy = event.clientY - y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) >= 14) ignoreClickUntil = Date.now() + 350;
    if (isSeekDragging()) return;
    if (axis === 'x' && Math.abs(dx) >= 54) {
      if (dx < 0) void playbackSession.next();
      else void playbackSession.previous();
    } else if (axis === 'y' && dy >= 64) {
      closeNowPlaying();
    }
  });
  on(art, 'pointercancel', () => { gesture = null; });
  on(art, 'lostpointercapture', () => { gesture = null; });
  on(art, 'click', () => {
    if (Date.now() >= ignoreClickUntil) toggleLyrics();
  });
  on(art, 'keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    toggleLyrics();
  });
}

function onSeek() {
  const s = activeSession;
  if (!s || s.closed) return;
  // seek 立即回到跟随态，清理手动浏览计时器
  resetFollow(s);
  const idx = player.currentLyricIndex();
  s.lastIdx = idx;
  if (s.expanded && idx >= 0) {
    paintActive(s, idx);
    centerLine(s, idx, { smooth: !animOff(), dur: 180 });
  } else {
    paintWindow(s, idx);
  }
  onProgressFrameTick(s, true);
}

/* ==========================================================================
   事件绑定
   ========================================================================== */
function bind(s) {
  const on = (el, ev, fn, opt) => {
    if (!el) return;
    el.addEventListener(ev, fn, opt);
    s.offs.push(() => el.removeEventListener(ev, fn, opt));
  };

  on(s.q('#npClose'), 'click', () => closeNowPlaying());
  on(s.q('#npMore'), 'click', (e) => { e.stopPropagation(); openMoreMenu(s, s.q('#npMore')); });
  on(s.q('#npLyricsMode'), 'click', toggleLyrics);
  on(s.q('#npPlay'), 'click', () => { void playbackSession.send('toggle'); });
  on(s.q('#npPrev'), 'click', () => { void playbackSession.previous(); });
  on(s.q('#npNext'), 'click', () => { void playbackSession.next(); });
  on(s.q('#npShuffle'), 'click', () => {
    const sh = player.toggleShuffle();
    s.q('#npShuffle')?.classList.toggle('is-on', sh);
  });
  on(s.q('#npRepeat'), 'click', () => {
    const mode = player.cycleRepeat();
    s.q('#npRepeat')?.classList.toggle('is-on', mode !== 'off');
    toastMini(s.q('#npRepeat'), mode === 'one' ? '单曲循环' : mode === 'all' ? '列表循环' : '不循环');
  });

  on(s.q('#npBackToLine'), 'click', (e) => {
    e.stopPropagation();
    const idx = player.currentLyricIndex();
    resetFollow(s);
    s.lastIdx = idx;
    if (idx >= 0) { paintActive(s, idx); centerLine(s, idx, { smooth: !animOff(), dur: 240 }); }
  });

  const box = s.q('#npLyrics');
  const previewLine = (event) => {
    if (s.expanded) showLyricHint(s, event.target.closest('.np-lyric-line[data-i]'));
  };
  on(box, 'pointermove', (event) => {
    if (event.pointerType === 'mouse') previewLine(event);
  });
  on(box, 'click', (e) => {
    const jump = e.target.closest('.np-lyric-jump');
    if (jump) {
      e.stopPropagation();
      const line = jump.closest('.np-lyric-line');
      const i = Number(line?.dataset.i);
      const lines = player.lyric?.lines || [];
      if (Number.isInteger(i) && lines[i]) {
        s.follow = 'jump';
        stopManualTimer(s);
        hideBackToLine(s);
        cancelScrollAnim(s);
        player.seek((lines[i].startMs ?? lines[i].t) + player.lyricOffsetMs);
        s.lastIdx = i;
        paintActive(s, i);
        centerLine(s, i, { smooth: !animOff(), dur: 220 });
        s.timer(() => { if (!s.closed && s.follow === 'jump') s.follow = 'follow'; }, 240);
      }
      return;
    }
    toggleLyrics();
  });
  on(box, 'keydown', (e) => {
    if (e.target !== box) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleLyrics(); }
  });

  // 手动浏览歌词：触摸 / 滚轮 / 按下立即中断自动滚动并进入 manual
  const enterManual = () => enterManualReading(s);
  on(box, 'wheel', enterManual, { passive: true });
  on(box, 'touchstart', enterManual, { passive: true });
  on(box, 'pointerdown', (e) => {
    // 点跳转按钮交给 click 处理 jump；其余按下都先让出滚动控制
    previewLine(e);
    if (!e.target.closest('.np-lyric-jump')) enterManual();
  });
  on(box, 'scroll', () => onLyricScroll(s), { passive: true });

  bindCoverGestures(s, on);
  on(s.q('#npCover'), 'load', () => syncPalette(s));

  on(document, 'visibilitychange', () => {
    if (document.hidden || document.visibilityState === 'hidden') {
      clearLyricHint(s);
      cancelScrollAnim(s);
      stopManualTimer(s);
      for (const id of s.rafs) s.cancelFrame(id);
      s.rafs.clear();
      // 隐藏页直接落到最新进度与高亮，不再跑动画
      if (s.expanded) {
        cacheLineCenters(s);
        const idx = player.currentLyricIndex();
        s.lastIdx = idx;
        paintActive(s, idx);
        if (idx >= 0) centerLine(s, idx, { smooth: false });
      }
    }
  });

  const onResize = () => {
    try { s.artAnim?.cancel?.(); } catch { /* noop */ }
    s.artAnim = null;
    if (!s.expanded || s.closed) return;
    s.raf(() => {
      cacheLineCenters(s);
      const idx = player.currentLyricIndex();
      s.lastIdx = idx;
      paintActive(s, idx);
      if (idx >= 0 && s.follow !== 'manual') centerLine(s, idx, { smooth: false });
    });
  };
  on(window, 'resize', onResize);

  // 共享进度插值循环（关闭时 off 立即取消订阅）
  s.offs.push(onProgressFrame((p) => {
    paintLyricWords(s);
    if (!s.closed) renderProgress(s, p);
  }));

  // 进度条拖动：拖动中冻结所有播放事件对 value/时间文字/--val 的写入，input 三者同步，松手只提交一次
  const seek = s.q('#npSeek');
  s.offs.push(bindSeekSlider(seek, {
    onPreview: (ratio) => {
      const d = durationMs();
      if (!d) return;
      const curEl = s.q('#npCur');
      if (curEl) curEl.textContent = fmtTime(ratio * d);
    },
    onCommit: (ratio) => {
      const d = durationMs();
      if (d) player.seek(ratio * d);
      renderProgress(s, readCurrentProgress());
    },
    onCancel: () => renderProgress(s, readCurrentProgress()),
  }));

  document.addEventListener('keydown', onKey);
  s.offs.push(() => document.removeEventListener('keydown', onKey));

  s.offs.push(player.on('track', (t) => syncTrack(s, t)));
  s.offs.push(player.on('state', (st) => { syncState(s, st); if (!s.closed) onProgressFrameTick(s, true); }));
  s.offs.push(player.on('time', () => onTime(s)));
  s.offs.push(player.on('lyric', (lyr) => { if (!s.closed) { renderLyric(s, lyr); } }));
  s.offs.push(player.on('lyric-offset', () => {
    onTime(s);
    paintLyricWords(s);
  }));
  s.offs.push(player.on('volume', () => syncVolume(s)));
  s.offs.push(player.on('seek', onSeek));
  s.offs.push(player.on('buffering', () => onProgressFrameTick(s, true)));
  s.offs.push(store.on('settings', () => applyNpStyle(s)));

  try {
    if (typeof ResizeObserver === 'function' && box) {
      s.ro = new ResizeObserver(() => {
        if (!s.closed && s.expanded) s.raf(() => cacheLineCenters(s));
      });
      s.ro.observe(box);
    }
  } catch { s.ro = null; }
}

function durationMs() {
  const d = (player.audio?.duration || 0) * 1000;
  return (isFinite(d) && d > 0) ? d : (player.current?.duration || 0);
}

function readCurrentProgress() {
  const cur = Math.max(0, (player.audio?.currentTime || 0) * 1000);
  const duration = durationMs();
  return { current: duration ? Math.min(cur, duration) : cur, duration };
}

function onProgressFrameTick(s, force) {
  if (s.closed) return;
  renderProgress(s, readCurrentProgress(), force);
}

function renderProgress(s, p, force = false) {
  if (isSeekDragging() && !force) return; // 拖动中绝不回写滑块 / --val / 当前时间文字
  const seek = s.q('#npSeek');
  if (!seek) return;
  const ratio = p.duration > 0 ? Math.max(0, Math.min(1, p.current / p.duration)) : 0;
  const v = String(Math.round(ratio * 1000));
  if (seek.value !== v) seek.value = v;
  setProgressFill(seek, ratio);
  const curSec = Math.floor(p.current / 1000);
  const durSec = Math.floor(p.duration / 1000);
  if (curSec !== s.lastCurSec || force) {
    s.lastCurSec = curSec;
    const el = s.q('#npCur');
    if (el) el.textContent = fmtTime(p.current);
  }
  if (durSec !== s.lastDurSec || force) {
    s.lastDurSec = durSec;
    const el = s.q('#npDur');
    if (el) el.textContent = fmtTime(p.duration);
  }
}

function onTime(s) {
  if (s.closed) return;
  renderProgress(s, readCurrentProgress());
  const lines = player.lyric?.lines || [];
  if (!lines.length) return;

  const idx = player.currentLyricIndex();
  paintLyricWords(s, idx);
  if (!s.expanded) {
    if (idx !== s.lastIdx) {
      s.lastIdx = idx;
      paintWindow(s, idx);
    }
    return;
  }

  if (s.follow === 'manual') {
    // 手动阅读期间只更新当前句高亮，绝不自动滚动抢走阅读位置
    paintActive(s, idx);
    return;
  }

  if (idx === s.lastIdx) return;
  const prev = s.lastIdx;
  s.lastIdx = idx;
  paintActive(s, idx); // 高亮先切换，再滚动
  if (idx < 0) return;
  centerLine(s, idx, { smooth: !animOff(), dur: lyricScrollDuration(lines, prev, idx) });
}

/* ==========================================================================
   歌词：三行窗口（4 槽位） / 展开全文
   ========================================================================== */
function toggleLyrics() {
  const s = activeSession;
  if (!s || s.closed) return;
  if (store.settings.npCoverOnly) {
    store.setSettings({ npCoverOnly: false });
    return;
  }
  const lines = player.lyric?.lines || [];
  if (!lines.length) {
    if (!s.expanded) {
      toastMini(s.q('#npLabel'), '这首歌暂无歌词');
      return;
    }
  }

  setLyricsExpanded(s, !s.expanded);
}

function setLyricsExpanded(s, expanded, animate = true) {
  if (s.expanded === expanded) return;
  const artEl = s.q('#npArt');
  const oldRect = animate && !animOff() ? rectOf(artEl) : null;

  s.expanded = expanded;
  s.el.classList.toggle('is-lyrics-open', s.expanded);
  const title = s.expanded ? '收起完整歌词' : '展开完整歌词';
  const lyricsButton = s.q('#npLyricsMode');
  lyricsButton.setAttribute('aria-pressed', String(s.expanded));
  lyricsButton.setAttribute('aria-label', title);
  lyricsButton.title = title;
  const box = s.q('#npLyrics');
  box?.classList.toggle('is-window', !s.expanded);
  if (!s.expanded) {
    stopManualTimer(s);
    hideBackToLine(s);
  }
  s.follow = 'follow';
  cancelScrollAnim(s);
  renderLyric(s, player.lyric);

  // 封面只 FLIP transform 缩放移动，不做整页缩放/标题跳行
  if (oldRect && artEl && !animOff()) {
    const newRect = rectOf(artEl);
    if (newRect && newRect.width > 10) {
      try { s.artAnim?.cancel?.(); } catch { /* noop */ }
      const dx = oldRect.left - newRect.left;
      const dy = oldRect.top - newRect.top;
      const sx = oldRect.width / newRect.width;
      const sy = oldRect.height / newRect.height;
      try {
        artEl.style.transformOrigin = '0 0';
        s.artAnim = artEl.animate(
          [
            { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})` },
            { transform: 'translate(0px, 0px) scale(1, 1)' },
          ],
          { duration: 260, easing: EASE_OPEN },
        );
        s.artAnim.finished?.then(() => { artEl.style.transformOrigin = ''; }, () => {});
      } catch { s.artAnim = null; }
    }
  }

  if (s.expanded && !s.closed) {
    // 首次展开立即定位当前行（读偏移→写类分离）
    s.raf(() => {
      cacheLineCenters(s);
      const idx = player.currentLyricIndex();
      s.lastIdx = idx;
      paintActive(s, idx);
      if (idx >= 0) centerLine(s, idx, { smooth: false });
    });
  }
}

function lyricLineHTML(l, { withTrans = true, extra = '' } = {}) {
  const settings = store.settings;
  const translation = withTrans && settings.npLyricTranslation !== false && (l?.translation || l?.trans);
  const roman = withTrans && settings.npLyricRomanization !== false && l?.romanization;
  const trans = translation ? `<span class="np-lyric-trans">${esc(translation)}</span>` : '';
  const romanization = roman ? `<span class="np-lyric-trans">${esc(roman)}</span>` : '';
  const text = l?.words?.length
    ? l.words.map((word) => `<span class="np-lyric-word">${esc(word.text)}</span>`).join('')
    : esc(l?.text || '');
  const original = settings.npLyricOriginal !== false || (!translation && !roman)
    ? `<span class="np-lyric-text">${text}</span>` : '';
  return original + trans + romanization + extra;
}

function paintLyricWords(s, index = player.currentLyricIndex()) {
  if (s.closed || s.el.classList.contains('is-cover-only')) return;
  const line = player.lyric?.lines?.[index];
  const node = s.expanded ? s.lineEls[index]
    : s.triEls.find((element) => Number(element.dataset.i) === index);
  const text = node?.querySelector('.np-lyric-text');
  const current = s.wordPaint;
  if (current?.node !== text || current?.line !== line) {
    current?.node?.classList.remove('is-word-timed');
    s.wordPaint = null;
    if (!text || !line?.words?.length) return;
    const words = [...text.querySelectorAll('.np-lyric-word')];
    if (words.length !== line.words.length) return;
    text.classList.add('is-word-timed');
    s.wordPaint = { node: text, line, words };
  }
  const paint = s.wordPaint;
  if (!paint) return;
  const time = player.lyricTimeMs;
  paint.words.forEach((word, i) => {
    const { startMs, endMs } = line.words[i];
    const highlighted = time >= startMs && (endMs === null || time >= endMs);
    word.classList.toggle('is-word-sung', highlighted);
    word.classList.toggle('is-word-current', !highlighted && time >= startMs);
  });
}

function renderLyric(s, lyr) {
  clearLyricHint(s);
  if (s.closed) return;
  const box = s.q('#npLyrics');
  if (!box) return;
  cancelScrollAnim(s);
  clearTimeout(s.triTimer);
  s.timers.delete(s.triTimer);
  s.triToken++;

  const lines = lyr?.lines || [];
  if (!lines.length) {
    box.innerHTML = `<div class="np-lyric-empty">${lyr?.raw ? '纯音乐 / 暂无滚动歌词' : '暂无歌词'}</div>`;
    s.lineEls = [];
    s.triEls = [];
    s.lastIdx = -2;
    return;
  }

  if (!s.expanded) {
    box.classList.add('is-window');
    box.innerHTML = `<div class="np-tri-track" id="npTriTrack">` +
      [0, 1, 2, 3].map((k) => `<p class="np-lyric-line np-tri-line" data-slot="${k}"></p>`).join('') +
      `</div>`;
    s.triEls = Array.from(box.querySelectorAll('.np-tri-line'));
    const idx = Math.max(0, Math.min(lines.length - 1, player.currentLyricIndex()));
    s.triBase = idx - 1;
    fillTriSlots(s, s.triBase);
    setTriOffset(s, 0, false);
    paintTriActive(s);
    s.lineEls = [];
    return;
  }

  box.classList.remove('is-window');
  box.classList.remove('is-auto-scrolling');
  box.innerHTML = lines.map((l, i) =>
    `<p class="np-lyric-line" data-i="${i}">${lyricLineHTML(l)}<button type="button" class="np-lyric-jump" tabindex="-1">${fmtTime(l.t)}</button></p>`,
  ).join('');
  s.lineEls = Array.from(box.querySelectorAll('.np-lyric-line'));
  s.lineCenters = [];
  s.lastIdx = -2;
  box.style.setProperty('--np-lyric-pad', `${Math.max(0, Math.round(box.clientHeight / 2 - 22))}px`);
  const idx = player.currentLyricIndex();
  s.lastIdx = idx;
  paintActive(s, idx);
  cacheLineCenters(s);
  if (idx >= 0) centerLine(s, idx, { smooth: false });
}

function setTriOffset(s, y, animate) {
  const track = s.q('#npTriTrack');
  if (!track) return;
  if (!animate) track.classList.add('no-tri-anim');
  track.style.transform = `translateY(${y.toFixed(2)}px)`;
  if (!animate) {
    void track.offsetHeight;
    track.classList.remove('no-tri-anim');
  }
}

function fillTriSlots(s, base) {
  const lines = player.lyric?.lines || [];
  if (!s.triEls.length) return;
  s.triBase = base;
  for (let k = 0; k < 4; k++) {
    const el = s.triEls[k];
    if (!el) continue;
    const l = lines[base + k];
    el.dataset.i = String(base + k);
    const html = l ? lyricLineHTML(l, { withTrans: k === 1 }) : '<span class="np-lyric-text">&nbsp;</span>';
    if (el._triHTML !== html) { el.innerHTML = html; el._triHTML = html; }
  }
  paintTriActive(s);
}

function paintTriActive(s) {
  const active = player.currentLyricIndex();
  for (let k = 0; k < s.triEls.length; k++) {
    const line = s.triEls[k];
    line?.classList.toggle('is-active', active >= 0 && k === 1 && Number(line.dataset.i) === active);
  }
}

function paintWindow(s, idx) {
  const lines = player.lyric?.lines || [];
  if (!s.triEls.length || !lines.length) return;
  const rowH = s.triEls[0]?.offsetHeight || TRI_H;
  const targetBase = Math.max(0, Math.min(lines.length - 1, idx)) - 1;
  // 非相邻跳句：直接换文本不动
  if (Math.abs(targetBase - s.triBase) !== 1 || animOff()) {
    clearTimeout(s.triTimer);
    s.triTimer = 0;
    s.triToken++;
    fillTriSlots(s, targetBase);
    setTriOffset(s, 0, false);
    return;
  }
  clearTimeout(s.triTimer);
  s.triTimer = 0;
  const token = ++s.triToken;
  const targetOffset = targetBase > s.triBase ? -rowH : rowH;

  if (targetBase > s.triBase) {
    // 向上滑一行：第 4 个槽位提前放好下一句
    fillTriSlotsKeepBase(s, s.triBase);
    setTriOffset(s, 0, false);
    void s.q('#npTriTrack')?.offsetHeight;
    setTriOffset(s, targetOffset, true);
  } else {
    // 后退一行：把槽位前备好新前一行，从 -TRI_H 滑回 0
    fillTriSlotsKeepBase(s, targetBase - 1);
    setTriOffset(s, -rowH, false);
    void s.q('#npTriTrack')?.offsetHeight;
    setTriOffset(s, 0, true);
  }

  s.triTimer = s.timer(() => {
    s.triTimer = 0;
    if (token !== s.triToken || s.closed) return;
    fillTriSlots(s, targetBase);
    setTriOffset(s, 0, false);
  }, 175);
}

/** 平移途中不改文本，只更新第 4 个候补槽的预填 */
function fillTriSlotsKeepBase(s, base) {
  s.triBase = base;
  const lines = player.lyric?.lines || [];
  for (let k = 0; k < 4; k++) {
    const el = s.triEls[k];
    if (!el) continue;
    const l = lines[base + k];
    el.dataset.i = String(base + k);
    const html = l ? lyricLineHTML(l, { withTrans: k === 1 }) : '<span class="np-lyric-text">&nbsp;</span>';
    if (el._triHTML !== html) { el.innerHTML = html; el._triHTML = html; }
  }
}

function paintActive(s, idx) {
  if (!s.expanded) { paintWindow(s, idx); return; }
  const kids = s.lineEls;
  for (let i = 0; i < kids.length; i++) {
    kids[i].classList.toggle('is-active', i === idx);
  }
}

function centerLine(s, idx, { smooth = true, dur = 240 } = {}) {
  const box = s.q('#npLyrics');
  if (!box || !s.expanded) return;
  const el = s.lineEls[idx];
  if (!el) return;

  // 若还没建缓存（刚插入 DOM），先量一次
  if (s.lineCenters.length !== s.lineEls.length) cacheLineCenters(s);
  let target = (s.lineCenters[idx] ?? (el.offsetTop + el.offsetHeight / 2)) - box.clientHeight / 2;
  const maxTop = Math.max(0, box.scrollHeight - box.clientHeight);
  target = Math.max(0, Math.min(maxTop, target));

  cancelScrollAnim(s);
  if (!smooth || dur <= 0 || animOff()) {
    box.scrollTop = target;
    return;
  }
  animateScroll(s, box, target, dur);
}

function lyricScrollDuration(lines, prev, idx) {
  const jumped = Math.abs(idx - prev) > 1;
  if (jumped || prev < 0) return 0; // 跨多行或首次：直接定位
  const next = lines[idx + 1];
  const gap = next ? (next.t - lines[idx].t) : 3000;
  if (gap < 180) return 0;          // 密排句间隔不足 180ms：只切高亮不滚
  return Math.min(320, Math.round(gap * 0.6));
}

function animateScroll(s, box, target, dur) {
  cancelScrollAnim(s);
  s.autoScrolling = true;
  box.classList.add('is-auto-scrolling');
  const start = box.scrollTop;
  const diff = target - start;
  if (Math.abs(diff) < 1) {
    finishAutoScroll(s, box);
    return;
  }
  const t0 = performance.now();
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  const step = (now) => {
    if (s.closed || s.follow === 'manual') { cancelScrollAnim(s); return; }
    const p = Math.min(1, (now - t0) / dur);
    box.scrollTop = start + diff * ease(p);
    if (p < 1) s.scrollAnim = s.raf(step);
    else finishAutoScroll(s, box);
  };
  s.scrollAnim = s.raf(step);
}

function finishAutoScroll(s, box) {
  if (s.scrollAnim) s.cancelFrame(s.scrollAnim);
  s.scrollAnim = 0;
  s.autoScrolling = false;
  box.classList.remove('is-auto-scrolling');
}

function cancelScrollAnim(s) {
  if (s.scrollAnim) s.cancelFrame(s.scrollAnim);
  s.scrollAnim = 0;
  s.autoScrolling = false;
  s.q('#npLyrics')?.classList.remove('is-auto-scrolling');
}

function cacheLineCenters(s) {
  // 集中读取所有几何属性，不在读的过程中写 class/style
  const box = s.q('#npLyrics');
  if (!box || !s.lineEls.length) { s.lineCenters = []; return; }
  const boxTop = box.getBoundingClientRect().top;
  const st = box.scrollTop;
  const next = new Array(s.lineEls.length);
  for (let i = 0; i < s.lineEls.length; i++) {
    const el = s.lineEls[i];
    const r = el.getBoundingClientRect();
    next[i] = r.top - boxTop + st + r.height / 2;
  }
  s.lineCenters = next;
}

function onLyricScroll(s) {
  if (!s.expanded || s.closed) return;
  clearTimeout(s.centerTimer);
  s.centerTimer = s.timer(() => {
    s.centerTimer = 0;
    if (s.closed || !s.expanded) return;
    // 手动浏览惯性期间持续续期 manual，避免惯性刚停就自动抢回
    if (s.follow === 'manual') scheduleManualExpiry(s);
    if (s.autoScrolling || s.follow !== 'manual') return;
    detectCenter(s);
  }, 140);
}

function detectCenter(s) {
  if (!s.lineCenters.length || s.lineCenters.length !== s.lineEls.length) cacheLineCenters(s);
  const box = s.q('#npLyrics');
  if (!box || !s.lineCenters.length) return;
  const center = box.scrollTop + box.clientHeight / 2;
  const arr = s.lineCenters;
  // 二分查找最近中心行（纯算术，不读 DOM）
  let lo = 0, hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < center) lo = mid + 1;
    else hi = mid;
  }
  let best = lo;
  if (best > 0 && Math.abs(arr[best - 1] - center) < Math.abs(arr[best] - center)) best = best - 1;

  showLyricHint(s, s.lineEls[best]);
}

function clearLyricHint(s) {
  clearTimeout(s.lyricHintTimer);
  s.timers.delete(s.lyricHintTimer);
  s.lyricHintTimer = 0;
  s.lyricHint?.classList.remove('is-jumpable');
  s.lyricHint = null;
}

function showLyricHint(s, line) {
  if (!line || s.closed) return;
  clearLyricHint(s);
  s.lyricHint = line;
  line.classList.add('is-jumpable');
  s.lyricHintTimer = s.timer(() => clearLyricHint(s), 3000);
}

/* ------------------------- 手动阅读跟随状态机 ------------------------- */

function enterManualReading(s) {
  if (!s.expanded || s.closed) return;
  cancelScrollAnim(s); // 任何 wheel/touchstart/pointerdown 立刻停自动滚动
  s.follow = 'manual';
  scheduleManualExpiry(s);
  showBackToLine(s);
}

function scheduleManualExpiry(s) {
  stopManualTimer(s);
  s.manualTimer = s.timer(() => {
    s.manualTimer = 0;
    if (s.closed || s.follow !== 'manual') return;
    // 2.5s 无手动滚动 → 恢复跟随并回到当前句
    resetFollow(s);
    const idx = player.currentLyricIndex();
    s.lastIdx = idx;
    if (idx >= 0) {
      paintActive(s, idx);
      centerLine(s, idx, { smooth: !animOff(), dur: 260 });
    }
  }, MANUAL_GRACE_MS);
}

function stopManualTimer(s) {
  if (s.manualTimer) { clearTimeout(s.manualTimer); s.timers.delete(s.manualTimer); s.manualTimer = 0; }
}

function resetFollow(s) {
  stopManualTimer(s);
  hideBackToLine(s);
  s.follow = 'follow';
}

function showBackToLine(s) {
  const btn = s.q('#npBackToLine');
  if (btn) btn.hidden = false;
}

function hideBackToLine(s) {
  const btn = s.q('#npBackToLine');
  if (btn) btn.hidden = true;
}

/* ==========================================================================
   曲目 / 状态同步（封面交叉淡化只提交最后一首）
   ========================================================================== */
function decodeImage(src) {
  return new Promise((resolve) => {
    const im = new Image();
    im.onload = () => {
      if (im.decode) im.decode().then(() => resolve(true), () => resolve(true));
      else resolve(true);
    };
    im.onerror = () => resolve(false);
    im.src = src;
  });
}

function syncTrack(s, track, { immediate = false } = {}) {
  if (s.closed || !track) return;
  const cover = coverOf(track, 480);
  if (s.paletteCover !== (track.cover ? cover : '')) {
    s.paletteCover = track.cover ? cover : '';
    applyCoverPalette(s.el, null);
  }
  s.q('#npTitle').textContent = track.name || '';
  const artistEl = s.q('#npArtist');
  if (artistEl) {
    artistEl.textContent = `${track.artist || ''}${track.album ? ' · ' + track.album : ''}`;
    artistEl.classList.add('is-link');
    artistEl.title = '查看歌手简介';
    artistEl.onclick = (e) => { e.stopPropagation(); showArtistBio(track.artist); };
  }
  document.title = `${track.name} - ${track.artist} · BM Free Music`;

  // 切歌时歌词跟随复位
  resetFollow(s);
  s.lastIdx = -2;

  // 背景封面层交叉淡化（纯 opacity）
  const bgA = s.q('#npBgA');
  const bgB = s.q('#npBgB');
  const token = ++s.coverToken;

  const commitBg = () => {
    if (token !== s.coverToken || s.closed) return;
    const showEl = s.bgFrontB ? bgA : bgB;
    const hideEl = s.bgFrontB ? bgB : bgA;
    if (showEl) { showEl.style.backgroundImage = `url("${cover}")`; showEl.classList.add('is-bg-front'); }
    if (hideEl) hideEl.classList.remove('is-bg-front');
    s.bgFrontB = !s.bgFrontB;
  };

  const main = s.q('#npCover');
  const next = s.q('#npCoverNext');
  if (immediate || !s.shownCover || cover === s.shownCover || animOff()) {
    s.shownCover = cover;
    if (main) { main.src = cover; main.classList.remove('is-dim', 'np-cover-noanim'); }
    if (next) { next.src = cover; next.classList.remove('is-showing', 'np-cover-noanim'); }
    commitBg();
    syncPalette(s);
    return;
  }

  // 先解码再切换：连续切歌只提交 token 最新的最后一首
  decodeImage(cover).then((ok) => {
    if (token !== s.coverToken || s.closed || !ok) return;
    if (!main || !next) return;
    s.shownCover = cover;
    next.classList.remove('np-cover-noanim');
    next.src = cover;
    void next.offsetWidth;
    next.classList.add('is-showing');
    main.classList.add('is-dim');
    s.timer(() => {
      if (token !== s.coverToken || s.closed) return;
      main.classList.add('np-cover-noanim');
      main.src = cover;
      main.classList.remove('is-dim');
      next.classList.add('np-cover-noanim');
      next.classList.remove('is-showing');
      void main.offsetWidth;
      main.classList.remove('np-cover-noanim');
      next.classList.remove('np-cover-noanim');
      commitBg();
      syncPalette(s);
    }, 195);
  });
}

function syncPalette(s) {
  const image = s.q('#npCover');
  if (!s.closed && s.paletteCover && image?.getAttribute('src') === s.paletteCover && image.complete) {
    applyCoverPalette(s.el, coverPalette(image));
  }
}

function syncState(s, state) {
  if (s.closed) return;
  const btn = s.q('#npPlay');
  const path = btn?.querySelector('path');
  if (path) path.setAttribute('d', state === 'playing'
    ? 'M6 19h4V5H6v14zm8-14v14h4V5h-4z'
    : 'M8 5v14l11-7z');
  const wasPlaying = s.el.classList.contains('is-playing');
  s.el.classList.toggle('is-playing', state === 'playing');
  if (wasPlaying && state === 'paused') coastArtwork(s);
}

const ARTWORK_ANIMATIONS = {
  flow: 'np-color-drift',
  vinyl: 'np-record-spin',
  cassette: 'np-tape-roll',
};

function coastArtwork(s) {
  const layout = s.el.dataset.npLayout;
  const name = ARTWORK_ANIMATIONS[layout];
  if (!name || !s.el.getAnimations || artworkMotionDisabled(s, layout)) return;
  const animation = s.el.getAnimations({ subtree: true })
    .find((candidate) => candidate.animationName === name);
  if (typeof animation?.currentTime !== 'number') return;

  const coast = s.artworkCoast = {};
  const initialTime = animation.currentTime;
  const startedAt = performance.now();
  const duration = 320;
  const advance = () => {
    if (s.artworkCoast !== coast || animation.playState !== 'paused' || s.el.classList.contains('is-playing') ||
        s.el.dataset.npLayout !== layout || artworkMotionDisabled(s, layout)) return;
    const progress = Math.min(1, (performance.now() - startedAt) / duration);
    // Integrate a speed that falls linearly from normal playback to zero.
    animation.currentTime = initialTime + duration * progress * (1 - progress / 2);
    if (progress < 1) s.raf(advance);
  };
  s.raf(advance);
}

function artworkMotionDisabled(s, layout) {
  return document.hidden || document.documentElement.classList.contains('no-anim') ||
    store.settings.animations === false || isLowEnd() ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
    (layout === 'flow' && (store.settings.npDynamicBackground === false || store.settings.npOled === true));
}

function syncVolume(s) {
  if (s.closed) return;
  s.q('#npShuffle')?.classList.toggle('is-on', !!store.settings.shuffle);
  const mode = store.settings.repeat || 'off';
  s.q('#npRepeat')?.classList.toggle('is-on', mode !== 'off');
}

function toastMini(anchor, text) {
  if (!anchor) return;
  const tip = document.createElement('div');
  tip.textContent = text;
  tip.style.cssText = `position:absolute;bottom:calc(100% + 8px);left:50%;transform:translateX(-50%);
    background:var(--surface-inverse);color:var(--on-surface-inverse);font-size:12px;
    padding:6px 12px;border-radius:999px;white-space:nowrap;pointer-events:none;z-index:10`;
  if (getComputedStyle(anchor).position === 'static') anchor.style.position = 'relative';
  anchor.appendChild(tip);
  setTimeout(() => tip.remove(), 1400);
}

/* ==========================================================================
   更多菜单：播放器样式 / 桌面歌词 / 字号
   ========================================================================== */
function openMoreMenu(s, anchor) {
  const st = store.settings;
  const style = st.npStyle || 'blur';

  openMenu(anchor, [
    { icon: 'image', label: '制作文字分享卡片', onClick: openShareCard },
    {
      icon: 'lyrics',
      label: st.npCoverOnly ? '显示歌词' : '纯音乐封面模式',
      onClick: () => store.setSettings({ npCoverOnly: !st.npCoverOnly }),
    },
    {
      icon: 'palette',
      label: `经典背景：${style === 'blur' ? '模糊' : style === 'gradient' ? '渐变' : '纯色'}`,
      onClick: () => setNpStyle(style === 'blur' ? 'gradient' : style === 'gradient' ? 'plain' : 'blur'),
    },
    {
      icon: 'music',
      label: `播放页布局 · ${PLAYBACK_LAYOUTS[playbackLayout(st.playerStyle)]}`,
      onClick: () => openMenu(anchor, Object.entries(PLAYBACK_LAYOUTS).map(([layout, label]) => ({
        icon: layout === playbackLayout(st.playerStyle) ? 'check' : 'music',
        label,
        onClick: () => store.setSettings({ playerStyle: layout }),
      })), { align: 'end' }),
    },
    {
      icon: 'font',
      label: `歌词字号：${Number(st.npFontSize) || 16} px`,
      onClick: () => setNpFontSize((Number(st.npFontSize) || 16) >= 28 ? 12 : (Number(st.npFontSize) || 16) + 2),
    },
    { separator: true },
    ...(player.current ? [
      ...(player.lyric.lines.length && player.lyric.from ? [
        { icon: 'sync', label: '校准歌词', onClick: openLyricCalibration },
      ] : []),
      { icon: 'upload', label: '导入本地歌词', onClick: importLocalLyric },
      ...(player.lyric.from === 'local-file' ? [
        { icon: 'upload', label: '导入本曲译文', onClick: () => importLocalLyric('translation') },
        { icon: 'upload', label: '导入本曲罗马音', onClick: () => importLocalLyric('romanization') },
        { icon: 'lyrics', label: '移除本地歌词', onClick: () => player.removeImportedLyrics() },
      ] : []),
      { separator: true },
    ] : []),
    ...(!isWindowsDesktop() ? [{
      icon: 'lyrics',
      label: st.deskLyrics ? '关闭桌面歌词' : '开启桌面歌词',
      onClick: () => toggleDeskLyrics(),
    }] : []),
    {
      icon: 'settings',
      label: '打开外观设置',
      onClick: () => { location.hash = '#/settings/appearance'; },
    },
  ], { align: 'end' });
}

function setNpStyle(style) {
  store.setSettings({ npStyle: style });
  toast(`播放器样式：${style === 'blur' ? '模糊' : style === 'gradient' ? '渐变' : '纯色'}`);
}

function setNpFontSize(size) {
  const v = Math.min(28, Math.max(12, size));
  store.setSettings({ npFontSize: v });
  toast(`歌词字号：${v} px`);
}

function applyNpStyle(s) {
  if (!s || s.closed) return;
  const st = store.settings;
  const layout = playbackLayout(st.playerStyle);
  const fontSize = Number(st.npFontSize) || 16;
  const previousLayout = s.el.dataset.npLayout;
  const coverOnly = st.npCoverOnly === true;
  const coverModeChanged = s.el.classList.contains('is-cover-only') !== coverOnly;
  s.el.classList.toggle('is-cover-only', coverOnly);
  const box = s.q('#npLyrics');
  box.dataset.font = lyricChoice(st, 'npLyricFont');
  box.dataset.weight = lyricChoice(st, 'npLyricWeight');
  box.dataset.spacing = lyricChoice(st, 'npLyricSpacing');
  box.dataset.align = lyricChoice(st, 'npLyricAlign');
  box.dataset.background = lyricChoice(st, 'npLyricBackground');
  const appearance = JSON.stringify([fontSize, box.dataset.font, box.dataset.weight, box.dataset.spacing,
    box.dataset.align, st.npLyricOriginal, st.npLyricTranslation, st.npLyricRomanization]);
  const appearanceChanged = s.lyricAppearance !== appearance;
  s.lyricAppearance = appearance;
  s.el.dataset.npLayout = layout;
  s.q('#npArt').tabIndex = layout === 'car' ? -1 : 0;
  if (layout === 'car' && previousLayout !== layout && s.expanded) setLyricsExpanded(s, false, false);
  s.el.classList.toggle('is-oled', st.npOled === true);
  s.el.classList.toggle('is-static-background', layout === 'car' || st.npDynamicBackground === false);
  s.el.setAttribute('data-np-style', st.npStyle || 'blur');
  s.el.style.setProperty('--np-font-size', `${fontSize}px`);
  if (coverModeChanged || (previousLayout !== layout && (previousLayout === 'lyrics' || layout === 'lyrics'))) {
    setLyricsExpanded(s, !coverOnly && layout === 'lyrics', false);
  } else if (appearanceChanged) {
    renderLyric(s, player.lyric);
    cacheLineCenters(s);
  }
  if (coverOnly) {
    const button = s.q('#npLyricsMode');
    button.title = '显示歌词';
    button.setAttribute('aria-label', button.title);
  } else if (coverModeChanged) {
    const button = s.q('#npLyricsMode');
    button.title = s.expanded ? '收起完整歌词' : '展开完整歌词';
    button.setAttribute('aria-label', button.title);
  }
}

function toggleDeskLyrics() {
  const on = !store.settings.deskLyrics;
  if (on) {
    const ok = deskLyrics.enable();
    if (!ok) {
      toast('需要悬浮窗权限');
      return;
    }
    store.setSettings({ deskLyrics: true });
    toast('桌面歌词已开启');
  } else {
    deskLyrics.disable();
    store.setSettings({ deskLyrics: false });
    toast('桌面歌词已关闭');
  }
}
