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
import { SOURCE_IMPL, quickAudioCheck, probeDurationMs, classifyDuration, findAlternatives, findBilibiliAlternative } from '../api/sources.js';
import { resolveByAnyEnabledLx, getEnabledLxIds } from '../api/lx.js';
import { markFailed, clearFailed, failInfo } from './playfail.js';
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
 * 预检未通过时的自动换源：
 *   1) 先在同组（同名同歌手合并组）其它平台版本里逐个预检，找到可播的立刻用；
 *   2) 组内都不行（或没有组内版本），跨平台按歌名+歌手+时长匹配候选，逐个预检；
 *   3) 再不行走 B 站全长音频兜底（数字专辑独占 / 付费曲）。
 *
 * 成功时把验证过的播放地址写回 **原 track.extra.preResolved**（4 分钟内 resolveTrack 直接命中，
 * 点开即播、不再重新解析），同时清除原 track 的失败标记；原 track 的行位置、封面、收藏键都不变。
 * 返回 { ok, url, swappedTo, via } 供调用方（如搜索页）决定是否同步切换默认角标。
 */
export async function autoSwapFailedTrack(track, {
  siblings = [],
  totalBudgetMs = 45000,
  signalCheck = () => true,
} = {}) {
  if (!track?.key || track.source === 'local') return { ok: false, reason: '无需换源' };
  if (track.extra?.preResolved?.url && Date.now() - track.extra.preResolved.at < 4 * 60 * 1000) {
    return { ok: true, url: track.extra.preResolved.url, reused: true };
  }

  const deadline = Date.now() + totalBudgetMs;
  const timeLeft = () => deadline - Date.now();
  const stillOk = () => timeLeft() > 3000 && signalCheck();
  const pref = store.settings.prefSources || [];
  const rank = (s) => { const i = pref.indexOf(s); return i >= 0 ? i : pref.length + 5; };

  const commit = (srcTrack, via) => {
    const pr = srcTrack.extra?.preResolved;
    if (!pr?.url) return null;
    track.extra = {
      ...(track.extra || {}),
      preResolved: {
        url: pr.url,
        rawUrl: pr.rawUrl || pr.url,
        viaLx: pr.viaLx || '',
        swappedToKey: srcTrack.key,
        at: Date.now(),
      },
    };
    clearFailed(track);
    const out = { ok: true, reason: '', at: Date.now(), url: pr.url, swapped: true, swappedTo: srcTrack, via };
    cache.set(track.key, out);
    return out;
  };

  // 1) 同组其它平台版本（按偏好排序，全部尝试而不是只试前 3 个；总预算内截止）
  const sibs = [...siblings]
    .filter((t) => t && t.key && t.key !== track.key)
    .sort((a, b) => rank(a.source) - rank(b.source));
  for (const sib of sibs) {
    if (!stillOk()) break;
    const hit = cache.get(sib.key);
    // 已确定失败过的兄弟版本不再重复烧预算；未测过或之前可播的照常查（走缓存）
    if (hit && Date.now() - hit.at < TTL && !hit.ok && !hit.soft) continue;
    const r = await precheckTrack(sib, { force: false });
    if (r.ok) {
      const c = commit(sib, 'sibling');
      if (c) return c;
    }
  }

  // 2) 跨平台同名匹配（findAlternatives 内部已做时长护栏与相似度过滤，并按偏好平台排序）
  if (stillOk()) {
    try {
      const alts = await withTimeout(
        findAlternatives(track),
        Math.min(12000, Math.max(4000, timeLeft() - 8000)),
        '换源搜索超时',
      );
      for (const cand of (alts || []).slice(0, 5)) {
        if (!stillOk()) break;
        const r = await precheckTrack(cand, { force: true });
        if (r.ok) {
          const c = commit(cand, 'platform');
          if (c) return c;
        }
      }
    } catch { /* 继续走 B 站兜底 */ }
  }

  // 3) B 站全长音频兜底（findBilibiliAlternative 内部已判断是否启用 bilibili）
  if (track.source !== 'bilibili' && stillOk()) {
    try {
      const bili = await withTimeout(
        findBilibiliAlternative(track, { limit: 2 }),
        Math.min(10000, Math.max(3500, timeLeft() - 2500)),
        'B站兜底搜索超时',
      );
      for (const cand of (bili || []).slice(0, 2)) {
        if (!stillOk()) break;
        const r = await precheckTrack(cand, { force: true });
        if (r.ok) {
          const c = commit(cand, 'bilibili');
          if (c) return c;
        }
      }
    } catch { /* 放弃换源 */ }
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
  swap = false,
  shouldContinue = () => true,
  onProgress = () => {},
} = {}) {
  const list = (tracks || []).filter(Boolean);
  let done = 0;
  let good = 0;
  let swapped = 0;
  await pMap(list, async (track) => {
    if (!shouldContinue()) return;
    let r = await precheckTrack(track, { force });
    if (!r.ok && swap && shouldContinue()) {
      const s = await autoSwapFailedTrack(track, { signalCheck: shouldContinue });
      if (s.ok) { r = s; swapped++; }
    }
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
