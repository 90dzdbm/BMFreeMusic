/**
 * coverfill.js — 缺封面曲目的跨源封面补齐
 *
 * 酷我等平台的搜索接口经常不返回封面字段（web_albumpic_short / PICPATH 为空），
 * 或者返回的图床地址已失效。这里按「歌名 + 歌手」去网易云、QQ 曲库找同一首歌的封面补回来，
 * 优先用网易云的封面，其次是 QQ，与分组封面策略一致。
 */

import { SOURCE_IMPL } from '../api/sources.js';
import { similarity, pMap } from './util.js';

const memCache = new Map();   // key -> cover url ('' 表示本次会话没找到，不再重试)
const MAX_CACHE = 1200;

function groupKey(track) {
  const name = String(track.name || '').toLowerCase().replace(/\s+/g, '');
  const artist = String(track.artist || '').split(/[\/、,，;；]/)[0].trim().toLowerCase();
  return `${name}|${artist}`;
}

function pickBestCover(list, name, artist) {
  let best = '';
  let bestScore = 0;
  for (const c of list || []) {
    if (!c?.cover) continue;
    const score = similarity(c.name, name) * 0.65 + similarity(c.artist, artist) * 0.35;
    if (score > bestScore) { bestScore = score; best = c.cover; }
  }
  return bestScore >= 0.65 ? best : '';
}

async function lookupCover(track) {
  const name = track.name || '';
  const a0 = String(track.artist || '').split(/[\/、,，;；]/)[0].trim();
  const query = `${name} ${a0}`.trim();
  for (const src of ['netease', 'qq']) {
    try {
      const list = await SOURCE_IMPL[src]?.search(query, { limit: 6 });
      const cover = pickBestCover(list, name, track.artist || '');
      if (cover) return cover;
    } catch { /* 换下一个源 */ }
  }
  return '';
}

/**
 * 补齐一组曲目里缺失的封面（原地写回 track.cover，并对每个补上的曲目回调 onCover）。
 * 同一个会话内同一首歌只查一次。
 */
export async function backfillCovers(tracks, onCover, { max = 16 } = {}) {
  if (!Array.isArray(tracks) || !tracks.length) return 0;
  const groups = new Map();
  for (const t of tracks) {
    if (!t || t.cover || t.source === 'local' || !t.name) continue;
    const k = groupKey(t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const keys = Array.from(groups.keys()).slice(0, max);
  let filled = 0;

  await pMap(keys, async (k) => {
    let cover = memCache.get(k);
    if (cover === undefined) {
      cover = await lookupCover(groups.get(k)[0]);
      if (memCache.size > MAX_CACHE) memCache.clear();
      memCache.set(k, cover);
    }
    if (!cover) return;
    for (const t of groups.get(k)) {
      if (!t.cover) {
        t.cover = cover;
        filled++;
        try { onCover?.(t, cover); } catch { /* DOM 可能已重建 */ }
      }
    }
  }, 4);

  return filled;
}
