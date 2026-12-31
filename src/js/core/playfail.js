/**
 * playfail.js — 记录哪些曲目解析失败过
 *
 * 用途：
 *   1. 列表里给播不了的歌打上「无法播放」标记
   *   2. 再次点击时直接跳过原源，优先走兜底链路
   *
 * 失败分两种，只有「确定」的失败才允许从列表里隐藏：
 *   hard —— 确实拿不到能播的地址（拿到地址但不是音频 / 只有试听片段）
 *   soft —— 不确定（原源超时、洛雪链路超时或整体报错、兜底链还没轮完）
 * 洛雪链路本身允许多条串行尝试并带 22 秒总预算，预检给的窗口比它短时就会
 * 误判成「播不了」，把洛雪明明能播的歌隐藏掉，所以这类一律记 soft、不隐藏。
 *
 * 只存在内存里，刷新即清空 —— 网络恢复后应该重新尝试。
 */

const failed = new Map(); // key -> { reason, at }
const MAX = 600;
const listeners = new Set();

export function onPlayfailChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(track, failedNow, reason, meta) {
  for (const fn of listeners) {
    try { fn(track, failedNow, reason, meta); } catch { /* 监听器异常不影响主流程 */ }
  }
}

export function markFailed(track, reason = '无法获取音频', opts = {}) {
  if (!track) return;
  if (failed.size > MAX) failed.clear();
  const soft = !!opts.soft;
  failed.set(track.key, { reason, at: Date.now(), soft });
  notify(track, true, reason, { soft });
}

export function clearFailed(track) {
  if (!track) return;
  if (failed.delete(track.key)) notify(track, false, '');
}

export function failInfo(track) {
  if (!track) return null;
  return failed.get(track.key) || null;
}

export function isFailed(track) {
  return !!failInfo(track);
}

/**
 * 这首歌是否该被「隐藏无法播放」藏起来。
 * 只有确定播不了的（hard）才隐藏；不确定的失败仍然显示，留给用户点开再试。
 */
export function isHideable(track) {
  const info = failInfo(track);
  return !!info && !info.soft;
}

export function failedCount() {
  return failed.size;
}

export function resetAll() {
  failed.clear();
  for (const fn of listeners) {
    try { fn(null, false, ''); } catch { /* noop */ }
  }
}
