import { playbackSource } from './player/source-memory.js';
/**
 * precheck.js — 搜索结果可播放性预检
 *
 * 搜索结果出来后，在后台对每首歌的默认播放版本（组内 primary）做一次轻量探测：
 *   1. 原平台接口取链（6.5 秒超时）
 *   2. 失败后交给播放解析器自动换源
 *   3. 对拿到的地址拉 2 个字节确认是音频（quickAudioCheck 会立即断开响应体，不下整首），
 *      并用离屏 audio 探测真实时长，剔除「30 秒试听片段」。
 *
 * 结果写入 playfail（驱动行上的「无法播放」徽标与「隐藏无法播放」过滤），
 * 同时在内存缓存 4 分钟，避免切换筛选/隐藏开关时重复打上游。
 * 原源未通过时，优先验证 B 站和洛雪，再验证其它候选。
 */

import { store } from './store.js';
import { SOURCE_IMPL, resolveDirectTrack, quickAudioCheck, probeDurationMs, classifyDuration, resolveTrack } from '../api/sources.js';
import { markFailed, clearFailed, failInfo } from './playfail.js';
import { pMap } from './util.js';

const cache = new Map(); // key -> { ok, reason, at, url }
const TTL = 4 * 60 * 1000;
const keyFor = (track, quality, metadataOnly = false) =>
  JSON.stringify([track.source, track.id, track.key, track.variant ?? '', quality, metadataOnly]);

function remember(key, result) {
  if (cache.size >= 600) cache.delete(cache.keys().next().value);
  cache.set(key, result);
}

/** 这类错误说明「没验出来」而不是「确定播不了」：超时、断网、被拦、还没轮完 */
const UNCERTAIN_RE = /超时|timeout|网络|network|failed to fetch|abort|中断|关闭/i;

function isUncertainReason(msg) {
  return UNCERTAIN_RE.test(String(msg || ''));
}

function applyToBadge(track, r) {
  if (r.ok) {
    clearFailed(track);
    if (r.url) {
      track.extra = {
        ...(track.extra || {}),
        preResolved: { url: r.url, rawUrl: r.rawUrl || r.url, viaLx: r.viaLx || '', swappedToKey: r.swappedTo?.key, playbackSource: r.playbackSource, at: r.at || Date.now() },
      };
    }
  } else {
    if (track.extra && !r.soft) delete track.extra.preResolved;
    markFailed(track, r.reason || '预检未通过', { soft: !!r.soft });
  }
}

async function checkUrl(url, expectedMs, timeoutMs = 4500, metadataOnly = false, signal) {
  if (!url) return { ok: false, reason: '没有返回播放地址' };
  if (!(await quickAudioCheck(url, Math.min(timeoutMs, 5000), signal))) {
    return { ok: false, soft: true, reason: '预检未能确认音频可用性' };
  }
  if (metadataOnly) return { ok: true };
  const actualMs = await probeDurationMs(url, timeoutMs, signal);
  const v = classifyDuration(actualMs, expectedMs);
  if (!v.ok) return { ok: false, reason: `预检：${v.reason}` };
  return { ok: true, url, actualDuration: actualMs };
}

export async function precheckTrack(track, { force = false, active = () => true, metadataOnly = false, signal } = {}) {
  if (!track?.key || track.source === 'local') return { ok: true, skipped: true };
  const cancelled = { ok: false, soft: true, cancelled: true };
  if (!active() || signal?.aborted) return cancelled;
  const q = store.settings.quality || 'standard';
  const cacheKey = keyFor(track, q, metadataOnly);
  const finish = (result) => {
    if (!active() || signal?.aborted) return cancelled;
    const out = { ...result, at: Date.now() };
    remember(cacheKey, out);
    applyToBadge(track, out);
    return out;
  };
  if (!force) {
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < TTL) {
      applyToBadge(track, hit);
      return hit;
    }
  }

  const impl = SOURCE_IMPL[track.source];
  let reason = '预检未找到可播放地址';
  // 不确定（超时 / 洛雪链路没轮完 / 网络异常）→ 只标记不隐藏，避免把洛雪能播的歌藏掉
  let soft = false;

  if (impl?.resolve) {
    try {
      const controller = new AbortController();
      const stop = () => controller.abort();
      signal?.addEventListener('abort', stop, { once: true });
      const timer = setTimeout(stop, 6500);
      let direct;
      try {
        direct = await resolveDirectTrack(track, { quality: q, signal: controller.signal });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
      }
      if (!active() || signal?.aborted) return cancelled;
      const r = await checkUrl(direct?.url, track.duration, 4000, metadataOnly, signal);
      if (r.ok) return finish({ ...r, playbackSource: playbackSource(track, direct) });
      reason = r.reason;
      soft = !!r.soft;
    } catch (e) {
      reason = `预检：${e?.message || '原源解析失败'}`;
      soft = isUncertainReason(e?.message);
    }
  }
  if (!active() || signal?.aborted) return cancelled;
  if (metadataOnly) return finish({ ok: false, reason, soft: true });

  return finish({ ok: false, reason, soft });
}

/** 原源预检失败后，使用与播放相同的候选顺序和曲目校验。 */
export async function autoSwapFailedTrack(track, {
  siblings = [],
  totalBudgetMs = 45000,
  signalCheck = () => true,
  signal,
} = {}) {
  if (!track?.key || track.source === 'local' || signal?.aborted || !signalCheck()) {
    return { ok: false, reason: '无需换源' };
  }

  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, totalBudgetMs);
  try {
    const result = await resolveTrack(track, { skipOriginal: true, siblings, signal: controller.signal });
    if (result.url && !result.trial && !controller.signal.aborted && signalCheck()) {
      const out = {
        ok: true, swapped: true, at: Date.now(), url: result.url, rawUrl: result.rawUrl,
        swappedTo: result.lxId ? null : result.matched, viaLx: result.viaLx,
        playbackSource: playbackSource(track, result),
      };
      remember(keyFor(track, store.settings.quality || 'standard'), out);
      applyToBadge(track, out);
      return out;
    }
  } catch { /* 保留原源的失败原因 */ }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
  return { ok: false, reason: failInfo(track)?.reason || '自动换源仍未找到可播源' };
}

/**
 * 批量预检（并发 4，带取消回调与进度回调）。
 * onProgress(done, total, track, result) 每完成一首调用一次。
 */
export async function precheckBatch(tracks, {
  concurrency = 4,
  force = false,
  swap = true,
  metadataOnly = false,
  shouldContinue = () => true,
  signal,
  onProgress = () => {},
} = {}) {
  const list = (tracks || []).filter(Boolean);
  let done = 0;
  let good = 0;
  let swapped = 0;
  await pMap(list, async (track) => {
    if (!shouldContinue() || signal?.aborted) return;
    let r = await precheckTrack(track, { force, metadataOnly, active: shouldContinue, signal });
    if (!r.ok && swap && shouldContinue()) {
      const s = await autoSwapFailedTrack(track, { signalCheck: shouldContinue, signal });
      if (s.ok) { r = s; swapped++; }
    }
    if (!shouldContinue() || signal?.aborted) return;
    done++;
    if (r.ok) good++;
    try { onProgress(done, list.length, track, r, { good, bad: done - good, swapped }); } catch { /* noop */ }
    return r;
  }, concurrency);
  return { total: list.length, done, good, bad: done - good, swapped };
}

export function clearPrecheckCache() {
  cache.clear();
}
