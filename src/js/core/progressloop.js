/**
 * progressloop.js — 共享播放进度 rAF 与拖动状态
 *
 * 1) 解决「拖动进度条时播放事件把滑块和时间文字往回盖」：
 *    显式 seekDragging 计数（不依赖 :active / matches），拖动期间外部 time 事件一律不写滑块/时间/--val；
 *    input 时三者（value / --val / 当前时间文字）一起按预览比例更新，松手只提交一次，取消手势恢复真实值。
 * 2) 播放中 rAF 从 audio.currentTime 插值：只在可见、正在播放、未缓冲、未拖动时跑；
 *    暂停/缓冲/拖动/页面隐藏立即停止，恢复时以真实音频时间重新对齐；文字只在整数秒变化时写 DOM。
 */

import { player } from './player.js';

let dragDepth = 0;
const subs = new Set();
let rafId = null;
let buffering = false;
let loopBound = false;

const raf = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimeout(() => fn(Date.now()), 16));
const caf = (id) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id));

export function isReducedMotion() {
  try {
    if (document.documentElement?.classList?.contains('no-anim')) return true;
    return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  } catch { return false; }
}

export function isSeekDragging() {
  return dragDepth > 0;
}

export function nowMs() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

/** 当前音频真实进度（ms） */
export function readAudioProgress() {
  const a = player.audio;
  const cur = Math.max(0, (a.currentTime || 0) * 1000);
  let dur = (a.duration || 0) * 1000;
  if (!dur || !isFinite(dur)) dur = player.current?.duration || 0;
  return { current: dur > 0 ? Math.min(cur, dur) : cur, duration: dur || 0 };
}

export function setProgressFill(slider, ratio) {
  const pct = `${(Math.max(0, Math.min(1, ratio)) * 100).toFixed(2)}%`;
  if (slider?._lastFill !== pct) {
    slider.style.setProperty('--val', pct);
    slider._lastFill = pct;
  }
}

function shouldLoop() {
  return subs.size > 0
    && !dragDepth
    && !buffering
    && !(typeof window !== 'undefined' && window.__BMFM_UI_HIDDEN__)
    && player.state === 'playing'
    && !player.audio.paused
    && (typeof document === 'undefined' || document.visibilityState !== 'hidden');
}

function tick() {
  rafId = null;
  if (!shouldLoop()) return;
  const p = readAudioProgress();
  for (const fn of subs) {
    try { fn(p); } catch { /* noop */ }
  }
  rafId = raf(tick);
}

export function ensureProgressLoop() {
  if (shouldLoop() && rafId == null) rafId = raf(tick);
  else if (!shouldLoop() && rafId != null) { caf(rafId); rafId = null; }
}

function bindLoopTriggers() {
  if (loopBound) return;
  loopBound = true;
  try {
    player.on('state', () => ensureProgressLoop());
    player.on('track', () => ensureProgressLoop());
    player.on('buffering', (b) => { buffering = !!b; ensureProgressLoop(); });
    player.on('play', () => ensureProgressLoop());
    player.on('pause', () => ensureProgressLoop());
  } catch { /* noop */ }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => {
      try { document.documentElement.classList.toggle('is-hidden', document.visibilityState === 'hidden' || !!document.hidden); } catch { /* noop */ }
      ensureProgressLoop();
    });
  }
  player.audio?.addEventListener?.('play', () => ensureProgressLoop());
  player.audio?.addEventListener?.('playing', () => ensureProgressLoop());
}

export function onProgressFrame(fn) {
  bindLoopTriggers();
  subs.add(fn);
  ensureProgressLoop();
  return () => {
    subs.delete(fn);
    ensureProgressLoop();
  };
}

/** 外部播放事件（timeupdate / seek / 曲目切换）刷新进度的安全入口：拖动中不覆盖 */
export function pushProgressToViews() {
  if (isSeekDragging()) return;
  const p = readAudioProgress();
  for (const fn of subs) {
    try { fn(p); } catch { /* noop */ }
  }
}

/**
 * 绑定一个进度 slider：冻结播放回写 + input 三者同步 + change/pointerup 只提交一次 + pointercancel 恢复真实值。
 * handlers: { onPreview(ratio), onCommit(ratio), onCancel() }
 */
export function bindSeekSlider(slider, handlers = {}) {
  if (!slider) return () => {};
  let active = false;
  let ratio = 0;
  let lastPreview = -1;

  const enterDrag = () => {
    if (active) return;
    active = true;
    dragDepth++;
    ratio = Number(slider.value) / 1000;
    ensureProgressLoop();
  };
  const leaveDrag = () => {
    if (!active) return false;
    active = false;
    dragDepth = Math.max(0, dragDepth - 1);
    lastPreview = -1;
    ensureProgressLoop();
    return true;
  };

  const onPointerDown = () => enterDrag();
  const onInput = () => {
    enterDrag();
    ratio = Math.max(0, Math.min(1, Number(slider.value) / 1000 || 0));
    slider.value = String(Math.round(ratio * 1000));
    setProgressFill(slider, ratio);
    if (ratio !== lastPreview) {
      lastPreview = ratio;
      handlers.onPreview?.(ratio);
    }
  };
  const onCommit = () => {
    if (!leaveDrag()) return;
    const r = Math.max(0, Math.min(1, Number(slider.value) / 1000 || ratio));
    handlers.onCommit?.(r);
  };
  const onCancel = (e) => {
    if (!active) return;
    // 正常抬起后浏览器补发的 lostpointercapture 不撤销已提交的值
    if (e && e.type === 'lostpointercapture' && e.buttons === 0) return;
    if (leaveDrag()) handlers.onCancel?.();
  };

  slider.addEventListener('pointerdown', onPointerDown);
  slider.addEventListener('touchstart', onPointerDown, { passive: true });
  slider.addEventListener('input', onInput);
  slider.addEventListener('change', onCommit);
  slider.addEventListener('pointerup', onCommit);
  slider.addEventListener('touchend', onCommit);
  slider.addEventListener('pointercancel', onCancel);
  slider.addEventListener('touchcancel', onCancel);
  slider.addEventListener('lostpointercapture', onCancel);
  slider.addEventListener('blur', onCancel);

  return () => {
    leaveDrag();
    slider.removeEventListener('pointerdown', onPointerDown);
    slider.removeEventListener('touchstart', onPointerDown);
    slider.removeEventListener('input', onInput);
    slider.removeEventListener('change', onCommit);
    slider.removeEventListener('pointerup', onCommit);
  slider.removeEventListener('touchend', onCommit);
  slider.removeEventListener('pointercancel', onCancel);
  slider.removeEventListener('touchcancel', onCancel);
    slider.removeEventListener('lostpointercapture', onCancel);
    slider.removeEventListener('blur', onCancel);
  };
}
