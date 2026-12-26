/**
 * precheck.js — 搜索结果可播放性预检
 *
 * 搜索结果出来后，在后台对每首歌的默认播放版本（组内 primary）做一次轻量探测：
 *   1. 原平台接口取链（6.5 秒超时）
 *   2. 失败则立刻走已启用的洛雪音源链路（酷我车机 / 曲库匹配 / 星海 / 遇风）
 *   3. 对拿到的地址拉 2 个字节确认是音频（quickAudioCheck 会立即断开响应体，不下整首），
 *      并用离屏 audio 探测真实时长，剔除「30 秒试听片段」。
 *
 * 结果写入 playfail（驱动行上的「无法播放」徽标与「隐藏无法播放」过滤），
 * 同时在内存缓存 5 分钟，避免切换筛选/隐藏开关时重复打上游。
 * 注意：预检只走快速链路，没预检到的歌用户仍可点击，点击时会走完整深度换源（含聚合站）。
 */

import { store } from './store.js';
import { SOURCE_IMPL, quickAudioCheck, probeDurationMs, classifyDuration } from '../api/sources.js';
import { resolveByAnyEnabledLx, getEnabledLxIds } from '../api/lx.js';
import { markFailed, clearFailed } from './playfail.js';
import { pMap } from './util.js';

const cache = new Map(); // key -> { ok, reason, at, url }
const TTL = 5 * 60 * 1000;

function withTimeout(promise, ms, msg) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => { t = setTimeout(() => rej(new Error(msg)), ms); }),
  ]).finally(() => clearTimeout(t));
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
        preResolved: { url: r.url, rawUrl: r.url, viaLx: r.viaLx || '', at: r.at || Date.now() },
      };
    }
  } else {
    if (track.extra) delete track.extra.preResolved;
    markFailed(track, r.reason || '预检未通过', { soft: !!r.soft });
  }
}

async function checkUrl(url, expectedMs, timeoutMs = 4500) {
  if (!url) return { ok: false, reason: '没有返回播放地址' };
  if (!(await quickAudioCheck(url, Math.min(timeoutMs, 5000)))) {
    return { ok: false, reason: '预检：返回地址不是有效音频' };
  }
  const actualMs = await probeDurationMs(url, timeoutMs);
  const v = classifyDuration(actualMs, expectedMs);
  if (!v.ok) return { ok: false, reason: `预检：${v.reason}` };
  return { ok: true, url, actualDuration: actualMs };
}

export async function precheckTrack(track, { force = false } = {}) {
  if (!track?.key || track.source === 'local') return { ok: true, skipped: true };
  if (!force) {
    const hit = cache.get(track.key);
    if (hit && Date.now() - hit.at < TTL) {
      applyToBadge(track, hit);
      return hit;
    }
  }

  const q = store.settings.quality || 'standard';
  const impl = SOURCE_IMPL[track.source];
  let reason = '预检未找到可播放地址';
  // 不确定（超时 / 洛雪链路没轮完 / 网络异常）→ 只标记不隐藏，避免把洛雪能播的歌藏掉
  let soft = false;

  if (impl?.resolve) {
    try {
      const direct = await withTimeout(
        impl.resolve(track, { quality: q }),
        6500,
        '原源解析超时',
      );
      const r = await checkUrl(direct?.url, track.duration, 4000);
      if (r.ok) {
        const out = { ok: true, reason: '', at: Date.now(), url: r.url };
        cache.set(track.key, out);
        applyToBadge(track, out);
        return out;
      }
      reason = r.reason;
    } catch (e) {
      reason = `预检：${e?.message || '原源解析失败'}`;
      soft = isUncertainReason(e?.message);
    }
  }

  // 原源失败：走已启用的洛雪音源链路（kuwo 车机、曲库匹配、星海、遇风）
  const lxIds = getEnabledLxIds(store.settings);
  if (lxIds.length) {
    try {
      const lx = await withTimeout(
        resolveByAnyEnabledLx(track, lxIds, { quality: q }),
        // 洛雪链路自己带 22 秒总预算（多条源串行尝试），这里必须给足，
        // 否则窗口比链路预算还短，链没跑完就被判成「播不了」。
        24000,
        '洛雪链路预检超时',
      );
      if (lx?.url) {
        // 酷我车机签名接口本身已校验 duration>=25s；匹配换源已按曲长 ±12s 对齐
        const isCar = lx.via === 'kw-car' || lx.via === 'kw-car-hq' || lx.via === 'kw-match';
        const r = await checkUrl(lx.url, track.duration, isCar ? 3500 : 4500);
        if (r.ok) {
          const out = { ok: true, reason: '', at: Date.now(), url: r.url, viaLx: lx.lxName };
          cache.set(track.key, out);
          applyToBadge(track, out);
          return out;
        }
        reason = r.reason;
      }
    } catch (e) {
      reason = reason && reason.startsWith('预检：')
        ? reason
        : `预检：洛雪备用链路也不可用（${e?.message || '超时'}）`;
      // 洛雪链路报错/超时一律算不确定：它可能只是没轮完
      soft = true;
    }
  }

  const out = { ok: false, reason, at: Date.now(), soft };
  cache.set(track.key, out);
  applyToBadge(track, out);
  return out;
}

/**
 * 批量预检（并发 4，带取消回调与进度回调）。
 * onProgress(done, total, track, result) 每完成一首调用一次。
 */
export async function precheckBatch(tracks, {
  concurrency = 4,
  force = false,
  shouldContinue = () => true,
  onProgress = () => {},
} = {}) {
  const list = (tracks || []).filter(Boolean);
  let done = 0;
  let good = 0;
  await pMap(list, async (track) => {
    if (!shouldContinue()) return;
    const r = await precheckTrack(track, { force });
    done++;
    if (r.ok) good++;
    try { onProgress(done, list.length, track, r, { good, bad: done - good }); } catch { /* noop */ }
    return r;
  }, concurrency);
  return { total: list.length, done, good, bad: done - good };
}

export function clearPrecheckCache() {
  cache.clear();
}
