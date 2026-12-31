import { matchesSourceTrack, matchingDuration } from '../core/source-match.js';
import { playbackSource, playbackSourceKey, samePlaybackSource } from '../core/player/source-memory.js';
/**
 * sources.js — 各音乐平台的适配层
 *
 * 统一 Track 模型：
 * {
 *   key:      "netease:123456"      唯一键
 *   id:       "123456"              平台内 id / hash / songmid
 *   source:   "netease"
 *   name:     "歌名"
 *   artist:   "歌手 A / 歌手 B"
 *   album:    "专辑名"
 *   duration: 213000                毫秒
 *   cover:    "https://..."         封面（可能为空）
 *   extra:    { ... }               平台私有字段
 * }
 */

import { proxyJSON, proxyFetch, streamUrl, imgUrl, looseJSON, localAPI } from './gateway.js';
import { store, SOURCES, AGG_SOURCE_KEYS } from '../core/store.js';
import { similarity, normalize, pMap, stripHTML } from '../core/util.js';
import { createSharedRequests } from '../core/shared-requests.js';
import { cachedLyric, cacheLyric, lyricCacheGeneration } from '../core/lyrics/cache.js';
import { isPrivateTrack, resolvePrivateTrack } from '../platform/private-library.js';
import { baseName, toSimplified } from '../core/ranking.js';
import { isWindowsDesktop, WIN_UNSUPPORTED_SOURCE_KEYS } from '../platform/detect.js';
import { kuwoCarUrl, resolveByAnyEnabledLx, resolveByLx, getEnabledLxIds } from './lx.js';

/* ==========================================================================
   工具
   ========================================================================== */

export function makeTrack(source, data) {
  const t = {
    key: `${source}:${data.id}`,
    id: String(data.id),
    source,
    name: data.name || '未知曲目',
    artist: data.artist || '未知歌手',
    album: data.album || '',
    duration: Number(data.duration) || 0,
    cover: data.cover || '',
    extra: data.extra || {},
  };
  return t;
}

function artistsOf(arr) {
  if (!Array.isArray(arr)) return String(arr || '');
  return arr.map((a) => a?.name || a).filter(Boolean).join(' / ');
}

function md5Like(seed) {
  // 酷狗只要一个稳定的 32 位十六进制串
  let h1 = 0x811c9dc5;
  let h2 = 0xc2b2ae35;
  for (let i = 0; i < seed.length; i++) {
    h1 = (h1 ^ seed.charCodeAt(i)) * 16777619 >>> 0;
    h2 = (h2 + seed.charCodeAt(i) * (i + 7)) >>> 0;
  }
  const part = (n) => n.toString(16).padStart(8, '0');
  return part(h1) + part(h2) + part((h1 ^ h2) >>> 0) + part((h1 + h2) >>> 0);
}

const UUID = (() => {
  try { return crypto.randomUUID().replace(/-/g, ''); } catch { return md5Like(String(Date.now())); }
})();

/* ==========================================================================
   1. 网易云音乐
   ========================================================================== */
const NETEASE_REF = 'https://music.163.com/';
const NETEASE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

function neCookie() {
  const acc = store.getAccount('netease');
  const base = 'appver=2.0.2; os=pc; osver=Microsoft-Windows-10; deviceId=bmfm';
  return acc?.cookie ? `${base}; ${acc.cookie}` : base;
}

function neTrack(s) {
  const al = s.al || s.album || {};
  const ar = s.ar || s.artists || [];
  return makeTrack('netease', {
    id: s.id,
    name: s.name,
    artist: artistsOf(ar),
    album: al.name || '',
    duration: s.dt || s.duration || 0,
    cover: al.picUrl || s.picUrl || '',
    extra: { fee: s.fee, mv: s.mv },
  });
}

export const netease = {
  async search(kw, { limit = 30, page = 1, signal } = {}) {
    const offset = (page - 1) * limit;
    const body = `s=${encodeURIComponent(kw)}&type=1&limit=${limit}&offset=${offset}&total=true`;
    const data = await proxyJSON('https://music.163.com/api/cloudsearch/pc', {
      signal,
      method: 'POST',
      body,
      referer: NETEASE_REF,
      cookie: neCookie(),
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': NETEASE_UA },
    });
    const songs = data?.result?.songs || [];
    return songs.map(neTrack);
  },

  async playlist(id) {
    const data = await proxyJSON(`https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(id)}&n=1000&s=8`, {
      referer: NETEASE_REF,
      cookie: neCookie(),
      headers: { 'user-agent': NETEASE_UA },
    });
    const pl = data?.playlist;
    if (!pl) throw new Error('歌单不存在或不可访问');
    let tracks = (pl.tracks || []).map(neTrack);

    // v6 接口有时只返回前若干首，用 trackIds 补齐
    const ids = (pl.trackIds || []).map((x) => x.id);
    if (ids.length > tracks.length) {
      const have = new Set(tracks.map((t) => t.id));
      const missing = ids.filter((x) => !have.has(String(x)));
      const chunks = [];
      for (let i = 0; i < missing.length; i += 400) chunks.push(missing.slice(i, i + 400));
      const details = await pMap(chunks, (chunk) =>
        proxyJSON(`https://music.163.com/api/song/detail?ids=[${chunk.join(',')}]`, {
          referer: NETEASE_REF, cookie: neCookie(), headers: { 'user-agent': NETEASE_UA },
        }), 3);
      for (const d of details) {
        (d?.songs || []).forEach((s) => tracks.push(neTrack(s)));
      }
      // 保持原顺序
      const map = new Map(tracks.map((t) => [t.id, t]));
      tracks = ids.map((x) => map.get(String(x))).filter(Boolean);
    }

    return {
      id: String(pl.id),
      source: 'netease',
      name: pl.name,
      desc: pl.description || '',
      cover: pl.coverImgUrl || '',
      creator: pl.creator?.nickname || '',
      trackCount: pl.trackCount || tracks.length,
      tracks,
    };
  },

  async resolve(track, { quality = 'standard', signal } = {}) {
    const levelMap = { standard: 'standard', higher: 'higher', exhigh: 'exhigh', lossless: 'lossless' };
    const level = levelMap[quality] || 'standard';
    try {
      const data = await proxyJSON(
        `https://music.163.com/api/song/enhance/player/url/v1?ids=[${track.id}]&level=${level}&encodeType=flac`,
        {
          signal,
          method: 'POST',
          body: `ids=[${track.id}]&level=${level}&encodeType=flac`,
          referer: NETEASE_REF,
          cookie: neCookie(),
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': NETEASE_UA },
        },
      );
      const url = data?.data?.[0]?.url;
      if (url) return { url: streamUrl(url, 'https://music.163.com/'), rawUrl: url };
    } catch { /* 走外链兜底 */ }

    // 青桔解析（第三方，用网易 id 换直链）：enhance 拿不到时先试它，能拿到完整音频
    try {
      const qj = await proxyJSON('https://metings.qjqq.cn/Song_V1', {
        signal,
        method: 'POST',
        body: `url=${encodeURIComponent(track.id)}&level=${level === 'standard' ? 'exhigh' : level}&type=json`,
        referer: 'https://metings.qjqq.cn/',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': NETEASE_UA },
      });
      const qjUrl = qj?.data?.url || qj?.url || (typeof qj?.data === 'string' ? qj.data : '');
      if (typeof qjUrl === 'string' && /^https?:\/\//.test(qjUrl)) {
        return { url: streamUrl(qjUrl, 'https://music.163.com/'), rawUrl: qjUrl };
      }
    } catch { /* 继续走外链兜底 */ }

    const fallback = `https://music.163.com/song/media/outer/url?id=${track.id}.mp3`;
    // outer url 对下架/付费曲目会返回一个 HTML 提示页，必须探测 content-type
    try {
      const probe = await proxyFetch(fallback, {
        referer: NETEASE_REF,
        headers: { 'user-agent': NETEASE_UA, range: 'bytes=0-1' },
        timeout: 8000,
      });
      if (!/audio|octet-stream|mpegurl/i.test(probe.contentType)) {
        throw new Error('该曲目在网易云需要会员或已下架');
      }
    } catch (e) {
      throw new Error(e.message.includes('会员') ? e.message : '网易云未返回可用音频');
    }
    return { url: streamUrl(fallback, NETEASE_REF), rawUrl: fallback };
  },

  async lyric(track) {
    const data = await proxyJSON(`https://music.163.com/api/song/lyric?id=${track.id}&lv=1&kv=1&tv=-1`, {
      referer: NETEASE_REF, cookie: neCookie(), headers: { 'user-agent': NETEASE_UA },
    });
    return { lrc: data?.lrc?.lyric || '', tlyric: data?.tlyric?.lyric || '' };
  },

  /** 首页榜单 */
  async toplist(id) {
    return this.playlist(id);
  },
};

/* ==========================================================================
   2. QQ 音乐
   ========================================================================== */
const QQ_REF = 'https://y.qq.com/';
const QQ_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

function qqCover(albummid) {
  if (!albummid) return '';
  return `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albummid}.jpg`;
}

function qqTrack(s) {
  const id = s.songmid || s.mid || s.id;
  return makeTrack('qq', {
    id,
    name: s.songname || s.name || s.title,
    artist: artistsOf(s.singer),
    album: s.albumname || s.album?.name || '',
    duration: (s.interval || 0) * 1000,
    cover: qqCover(s.albummid || s.album?.mid),
    extra: { songmid: id, albummid: s.albummid || s.album?.mid },
  });
}

function qqCookie() {
  const acc = store.getAccount('qq');
  return acc?.cookie || 'uin=; qqmusic_key=';
}

export const qq = {
  async search(kw, { limit = 30, page = 1, signal } = {}) {
    // u.y.qq.com 的 musicu.fcg 在无登录态时经常返回空列表；
    // search_for_qq_cp 是手机 QQ 的搜索接口，匿名也能稳定出结果（返回字段为 songmid/songname/singer/interval）。
    const params = new URLSearchParams({
      g_tk: '5381', uin: '123456', format: 'json', inCharset: 'utf-8', outCharset: 'utf-8',
      notice: '0', platform: 'h5', needNewCode: '1', w: kw, zhidaqu: '1', catZhida: '1',
      t: '0', flag: '1', ie: 'utf-8', sem: '1', aggr: '0',
      perpage: String(limit), n: String(limit), p: String(page), remoteplace: 'txt.mqq.all',
    });
    const url = `https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?${params.toString()}`;
    const data = await proxyJSON(url, { signal, referer: QQ_REF, cookie: qqCookie(), headers: { 'user-agent': QQ_UA } });
    const list = data?.data?.song?.list || [];
    return list.map(qqTrack).filter((t) => t.id);
  },

  async playlist(id) {
    const url = 'https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?' + new URLSearchParams({
      type: 1, json: 1, utf8: 1, onlysong: 0, disstid: id, format: 'json',
      g_tk: 5381, loginUin: 0, hostUin: 0, inCharset: 'utf8', outCharset: 'utf-8',
      notice: 0, platform: 'yqq.json', needNewCode: 0,
    }).toString();
    const data = await proxyJSON(url, { referer: QQ_REF, cookie: qqCookie(), headers: { 'user-agent': QQ_UA } });
    const cd = data?.cdlist?.[0];
    if (!cd) throw new Error('歌单不存在或需要登录');
    const tracks = (cd.songlist || []).map(qqTrack);
    return {
      id: String(id),
      source: 'qq',
      name: cd.dissname || cd.dissname_zh || 'QQ 歌单',
      desc: cd.desc || '',
      cover: cd.logo || '',
      creator: cd.nickname || '',
      trackCount: tracks.length,
      tracks,
    };
  },

  async resolve(track, { signal } = {}) {
    const mid = track.extra?.songmid || track.id;
    const payload = {
      req_0: {
        module: 'vkey.GetVkeyServer',
        method: 'CgiGetVkey',
        param: {
          guid: UUID,
          songmid: [mid],
          songtype: [0],
          uin: '0',
          loginflag: 1,
          platform: '20',
        },
      },
      comm: { uin: 0, format: 'json', ct: 24, cv: 0 },
    };
    const url = `https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&data=${encodeURIComponent(JSON.stringify(payload))}`;
    const data = await proxyJSON(url, { signal, referer: QQ_REF, cookie: qqCookie(), headers: { 'user-agent': QQ_UA } });
    const info = data?.req_0?.data?.midurlinfo?.[0];
    const purl = info?.purl;
    if (!purl) throw new Error('QQ 音乐未返回播放地址（付费或版权受限曲目）');
    const sip = data?.req_0?.data?.sip?.[0] || 'https://ws.stream.qqmusic.qq.com/';
    const raw = sip.replace(/\/$/, '') + '/' + purl.replace(/^\//, '');
    return { url: streamUrl(raw, 'https://y.qq.com/'), rawUrl: raw };
  },

  async lyric(track) {
    const mid = track.extra?.songmid || track.id;
    const url = `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${mid}&format=json&nobase64=1&g_tk=5381`;
    const data = await proxyJSON(url, { referer: QQ_REF, cookie: qqCookie(), headers: { 'user-agent': QQ_UA } });
    const unesc = (s) => String(s || '').replace(/&#(\d+);|&quot;|&amp;|&lt;|&gt;/g, (m, code) => {
      if (code) return String.fromCharCode(Number(code));
      return { '&quot;': '"', '&amp;': '&', '&lt;': '<', '&gt;': '>' }[m] || m;
    });
    return { lrc: unesc(data?.lyric), tlyric: unesc(data?.trans) };
  },
};

/* ==========================================================================
   3. 酷狗音乐
   ========================================================================== */
const KG_REF = 'https://www.kugou.com/';
const KG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

function kgTrack(s) {
  const name = s.songname || s.filename?.replace(/\.\w+$/, '') || '未知曲目';
  return makeTrack('kugou', {
    id: s.hash || s.HASH || s.audio_id,
    name,
    artist: s.singername || s.author_name || '',
    album: s.album_name || '',
    duration: (Number(s.duration) || 0) * 1000,
    cover: s.album_id ? `https://imge.kugou.com/stdmusic/240/${s.album_id}.jpg` : '',
    extra: { hash: s.hash || s.HASH, albumId: s.album_id, albumAudioId: s.album_audio_id },
  });
}

export const kugou = {
  async search(kw, { limit = 30, page = 1, signal } = {}) {
    // mobilecdn.kugou.com 的 HTTPS 端点在部分网络下握手失败，统一走 HTTP
    const url = `http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(kw)}&page=${page}&pagesize=${limit}&showtype=1`;
    const data = await proxyJSON(url, { signal, referer: KG_REF, headers: { 'user-agent': KG_UA } });
    const info = data?.data?.info || [];
    return info.map(kgTrack).filter((t) => t.id);
  },

  async playlist(id) {
    const url = `http://mobilecdn.kugou.com/api/v3/special/song?specialid=${id}&page=1&pagesize=200&version=9108&plat=0&area_code=1`;
    const data = await proxyJSON(url, { referer: KG_REF, headers: { 'user-agent': KG_UA } });
    const info = data?.data?.info || [];
    const tracks = info.map(kgTrack).filter((t) => t.id);
    return {
      id: String(id),
      source: 'kugou',
      name: `酷狗歌单 ${id}`,
      desc: '',
      cover: tracks[0]?.cover || '',
      creator: '',
      trackCount: tracks.length,
      tracks,
    };
  },

  async resolve(track, { signal } = {}) {
    const hash = track.extra?.hash || track.id;
    // 移动端接口无需 cookie，且比 www.kugou.com/yy/index.php 稳定得多
    const data = await proxyJSON(`https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=${hash}`, {
      signal,
      referer: 'https://m.kugou.com/',
      headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' },
    });
    const play = data?.url || (Array.isArray(data?.backup_url) ? data.backup_url[0] : data?.backup_url);
    if (!play) {
      const priv = data?.privilege || data?.sqprivilege;
      throw new Error(priv ? '酷狗该曲目需要 VIP 或已下架' : '酷狗未返回播放地址');
    }
    const cover = data?.imgUrl ? String(data.imgUrl).replace('{size}', '240') : '';
    return { url: streamUrl(play, 'https://www.kugou.com/'), rawUrl: play, cover };
  },

  async lyric(track) {
    const hash = track.extra?.hash || track.id;
    try {
      const search = await proxyJSON(
        `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration=&hash=${hash}`,
        { referer: KG_REF, headers: { 'user-agent': KG_UA } },
      );
      const cand = search?.candidates?.[0];
      if (!cand) return { lrc: '', tlyric: '' };
      const dl = await proxyJSON(
        `https://lyrics.kugou.com/download?ver=1&client=pc&id=${cand.id}&accesskey=${cand.accesskey}&fmt=lrc&charset=utf8`,
        { referer: KG_REF, headers: { 'user-agent': KG_UA } },
      );
      const lrc = dl?.content ? decodeURIComponent(escape(atob(dl.content))) : '';
      return { lrc, tlyric: '' };
    } catch {
      return { lrc: '', tlyric: '' };
    }
  },
};

/* ==========================================================================
   4. 酷我音乐
   ========================================================================== */
const KW_REF = 'https://www.kuwo.cn/';
const KW_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';

function kwTrack(s) {
  const ridRaw = s.MUSICRID || s.rid || '';
  const rid = String(ridRaw).replace(/^MUSIC_/, '');
  const rawCover = s.web_albumpic_short || s.PICPATH || s.albumpic || s.pic || '';
  const cover = /^https?:\/\//i.test(rawCover)
    ? rawCover
    : (rawCover ? `https://img1.kuwo.cn/star/albumcover/${rawCover}` : '');
  const albumId = s.ALBUMID || s.albumid || s.albumId || 0;
  return makeTrack('kuwo', {
    id: rid,
    name: (s.SONGNAME || s.name || '').replace(/&nbsp;/g, ' '),
    artist: (s.ARTIST || s.artist || '').replace(/&nbsp;/g, ' '),
    album: (s.ALBUM || s.album || '').replace(/&nbsp;/g, ' '),
    duration: (Number(s.DURATION) || 0) * 1000,
    cover,
    extra: { rid, albumId },
  });
}

export const kuwo = {
  async search(kw, { limit = 30, page = 1, signal } = {}) {
    const url = `http://search.kuwo.cn/r.s?all=${encodeURIComponent(kw)}&ft=music&itemset=web_2013&client=kt&pn=${page - 1}&rn=${limit}&rformat=json&encoding=utf8`;
    const r = await proxyFetch(url, { signal, referer: KW_REF, headers: { 'user-agent': KW_UA } });
    const data = looseJSON(r.text);
    const list = data?.abslist || [];
    return list.map(kwTrack).filter((t) => t.id);
  },

  async playlist(id) {
    const url = `http://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=${id}&pn=0&rn=200&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1&vipver=MUSIC_9.0.3.0_W1&newver=1`;
    const r = await proxyFetch(url, { referer: KW_REF, headers: { 'user-agent': KW_UA } });
    const data = looseJSON(r.text);
    const list = data?.musiclist || data?.abslist || [];
    const tracks = list.map(kwTrack).filter((t) => t.id);
    return {
      id: String(id),
      source: 'kuwo',
      name: data?.title || `酷我歌单 ${id}`,
      desc: data?.info || '',
      cover: data?.pic || tracks[0]?.cover || '',
      creator: data?.uname || '',
      trackCount: tracks.length,
      tracks,
    };
  },

  async resolve(track, { signal } = {}) {
    const rid = track.extra?.rid || track.id;
    // 优先走酷我车机签名接口（速度快、返回完整版 128k/320k，且自带时长校验过滤提示音）
    const q = store.settings.quality;
    const brs = (q === 'exhigh' || q === 'lossless' || q === 'higher') ? ['320kmp3', '128kmp3'] : ['128kmp3'];
    for (const br of brs) {
      if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
      try {
        const res = await kuwoCarUrl(rid, br);
        if (res?.url) return res;
      } catch { /* 换下一档 */ }
    }
    // 最后兜底：旧 anti.s 接口（部分曲目只给片段，交由上层时长检测判断）
    const url = `https://antiserver.kuwo.cn/anti.s?type=convert_url&format=mp3&response=url&rid=MUSIC_${rid}`;
    const r = await proxyFetch(url, { signal, referer: KW_REF, headers: { 'user-agent': KW_UA } });
    const play = (r.text || '').trim();
    if (!play.startsWith('http')) throw new Error('酷我未返回可用播放地址');
    return { url: streamUrl(play, KW_REF), rawUrl: play };
  },

  async lyric(track) {
    try {
      const rid = track.extra?.rid || track.id;
      const url = `https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${rid}`;
      const data = await proxyJSON(url, { referer: 'https://m.kuwo.cn/', headers: { 'user-agent': KW_UA } });
      const lrclist = data?.data?.lrclist || [];
      const lrc = lrclist
        .map((l) => `[${String(Math.floor(l.time / 60)).padStart(2, '0')}:${String(Math.floor(l.time % 60)).padStart(2, '0')}.${String(Math.round((l.time % 1) * 100)).padStart(2, '0')}]${l.lineLyric}`)
        .join('\n');
      return { lrc, tlyric: '' };
    } catch {
      return { lrc: '', tlyric: '' };
    }
  },
};

/* ==========================================================================
   5. 咪咕音乐（以搜索为主）
   ========================================================================== */
const MG_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1';

/** 咪咕的封面在 imgItems 里（按尺寸类型排），没有 img1/img2 字段 */
function miguCover(s) {
  const items = s.imgItems || [];
  const pick =
    items.find((i) => i.imgSizeType === '03') ||
    items.find((i) => i.imgSizeType === '02') ||
    items[0];
  return pick?.img || s.img3 || s.img2 || s.img1 || s.albumImg || '';
}

export const migu = {
  async search(kw, { limit = 30, page = 1, signal } = {}) {
    const sw = encodeURIComponent('{"song":1,"album":0,"singer":0,"tag":0,"playlist":0}');
    // channel 参数缺失时接口会返回空结果，必须带上
    const url = `https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?isCorrect=1&text=${encodeURIComponent(kw)}&pageNo=${page}&pageSize=${limit}&channel=014000D&searchSwitch=${sw}`;
    const data = await proxyJSON(url, {
      signal,
      referer: 'https://music.migu.cn/',
      headers: { 'user-agent': MG_UA, channel: '014000D' },
    });
    const list = data?.songResultData?.result || data?.songResultData?.resultList || [];
    return list.map((s) => makeTrack('migu', {
      id: s.id || s.copyrightId,
      name: s.name || s.songName,
      artist: artistsOf((s.singers || s.singerList || []).map((x) => ({ name: x.name }))),
      album: s.albums?.[0]?.name || s.albumName || '',
      duration: (() => { const d = Number(s.duration || s.length) || 0; return d > 0 && d < 1000 ? d * 1000 : d; })(),
      cover: miguCover(s),
      extra: { copyrightId: s.copyrightId, contentId: s.contentId, lrcUrl: s.lyricUrl || '' },
    })).filter((t) => t.id);
  },

  async playlist(id) {
    const url = `https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/query_playlist_detail.do?playlistId=${id}`;
    const data = await proxyJSON(url, { referer: 'https://music.migu.cn/', headers: { 'user-agent': MG_UA } });
    const list = data?.data?.songList || [];
    const tracks = list.map((s) => makeTrack('migu', {
      id: s.copyrightId || s.id,
      name: s.songName || s.name,
      artist: artistsOf(s.singerList?.map((x) => ({ name: x.name }))),
      album: s.albumName || '',
      duration: Number(s.duration) || 0,
      cover: miguCover(s),
      extra: { copyrightId: s.copyrightId, contentId: s.contentId, lrcUrl: s.lyricUrl || '' },
    })).filter((t) => t.id);
    return {
      id: String(id), source: 'migu',
      name: data?.data?.playListName || `咪咕歌单 ${id}`,
      desc: data?.data?.summary || '',
      cover: data?.data?.img3 || tracks[0]?.cover || '',
      creator: '', trackCount: tracks.length, tracks,
    };
  },

  async resolve(track, { signal } = {}) {
    const copyrightId = track.extra?.copyrightId || '';
    const contentId = track.extra?.contentId || track.id || '';
    if (!copyrightId || !contentId) throw new Error('咪咕曲目缺少版权信息');
    // MIGUM3.0 的 listen 接口匿名即可拿到 PQ/LQ/HQ/SQ 的试听或完整地址，逐个音质降级尝试
    for (const tf of ['SQ', 'HQ', 'PQ', 'LQ']) {
      if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
      try {
        const url = 'https://app.c.nf.migu.cn/MIGUM3.0/strategy/pc/listen/v1.0?scene=&netType=01&resourceType=2'
          + `&copyrightId=${encodeURIComponent(copyrightId)}&contentId=${encodeURIComponent(contentId)}&toneFlag=${tf}`;
        const data = await proxyJSON(url, {
          signal,
          referer: 'https://music.migu.cn/',
          headers: { 'user-agent': MG_UA, channel: '0146951', uid: '1234' },
        });
        const raw = String(data?.data?.url || data?.data?.playUrl || '').replace(/\+/g, '%2B');
        if (raw) {
          return {
            url: streamUrl(raw, 'https://music.migu.cn/'),
            rawUrl: raw,
            cover: miguCover(data?.data || {}) || undefined,
            lrcUrl: data?.data?.lrcUrl || '',
          };
        }
      } catch { /* 换下一个音质 */ }
    }
    throw new Error('咪咕未返回可用播放地址（可能需要会员或已下架）');
  },

  async lyric(track) {
    let lrcUrl = track.extra?.lrcUrl || '';
    if (!lrcUrl && track.extra?.copyrightId && track.extra?.contentId) {
      try {
        const url = 'https://app.c.nf.migu.cn/MIGUM3.0/strategy/pc/listen/v1.0?scene=&netType=01&resourceType=2'
          + `&copyrightId=${encodeURIComponent(track.extra.copyrightId)}&contentId=${encodeURIComponent(track.extra.contentId)}&toneFlag=HQ`;
        const data = await proxyJSON(url, {
          referer: 'https://music.migu.cn/',
          headers: { 'user-agent': MG_UA, channel: '0146951', uid: '1234' },
        });
        lrcUrl = data?.data?.lrcUrl || '';
      } catch { /* 没有歌词就交给全局兜底 */ }
    }
    if (!lrcUrl) return { lrc: '', tlyric: '' };
    try {
      const r = await proxyFetch(lrcUrl.replace(/^\/\//, 'https://'), {
        referer: 'https://music.migu.cn/', headers: { 'user-agent': MG_UA },
      });
      return { lrc: r.text || '', tlyric: '' };
    } catch {
      return { lrc: '', tlyric: '' };
    }
  },
};

/* ==========================================================================
   6. 哔哩哔哩（实验性）
   ========================================================================== */
const BILI_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';
const BILI_COOKIE = () => {
  const acc = store.getAccount('bilibili');
  return acc?.cookie || `buvid3=${UUID}-infoc`;
};

/** 标题里的后缀噪音：Hi-Res / 无损音质 / 4K / MV 等（仅清洗展示与匹配，不动实际流） */
const BILI_TAIL_NOISE_RE = /(?:[\s\-_—–·丨|,，]*)(?:hi-?res|hires|超强音质|超強音質|无损音质|無損音質|无损|無損|高音质|高音質|音质|音質|母带|母帶|臻品|flac|wav|ape|mp3|4k|8k|1080p|60帧|超清|高清|官方mv|mv|music\s*video|完整版|原版|音频|音頻|视频|視頻|字幕版|歌词版|歌詞版|纯享版|純享版|珍藏版)[!！\s]*$/i;

function cleanBiliTail(s) {
  let out = String(s || '').replace(/^[【\[「『\s]+|[】\]」』\s]+$/g, '').trim();
  let prev = '';
  while (out && out !== prev) {
    prev = out;
    out = out.replace(BILI_TAIL_NOISE_RE, '').trim();
  }
  return out.replace(/^[—–\-|丨\s]+|[—–\-|丨\s]+$/g, '').trim();
}

/** 不适合当「原曲完整版」自动兜底的视频类型（鼓谱/伴奏/翻唱/教学等） */
const BILI_BAD_VIDEO_RE = /翻唱|翻自|cover|伴奏|鼓谱|吉他谱|钢琴谱|简谱|扒谱|曲谱|总谱|教学|教程|反应|reaction|纯音乐|鋼琴|钢琴版|吉他版|古筝|唢呐|笛子|小提琴|卡拉\s*ok|instrumental|纯享无人声/i;

/**
 * 从 B 站视频标题里解析出干净的歌名与歌手：
 *   「万能青年旅店《采石》Hi-res超强音质！」 → { name:'采石', artist:'万能青年旅店' }
 *   「《采石》Hi-Res 无损音质」              → { name:'采石', artist:''（未识别） }
 */
export function cleanBiliVideoTitle(rawTitle, author = '') {
  const t = toSimplified(stripHTML(rawTitle || '')).replace(/\s+/g, ' ').trim();
  const bad = BILI_BAD_VIDEO_RE.test(t);
  const au = String(author || '').trim();
  const isNoiseOnly = (s) => !cleanBiliTail(s);

  // 1) 书名号《歌名》
  const m = t.match(/《([^》]{1,60})》/);
  if (m) {
    const name = cleanBiliTail(m[1]) || m[1].trim();
    const before = cleanBiliTail(t.slice(0, m.index).replace(/[【\[「『][^\]】」』]{0,20}[\]】」』]/g, ''));
    const after = cleanBiliTail(t.slice(m.index + m[0].length));
    if (before && before.length <= 24 && !isNoiseOnly(before)) {
      return { name, artist: before, bad };
    }
    if (after && after.length <= 24 && !isNoiseOnly(after)) {
      return { name, artist: after, bad };
    }
    return { name, artist: au || '未知歌手', bad, artistUnknown: true };
  }

  // 2) 去掉非歌名性质的【标签】/（音质标签）后按分隔符切段
  const stripped = t
    .replace(/【[^】]*(?:hi-?res|音质|无损|4k|mv|完整|推荐|音乐|分享)[^】]*】/gi, ' ')
    .replace(/[\(（\[【][^\)）\]】]*(?:hi-?res|音质|无损|flac|4k|1080p|mv|字幕|歌词)[^\)）\]】]*[\)）\]】]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const segs = stripped.split(/\s+[-–—]\s+|\s*[|丨]\s*/).map(cleanBiliTail).filter(Boolean);
  if (segs.length >= 2) {
    let artist = segs[0];
    let name = segs[1];
    if (au) {
      if (similarity(segs[0], au) > 0.5) { artist = segs[0]; name = segs[1]; }
      else if (similarity(segs[1], au) > 0.5) { artist = segs[1]; name = segs[0]; }
    }
    if (artist.length > 24) { name = segs[0]; artist = segs[1]; }
    return { name, artist: artist || au || '未知歌手', bad, artistUnknown: !artist };
  }

  const name = segs[0] || cleanBiliTail(stripped) || t;
  return { name: name.slice(0, 60), artist: au || '未知歌手', bad, artistUnknown: true };
}

function biliTrack(v) {
  const title = stripHTML(v.title || '');
  const c = cleanBiliVideoTitle(title, v.author || '');
  const durMs = typeof v.duration === 'string'
    ? v.duration.split(':').reduce((acc, x) => acc * 60 + Number(x), 0) * 1000
    : Number(v.duration) * 1000;
  return makeTrack('bilibili', {
    id: v.bvid,
    name: c.name || title,
    artist: c.artist || v.author || 'B站 UP 主',
    album: '哔哩哔哩',
    duration: durMs,
    cover: v.pic ? (v.pic.startsWith('//') ? `https:${v.pic}` : v.pic) : '',
    extra: {
      bvid: v.bvid,
      aid: v.aid,
      rawTitle: title,
      uploader: v.author || '',
      play: Number(v.play) || 0,
      artistUnknown: !!c.artistUnknown,
      biliBad: !!c.bad,
    },
  });
}

export const bilibili = {
  async search(kw, { limit = 30, page = 1, signal } = {}) {
    const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(kw)}&page=${page}&page_size=${Math.min(limit, 50)}`;
    const data = await proxyJSON(url, {
      signal,
      referer: 'https://search.bilibili.com/',
      cookie: BILI_COOKIE(),
      headers: { 'user-agent': BILI_UA },
    });
    const list = data?.data?.result || [];
    return list.map(biliTrack).filter((t) => t.id);
  },

  async playlist(id) {
    const rawId = String(id || '').trim();
    if (!rawId || /^am/i.test(rawId) || !/^\d+$/.test(rawId)) {
      throw new Error('暂不支持该类型的 B 站歌单（目前仅支持数字 fid 的收藏夹，不支持音频歌单 am… / 合集 ml…）');
    }
    const cookie = BILI_COOKIE();
    if (!store.getAccount('bilibili')?.cookie) {
      throw new Error('读取 B 站收藏夹需要先在「平台账号」绑定 B 站 Cookie（登录后 F12 复制），音频歌单暂不支持');
    }
    const all = [];
    let page = 1;
    let title = '';
    for (; page <= 5; page++) {
      const url = `https://api.bilibili.com/x/v3/fav/resource/list?media_id=${encodeURIComponent(rawId)}&ps=100&pn=${page}`;
      const res = await proxyJSON(url, {
        referer: `https://space.bilibili.com/favlist?fid=${rawId}`,
        cookie,
        headers: { 'user-agent': BILI_UA },
      });
      if (res?.code === -101 || res?.code === -111) {
        throw new Error('B 站登录状态已失效（未登录），请到「平台账号」重新绑定 Cookie');
      }
      if (res?.code !== 0 || !res.data) {
        throw new Error(res?.message || 'B 站收藏夹读取失败（请确认收藏夹公开且 Cookie 有效）');
      }
      title = title || res.data?.info?.title || `B站收藏夹 ${rawId}`;
      const medias = Array.isArray(res.data.medias) ? res.data.medias : [];
      for (const m of medias) {
        if (!m || m.attr === 1) continue; // attr=1 已失效稿件
        const bvid = m.bvid || m.bv_id || '';
        if (!bvid) continue; // 音频/文章等非视频条目跳过
        all.push(biliTrack({
          bvid,
          title: m.title,
          author: m.upper?.name || m.upper || 'B站 UP 主',
          pic: m.cover,
          duration: Number(m.duration) || 0,
          aid: m.id,
        }));
      }
      if (!res.data.has_more || !medias.length) break;
    }
    return {
      id: rawId,
      source: 'bilibili',
      name: title || `B站收藏夹 ${rawId}`,
      desc: '',
      cover: all[0]?.cover || '',
      creator: '',
      trackCount: all.length,
      tracks: all,
    };
  },

  async resolve(track, { signal } = {}) {
    const bvid = track.extra?.bvid || track.id;
    const view = await proxyJSON(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, {
      signal,
      referer: 'https://www.bilibili.com/',
      cookie: BILI_COOKIE(),
      headers: { 'user-agent': BILI_UA },
    });
    const cid = view?.data?.cid || view?.data?.pages?.[0]?.cid;
    if (!cid) throw new Error('无法获取视频 cid');

    const play = await proxyJSON(
      `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&fnval=16&fnver=0&fourk=1`,
      { signal, referer: `https://www.bilibili.com/video/${bvid}`, cookie: BILI_COOKIE(), headers: { 'user-agent': BILI_UA } },
    );
    const dash = play?.data?.dash;
    let raw = '';
    if (dash?.audio?.length) {
      // 优先选 AAC-LC（mp4a.40.2），在浏览器/Android WebView 里兼容性最好；没有则退回码率最高的一路
      const lc = dash.audio.filter((a) => /mp4a\.40\.2/i.test(a.codecs || '') || !(a.codecs));
      const pool = lc.length ? lc : dash.audio;
      const best = pool.slice().sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
      raw = best.baseUrl || best.base_url || '';
    } else if (play?.data?.durl?.[0]?.url) {
      raw = play.data.durl[0].url;
    }
    if (!raw) throw new Error('B 站未返回音频流');
    return { url: streamUrl(raw, `https://www.bilibili.com/video/${bvid}`), rawUrl: raw };
  },

  async lyric() {
    return { lrc: '', tlyric: '' };
  },
};

/* ==========================================================================
   6.5 Hi歌曲（higequ.com）—— 网页解析型音源
   实测：热门华语流行 / 冷门摇滚 / 前卫摇滚 的完整率、封面、歌词命中都很高，
   作为「原平台付费/无版权」时的主力备用音源。
   ========================================================================== */
const HIGEQU_UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Mobile Safari/537.36';
const HIGEQU_REF = 'https://higequ.com/';

function stripHTMLSoft(html) {
  return String(html || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function parseHigequSearch(html) {
  const out = [];
  const blocks = String(html || '').split(/class="result-item"/).slice(1);
  for (const b of blocks) {
    const chunk = b.slice(0, 3500);
    const rid = (b.match(/data-rid="([^"]+)"/) || [])[1] || (chunk.match(/data-rid="([^"]+)"/) || [])[1];
    const name = stripHTMLSoft((chunk.match(/class="result-title"[^>]*>([\s\S]*?)<\/div>/) || [])[1]);
    const artist = stripHTMLSoft((chunk.match(/class="result-artist"[^>]*>([\s\S]*?)<\/div>/) || [])[1])
      .split('&').map((s) => s.trim()).filter(Boolean).join(' / ');
    const album = stripHTMLSoft((chunk.match(/class="result-album"[^>]*>([\s\S]*?)<\/div>/) || [])[1])
      .replace(/^专辑[:：]\s*/, '');
    if (rid && name) {
      out.push(makeTrack('higequ', {
        id: rid, name, artist: artist || '未知歌手', album, duration: 0, cover: '',
        extra: { rid },
      }));
    }
  }
  return out;
}

/** 从播放页 HTML 里解析出音频地址、封面与歌词 */
function parseHigequPlayer(html) {
  const page = String(html || '');
  let raw = (page.match(/https?:\/\/[^\s"'<>]+\.(?:mp3|m4a|flac)(?:\?[^\s"'<>]*)?/i) || [])[0] || '';
  if (!raw) {
    const cands = [];
    const b1 = page.match(/(?:encodedUrl|code)\s*=\s*["']([A-Za-z0-9+/=]{20,})["']/);
    if (b1) cands.push(b1[1]);
    for (const m of page.matchAll(/["']([A-Za-z0-9+/=]{40,})["']/g)) cands.push(m[1]);
    for (const b of cands) {
      try {
        const d = atob(b).trim();
        if (/^https?:\/\/\S+/.test(d) && !/\s/.test(d)) { raw = d; break; }
      } catch { /* 不是 base64 */ }
    }
  }
  const coverMatch = page.match(/id="album-cover"[^>]*src="([^"]+)"/) || page.match(/src="([^"]+)"[^>]*id="album-cover"/);
  let cover = coverMatch ? coverMatch[1] : '';
  if (cover.startsWith('//')) cover = `https:${cover}`;
  const lines = [];
  for (const m of page.matchAll(/class="lyric-line"[^>]*data-time="([\d.]+)"[^>]*>([\s\S]*?)<\/[^>]+>/g)) {
    const t = Number(m[1]) || 0;
    const mm = String(Math.floor(t / 60)).padStart(2, '0');
    const ss = (t % 60).toFixed(2).padStart(5, '0');
    lines.push(`[${mm}:${ss}]${stripHTMLSoft(m[2])}`);
  }
  return { raw, cover, lrc: lines.join('\n') };
}

export const higequ = {
  async search(kw, { limit = 30, page = 1, signal } = {}) {
    const r = await proxyFetch(`https://higequ.com/s/${encodeURIComponent(kw)}/${page}/`, {
      signal,
      referer: HIGEQU_REF,
      headers: { 'user-agent': HIGEQU_UA },
      timeout: 12000,
    });
    return parseHigequSearch(r.text).slice(0, limit);
  },

  async resolve(track, { signal } = {}) {
    const rid = track.extra?.rid || track.id;
    const r = await proxyFetch(`https://higequ.com/player/${encodeURIComponent(rid)}/`, {
      signal,
      referer: HIGEQU_REF,
      headers: { 'user-agent': HIGEQU_UA },
      timeout: 12000,
    });
    const { raw, cover } = parseHigequPlayer(r.text);
    if (!raw) throw new Error('Hi歌曲未解析到音频地址');
    return { url: streamUrl(raw, HIGEQU_REF), rawUrl: raw, cover };
  },

  async lyric(track) {
    const rid = track.extra?.rid || track.id;
    const r = await proxyFetch(`https://higequ.com/player/${encodeURIComponent(rid)}/`, {
      referer: HIGEQU_REF,
      headers: { 'user-agent': HIGEQU_UA },
      timeout: 12000,
    });
    return { lrc: parseHigequPlayer(r.text).lrc, tlyric: '' };
  },
};

/* ==========================================================================
   7~9. 第三方聚合站（歌曲宝 / 下歌宝 / 歌曲海）
   这类站点把各平台的音频转存了一遍，会员/付费曲目往往能直接拿到完整直链，
   因此作为「主音源放不了」时的第一顺位兜底。
   ========================================================================== */
function aggregatorSource(key) {
  return {
    async search(kw, { limit = 30, signal } = {}) {
      const data = await localAPI('/aggr/search', { site: key, kw, limit }, 22000, signal);
      if (!data?.ok) throw new Error(data?.error || '聚合站搜索失败');
      return (data.list || []).map((s) => makeTrack(key, {
        id: s.id,
        name: s.name,
        artist: s.artist,
        album: s.album || '',
        duration: s.duration || 0,
        cover: s.cover || '',
      })).filter((t) => t.id);
    },

    async playlist() {
      throw new Error(`${SOURCES[key].name} 不支持歌单读取`);
    },

    async resolve(track, { signal } = {}) {
      const data = await localAPI('/aggr/play', { site: key, id: track.id }, 28000, signal);
      if (!data?.ok || !data.url) throw new Error(data?.error || '取址失败');
      return {
        url: streamUrl(data.url, ''),
        rawUrl: data.url,
        cover: data.cover || '',
        duration: data.duration || 0,
      };
    },

    async lyric() {
      return { lrc: '', tlyric: '' };
    },
  };
}

export const gequbao = aggregatorSource('gequbao');
export const xiagebao = aggregatorSource('xiagebao');
export const gequhai = aggregatorSource('gequhai');

/* ==========================================================================
   统一入口
   ========================================================================== */
export const SOURCE_IMPL = {
  netease, qq, kugou, kuwo, migu, bilibili, higequ,
  gequbao, xiagebao, gequhai,
};

export function searchableSourceKeys(keys = Object.keys(SOURCE_IMPL)) {
  const windows = isWindowsDesktop();
  return [...new Set(keys)].filter((source) =>
    typeof SOURCE_IMPL[source]?.search === 'function' &&
    (!windows || !WIN_UNSUPPORTED_SOURCE_KEYS.includes(source)));
}

/** 并行搜索多个音源，失败静默跳过 */
export async function searchAll(keyword, opts = {}) {
  const kw = String(keyword || '').trim();
  const { signal } = opts;
  if (!kw || signal?.aborted) return [];
  const enabled = searchableSourceKeys(opts.sources || store.settings.enabledSources);
  const limit = opts.limit || store.settings.searchLimit || 30;
  const page = opts.page || 1;

  // 偏好音源排到最前（按 prefSources 里的先后顺序）：并发队列先跑它们，交错合并时也先出它们的结果
  const pref = new Set(store.settings.prefSources || []);
  const prefOrder = store.settings.prefSources || [];
  const ordered = Array.from(enabled).sort((a, b) => {
    const ia = pref.has(a) ? prefOrder.indexOf(a) : 999;
    const ib = pref.has(b) ? prefOrder.indexOf(b) : 999;
    return ia - ib;
  });

  const results = await pMap(ordered, async (src) => {
    const impl = SOURCE_IMPL[src];
    if (!impl || signal?.aborted) return [];
    try {
      const list = await searchOne(src, kw, { limit, page, signal });
      if (signal?.aborted) return [];
      return list.map((t) => ({ ...t, source: src }));
    } catch (e) {
      if (!signal?.aborted) console.warn(`[search] ${SOURCES[src]?.name || src} 失败：`, e.message);
      return [];
    }
  }, 4);

  if (signal?.aborted) return [];

  // 交错合并，让各平台结果都有露面机会
  const buckets = results.map((r) => (r && !r.__error ? r : []));
  const merged = [];
  const maxLen = Math.max(0, ...buckets.map((b) => b.length));
  for (let i = 0; i < maxLen; i++) {
    for (const b of buckets) if (b[i]) merged.push(b[i]);
  }
  return merged;
}

/** 单源搜索 */
const metadataRequests = createSharedRequests();
const accountIds = new WeakMap();
let nextAccountId = 0;

export async function searchOne(source, keyword, { limit = 30, page = 1, signal } = {}) {
  const impl = SOURCE_IMPL[source];
  if (!impl) throw new Error(`未知音源 ${source}`);
  const account = store.getAccount(source);
  let accountId = 0;
  if (account && typeof account === 'object') {
    if (!accountIds.has(account)) accountIds.set(account, ++nextAccountId);
    accountId = accountIds.get(account);
  }
  const key = JSON.stringify([source, keyword, limit, page, accountId, store.settings.proxyPrefix]);
  const list = await metadataRequests(key, (sharedSignal) =>
    impl.search(keyword, { limit, page, signal: sharedSignal }), signal);
  return list.map((track) => ({ ...track, extra: { ...track.extra } }));
}

/** 取歌单详情 */
export async function getPlaylist(source, id) {
  const impl = SOURCE_IMPL[source];
  if (!impl) throw new Error(`未知音源 ${source}`);
  if (!impl.playlist) throw new Error(`${SOURCES[source]?.name || source} 暂不支持歌单读取`);
  // 各平台的 playlist() 返回的是歌单对象（{ name, cover, tracks: [...] }）
  const pl = await impl.playlist(id);
  // 万一某个源只返回了数组，也照样兼容
  if (Array.isArray(pl)) {
    return { id: String(id), source, name: '', desc: '', cover: '', creator: '', trackCount: pl.length, tracks: pl };
  }
  const rawTracks = Array.isArray(pl?.tracks) ? pl.tracks : [];
  // 同一首歌在歌单里重复出现时去掉重复项
  const seen = new Set();
  const out = [];
  for (const t of rawTracks) {
    if (!t) continue;
    const k = t.key || `${t.source}:${t.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return { ...pl, tracks: out, trackCount: pl.trackCount || out.length };
}

/**
 * 在聚合站里找可播放的转存版本
 */
export async function findAggregatorMatch(track, { signal } = {}) {
  if (isWindowsDesktop()) return null;
  const enabled = store.settings.enabledSources || [];
  const sites = AGG_SOURCE_KEYS.filter((k) => enabled.includes(k) && SOURCE_IMPL[k]);
  if (!sites.length) return null;

  const query = `${track.name} ${String(track.artist).split('/')[0]}`.trim();
  let best = null;
  let bestScore = 0;

  for (const site of sites) {
    try {
      const list = await SOURCE_IMPL[site].search(query, { limit: 10, signal });
      for (const cand of list) {
        if (!matchesSourceTrack(cand, track)) continue;
        const score = similarity(cand.name, track.name) * 0.65 +
                      similarity(cand.artist, track.artist) * 0.35;
        if (score > bestScore) { bestScore = score; best = cand; }
      }
      if (bestScore >= 0.88) break; // 已经足够确定，不必再问下一家
    } catch { /* 换下一家 */ }
  }
  return bestScore >= 0.62 ? best : null;
}

/** 拉两个字节确认这个地址真的是音频（有些源会返回 200 + HTML 错误页） */
export async function quickAudioCheck(url, timeout = 9000, signal) {
  if (!url || signal?.aborted) return false;
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, timeout);
  try {
    const r = await fetch(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-1' },
      signal: ctrl.signal,
    });
    const okStatus = r.ok || r.status === 206;
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    const okType = /audio|octet-stream|mpegurl|mp4|video/.test(ct) || (!ct && r.status === 206);
    // 立即中止响应体下载，避免预检时每首歌都在后台下完整个 MP3
    try { await r.body?.cancel(); } catch { /* 已读完或流已关闭 */ }
    return okStatus && okType;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/* --------------------------------------------------------------------------
   时长探测：识别「30 秒试听片段」
   很多平台（QQ、酷狗、咪咕…）对会员曲目只给 30 秒试听地址，Content-Type 没问题，
   只看文件头分不出来。这里用离屏 <audio> 读真实时长，再和曲目元数据里的时长对比。
   -------------------------------------------------------------------------- */
const probeCache = new Map();

/** 用离屏 <audio> 读取真实时长（毫秒）。读不到返回 0（按未知处理，不拦播放） */
export function probeDurationMs(url, timeout = 9000, signal) {
  if (!url || signal?.aborted || typeof Audio === 'undefined') return Promise.resolve(0);
  if (probeCache.has(url)) return Promise.resolve(probeCache.get(url));
  return new Promise((resolve) => {
    let done = false;
    const a = new Audio();
    const finish = (ms) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      a.onloadedmetadata = null;
      a.ondurationchange = null;
      a.onerror = null;
      try { a.removeAttribute('src'); a.load(); } catch { /* noop */ }
      if (ms > 0) probeCache.set(url, ms);
      resolve(ms);
    };
    const stop = () => finish(0);
    const timer = setTimeout(stop, timeout);
    signal?.addEventListener('abort', stop, { once: true });
    a.preload = 'metadata';
    a.muted = true;
    // 部分 fMP4 音频（如 B 站 m4s）元数据不带总时长，先报 Infinity，seek 后浏览器才能算出真实时长
    a.ondurationchange = () => {
      const d = a.duration;
      if (Number.isFinite(d) && d > 0) finish(Math.round(d * 1000));
    };
    a.onloadedmetadata = () => {
      const d = a.duration;
      if (Number.isFinite(d) && d > 0) { finish(Math.round(d * 1000)); return; }
      if (d === Infinity) {
        try { a.currentTime = 1e6; } catch { /* ignore */ }
        setTimeout(() => {
          const d2 = a.duration;
          if (Number.isFinite(d2) && d2 > 0) finish(Math.round(d2 * 1000));
        }, 250);
        return;
      }
      finish(0);
    };
    a.onerror = () => finish(0);
    a.src = url;
  });
}

const SHORT_AUDIO_MS = 45000;

/**
 * 判定一段音频是完整曲目还是试听片段。
 *   · 真实时长 > 45 秒 → 完整
 *   · ≤ 45 秒且曲目元数据更长（> 45 秒）→ 试听片段
 *   · 元数据缺失或本身也是短曲 → 先标为可疑，交给多平台对比后再决定
 */
export function classifyDuration(actualMs, expectedMs = 0) {
  if (!actualMs) return { ok: true, unknown: true, trial: false };
  if (actualMs > SHORT_AUDIO_MS) return { ok: true, trial: false };
  const actualSec = Math.round(actualMs / 1000);
  const expSec = Math.round((Number(expectedMs) || 0) / 1000);
  if (expSec > 45) return { ok: false, trial: true, reason: `试听片段（${actualSec} 秒，完整曲目约 ${expSec} 秒）` };
  return { ok: false, trial: true, reason: `音频过短（${actualSec} 秒，疑似试听片段）` };
}

/** 解析播放地址：原源 → B 站 → 洛雪 → 其它音源（换源结果都会先验一次，试听片段会被跳过） */
const directTrackRequests = createSharedRequests();

export function resolveDirectTrack(track, { quality = store.settings.quality || 'standard', signal } = {}) {
  const impl = SOURCE_IMPL[track.source];
  if (!impl?.resolve) return Promise.reject(new Error('曲目来源不支持直接解析'));
  const extra = track.extra || {};
  const key = JSON.stringify([
    track.source, track.id, track.variant, quality,
    extra.songmid, extra.hash, extra.rid, extra.copyrightId, extra.contentId, extra.bvid,
    track.source === 'netease' ? neCookie() : track.source === 'qq' ? qqCookie()
      : track.source === 'bilibili' ? BILI_COOKIE() : '',
  ]);
  return directTrackRequests(key, (sharedSignal) =>
    impl.resolve(track, { quality, signal: sharedSignal }), signal)
    .then((result) => result && { ...result });
}

export async function resolveTrack(track, opts = {}) {
  if (track.source === 'local' && track.extra?.androidUri && globalThis.window?.BMFMAndroid) {
    const url = `/api/device-audio?uri=${encodeURIComponent(track.extra.androidUri)}`;
    return { url, rawUrl: url, isLocal: true };
  }
  const localEndpoint = `${store.settings.proxyPrefix || '/api'}/local`;
  if (isWindowsDesktop() && track.source === 'local' && track.extra?.localFileId) {
    const url = `${localEndpoint}?id=${encodeURIComponent(track.extra.localFileId)}`;
    return { url, rawUrl: url, isLocal: true };
  }
  if (track.source === 'local' && track.extra?.blobUrl) {
    return { url: track.extra.blobUrl, rawUrl: track.extra.blobUrl };
  }

  // 下载过的曲目优先走本地文件，不走网络。
  // 文件被删或路径失效时才回落到在线音源。
  const localHit = (store.settings.downloads || []).find((d) =>
    d.key === track.key && (d.file || (isWindowsDesktop() && d.fileId)));
  if (localHit) {
    const localUrl = isWindowsDesktop() && localHit.fileId
      ? `${localEndpoint}?id=${encodeURIComponent(localHit.fileId)}`
      : `${localEndpoint}?f=${encodeURIComponent(localHit.file)}`;
    try {
      if (await quickAudioCheck(localUrl, 5000)) {
        return { url: localUrl, rawUrl: localUrl, isLocal: true };
      }
    } catch { /* 落回在线 */ }
  }
  if (opts.offlineOnly) throw new Error('本地音频不可用');
  if (isPrivateTrack(track)) {
    try {
      return await resolvePrivateTrack(track, opts);
    } catch (error) {
      if (error.code === 'PRIVATE_SERVER_MISSING') throw new Error('曲目所属私人服务器未配置或已移除');
      if (error.code === 'AUTH' || error.code === 'FORBIDDEN') throw new Error('私人服务器授权失效，请重新连接');
      throw new Error('无法连接曲目所属私人服务器');
    }
  }
  const lxPref = opts.lx || track._lxId || '';
  const pr = track.extra?.preResolved;
  const cached = !lxPref && !opts.manualSource && pr?.url && Date.now() - pr.at < 4 * 60 * 1000
    ? { url: pr.url, rawUrl: pr.rawUrl || pr.url, viaLx: pr.viaLx || '', playbackSource: pr.playbackSource, prechecked: true }
    : null;
  const remembered = !opts.skipOriginal && !lxPref && !opts.manualSource && !opts.failedSource
    ? store.state.lastPlaybackSources?.[playbackSourceKey(track)] : null;
  const sameSource = (candidate, rememberedSource) => samePlaybackSource(playbackSource(track, candidate), rememberedSource);
  const canReuse = cached && !sameSource(cached, opts.failedSource);
  if (!opts.skipOriginal && canReuse && (!remembered || sameSource(cached, remembered))) return cached;

  const impl = SOURCE_IMPL[track.source];
  if (!impl) throw new Error(`未知音源 ${track.source}`);

  const errors = [];
  let trialCandidate = null; // { res, matched, actualMs, reason }：所有平台都只有片段时兜底
  let lastError = '';
  let triedLxBeforeNative = false;

  /**
   * 校验一个候选地址：先确认是音频，再探真实时长判断是否完整。
   * 完整 → 返回结果；试听/太短 → 记到 trialCandidate 并返回 null，让调用方继续换源。
   */
  const evaluate = async (res, matched, expectedMs, signal = opts.signal) => {
    if (matched && !matchesSourceTrack(matched, track)) return null;
    if (!res?.url) { errors.push('没有拿到播放地址'); return null; }
    if (sameSource({ ...res, matched }, opts.failedSource)) return null;
    if (!(await quickAudioCheck(res.url, 9000, signal))) { errors.push('返回的地址无法播放'); return null; }
    const actualMs = await probeDurationMs(res.url, 9000, signal);
    if (signal?.aborted) return null;
    if (matched && !matchesSourceTrack(matched, track, actualMs)) return null;
    if (res.lxId && !matched && actualMs && expectedMs > 0 &&
        !matchingDuration(actualMs, Number(expectedMs))) return null;
    const v = classifyDuration(actualMs, expectedMs);
    if (v.ok) {
      if (matched) { res.fallbackFrom = track.source; res.matched = matched; }
      if (actualMs) res.actualDuration = actualMs;
      return res;
    }
    errors.push(v.reason);
    if (!trialCandidate) trialCandidate = { res, matched, actualMs, reason: v.reason };
    return null;
  };

  let unavailable = opts.failedSource;
  const savedTrack = remembered?.track;
  if (savedTrack && (playbackSourceKey(savedTrack) === playbackSourceKey(track) || matchesSourceTrack(savedTrack, track)) && (remembered.lxId
    ? getEnabledLxIds(store.settings).includes(remembered.lxId)
    : (store.settings.enabledSources || []).includes(savedTrack.source))) {
    const candidate = { ...track, ...savedTrack, extra: savedTrack.extra };
    const controller = new AbortController();
    const stop = () => controller.abort();
    if (opts.signal?.aborted) stop();
    else opts.signal?.addEventListener('abort', stop, { once: true });
    const timeout = setTimeout(stop, 6500);
    try {
      const resolved = remembered.lxId
        ? await resolveByLx(remembered.lxId, candidate, { quality: store.settings.quality, signal: controller.signal })
        : await resolveDirectTrack(candidate, { signal: controller.signal });
      const matched = playbackSourceKey(candidate) === playbackSourceKey(track) ? null : candidate;
      const out = await evaluate(resolved, resolved.matchedKw || matched, track.duration, controller.signal);
      if (out) {
        out.playbackSource = remembered;
        if (remembered.lxId) out.viaLx = resolved.lxName || remembered.lxId;
        return out;
      }
    } catch (error) {
      errors.push(error?.message || '上次使用的音源不可用');
    } finally {
      clearTimeout(timeout);
      opts.signal?.removeEventListener('abort', stop);
    }
    unavailable = remembered;
  }
  if (!opts.skipOriginal && canReuse && !sameSource(cached, unavailable)) return cached;
  const skipDirect = (candidate) => samePlaybackSource(playbackSource(candidate, {}), unavailable);

  // 用户在搜索行点了「洛雪」或某个具体洛雪源：先用洛雪解析并直接播放
  if (lxPref) {
    triedLxBeforeNative = lxPref === 'auto';
    try {
      const lxRes = lxPref === 'auto'
        ? await resolveByAnyEnabledLx(track, getEnabledLxIds(store.settings), { quality: store.settings.quality, signal: opts.signal })
        : await resolveByLx(lxPref, track, { quality: store.settings.quality });
      const out = await evaluate(lxRes, lxRes.matchedKw || null, track.duration);
      if (out) {
        out.viaLx = lxRes.lxName || lxRes.lxId;
        out.fallbackFrom = track.source;
        track.extra = { ...(track.extra || {}), preResolved: { url: out.url, rawUrl: out.rawUrl || out.url, viaLx: out.viaLx, playbackSource: playbackSource(track, out), at: Date.now() } };
        return out;
      }
    } catch (e) {
      errors.push(e?.message || '洛雪源解析失败');
      // 指定的单个洛雪源失败时，接着尝试其它已启用的洛雪源
      if (lxPref !== 'auto') {
        try {
          const others = getEnabledLxIds(store.settings).filter((id) => id !== lxPref);
          if (others.length) {
            const lxRes = await resolveByAnyEnabledLx(track, others, { quality: store.settings.quality, signal: opts.signal });
            const out = await evaluate(lxRes, lxRes.matchedKw || null, track.duration);
            if (out) {
              out.viaLx = lxRes.lxName || lxRes.lxId;
              out.fallbackFrom = track.source;
              return out;
            }
          }
        } catch (err) { errors.push(err.message); }
      }
    }
  }

  try {
    const direct = opts.skipOriginal || skipDirect(track) ? null : await resolveDirectTrack(track, { signal: opts.signal });
    const out = await evaluate(direct, null, track.duration);
    if (out) return out;
  } catch (e) {
    lastError = e.message;
    errors.push(e.message);
    if (opts.allowFallback === false) throw e;
  }
  if (opts.allowFallback === false) {
    // 不换源时，原源只给到试听片段也照样返回（由播放器提示用户）
    if (trialCandidate && !trialCandidate.matched) {
      const { res, actualMs, reason } = trialCandidate;
      res.trial = true;
      res.trialReason = reason;
      if (actualMs) res.actualDuration = actualMs;
      return res;
    }
    throw new Error(lastError || errors[errors.length - 1] || '原音源不可用');
  }

  // 优先验证 B 站音源
  if (track.source !== 'bilibili') {
    try {
      const biliList = await findBilibiliAlternative(track, { limit: 3, signal: opts.signal });
      for (const b of biliList) {
        if (skipDirect(b)) continue;
        try {
          const res = await resolveDirectTrack(b, { signal: opts.signal });
          const out = await evaluate(res, b, track.duration);
          if (out) return out;
        } catch (err) { errors.push(err.message); }
      }
    } catch (err) { errors.push(err.message); }
  }

  // B 站没有可用匹配时，逐条验证洛雪链路。
  const lxIds = getEnabledLxIds(store.settings).filter((id) => id !== unavailable?.lxId);
  if (lxIds.length && !triedLxBeforeNative) {
    try {
      return await resolveByAnyEnabledLx(track, lxIds, {
        quality: store.settings.quality,
        signal: opts.signal,
        accept: async (res, signal) => {
          const out = await evaluate(res, res.matchedKw || null, track.duration, signal);
          if (out) out.viaLx = res.lxName || res.lxId;
          return out;
        },
      });
    } catch (err) {
      errors.push(err.message);
    }
  }

  const tryAlternatives = async (candidates) => {
    for (const candidate of candidates) {
      if (opts.signal?.aborted) break;
      if (skipDirect(candidate) || !matchesSourceTrack(candidate, track)) continue;
      try {
        const res = await resolveDirectTrack(candidate, { signal: opts.signal });
        const out = await evaluate(res, candidate, track.duration);
        if (out) return out;
      } catch (err) {
        errors.push(err.message);
      }
    }
    return null;
  };

  const sibling = await tryAlternatives((opts.siblings || []).filter((candidate) =>
    candidate.source !== 'bilibili' && candidate.key !== track.key &&
    (store.settings.enabledSources || []).includes(candidate.source)));
  if (sibling) return sibling;

  // 聚合站（歌曲宝 / 下歌宝 / 歌曲海）
  if (!AGG_SOURCE_KEYS.includes(track.source)) {
    try {
      const agg = await findAggregatorMatch(track, { signal: opts.signal });
      if (agg && !skipDirect(agg)) {
        const res = await resolveDirectTrack(agg, { signal: opts.signal });
        const out = await evaluate(res, agg, track.duration);
        if (out) return out;
      }
    } catch (err) {
      errors.push(err.message);
    }
  }

  if (!opts.signal?.aborted) {
    const alternative = await tryAlternatives(await findAlternatives(track, { signal: opts.signal }));
    if (alternative) return alternative;
  }

  // 多平台对比后：如果确实找不到完整音源，但有一个能播的片段，就把它交给播放器并标记 trial
  if (trialCandidate) {
    const { res, matched, actualMs, reason } = trialCandidate;
    if (matched) { res.fallbackFrom = track.source; res.matched = matched; }
    res.trial = true;
    res.trialReason = reason;
    if (actualMs) res.actualDuration = actualMs;
    return res;
  }

  throw new Error(`所有音源都无法播放（${errors[errors.length - 1] || lastError || '未知错误'}）`);
}

/** 在其它常规音源里找同名歌曲，按相似度倒序返回前若干个候选 */
export async function findAlternatives(track, { signal } = {}) {
  const pref = store.settings.prefSources || [];
  const enabled = (store.settings.enabledSources || [])
    .filter((s) => s !== track.source && s !== 'bilibili' && SOURCE_IMPL[s] && !AGG_SOURCE_KEYS.includes(s))
    .sort((a, b) => {
      const ia = pref.indexOf(a) >= 0 ? pref.indexOf(a) : 999;
      const ib = pref.indexOf(b) >= 0 ? pref.indexOf(b) : 999;
      return ia - ib;
    });
  const query = `${track.name} ${String(track.artist).split('/')[0]}`.trim();
  const scored = [];

  const buckets = await pMap(enabled, async (src) => {
    try {
      const list = await searchOne(src, query, { limit: 8, signal });
      const rows = [];
      for (const cand of list) {
        // 只同名不算同一首歌：时长差太多（如「采石」撞上一首 938 秒的同名曲）会让换源播错歌
        if (!matchesSourceTrack(cand, track)) continue;
        const score = similarity(cand.name, track.name) * 0.65 +
                      similarity(cand.artist, track.artist) * 0.35;
        if (score >= 0.62) rows.push({ ...cand, __score: score });
      }
      return rows;
    } catch { return []; }
  }, 4);
  for (const rows of buckets) if (Array.isArray(rows)) scored.push(...rows);

  // 严格按用户设置的「音源优先级」顺序逐个平台尝试（每个平台内部取匹配度最高的最多 2 个）
  const out = [];
  for (const src of enabled) {
    const mine = scored.filter((c) => c.source === src).sort((a, b) => b.__score - a.__score).slice(0, 2);
    out.push(...mine);
    if (out.length >= 10) break;
  }
  return out;
}

/** 兼容旧调用 */
export async function findAlternative(track) {
  const list = await findAlternatives(track);
  return list[0] || null;
}

function normSongForMatch(s) {
  return toSimplified(String(s || ''))
    .toLowerCase()
    .replace(/[（(\[【][^\)）\]】]*[\)）\]】]/g, '')
    .replace(/[\s\-_·・,，.。、/\\|:：!！?？'‘’"“”]+/g, '');
}

/**
 * 去 B 站定向搜索「同歌名、同时长、排除鼓谱/翻唱/伴奏」的原曲高音质音频版本。
 * 专为网易数字专辑（如万青《采石》《河北墨麒麟》）或 QQ 付费曲在其它平台无版权/无库时兜底。
 * 返回排序后的候选 track 列表（调用方负责 resolve + 时长/音频预检）。
 */
export async function findBilibiliAlternative(track, { limit = 3, signal } = {}) {
  if (!track || track.source === 'bilibili') return [];
  if (!(store.settings.enabledSources || []).includes('bilibili')) return [];

  const cleanName = baseName(track.name) || track.name;
  const rawArtist = String(track.artist || '').split('/')[0].trim();
  const hasRealArtist = !!rawArtist && rawArtist !== '未知歌手' && !/UP\s*主/i.test(rawArtist);
  if (!cleanName) return [];

  const filterCandidates = (list) => (list || [])
    .filter((candidate) => candidate.id && matchesSourceTrack(candidate, track))
    .sort((a, b) => {
      const difference = (candidate) => candidate.duration > 0 && track.duration > 0
        ? Math.abs(candidate.duration - track.duration) : Number.MAX_SAFE_INTEGER;
      return difference(a) - difference(b) || (b.extra?.play || 0) - (a.extra?.play || 0);
    });

  const triedKeys = new Set();
  const mergeResults = (lists) => {
    const all = [];
    for (const arr of lists) {
      for (const t of arr || []) {
        if (!triedKeys.has(t.key)) { triedKeys.add(t.key); all.push(t); }
      }
    }
    return all;
  };

  try {
    const q1 = hasRealArtist ? `${cleanName} ${rawArtist}` : cleanName;
    const first = await searchOne('bilibili', q1, { limit: 20, signal });
    let picked = filterCandidates(first);
    if (picked.length < 2) {
      const second = await searchOne('bilibili', cleanName, { limit: 20, signal });
      picked = filterCandidates(mergeResults([picked, second]));
    }
    return picked.slice(0, limit);
  } catch (e) {
    console.warn('[bilibili] 跨源兜底搜索失败：', e?.message);
    return [];
  }
}

/**
 * 探测一首歌是否真的能播
 * 解析地址 → 实际拉 2 个字节 → 看返回的 Content-Type 是不是音频
 * 光有 URL 不够：有些源会返回 200 + HTML 错误页
 */
export async function probePlayable(track) {
  if (!track) return { ok: false, reason: '空曲目' };
  let res;
  try {
    res = await resolveTrack(track, { allowFallback: true });
  } catch (e) {
    return { ok: false, reason: e.message };
  }
  if (!res?.url) return { ok: false, reason: '没有拿到播放地址' };
  if (res.trial) {
    return {
      ok: false,
      trial: true,
      reason: res.trialReason || '只有试听片段',
      via: res.matched?.source || track.source,
      matched: res.matched || null,
      actualDuration: res.actualDuration || 0,
    };
  }
  return {
    ok: true,
    via: res.matched?.source || track.source,
    matched: res.matched || null,
    actualDuration: res.actualDuration || 0,
    url: res.url,
  };
}

/** 酷狗歌词兜底：按「歌名 歌手」搜索歌词（酷狗歌词库命中率很高） */
async function kugouLyricByKeyword(track) {
  const kw = `${baseName(track.name)} ${String(track.artist || '').split('/')[0]}`.trim();
  if (!kw) return '';
  try {
    const s = await proxyJSON(
      `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=${encodeURIComponent(kw)}&duration=&hash=`,
      { referer: 'https://www.kugou.com/', headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148' } },
    );
    const cands = (s?.candidates || []).slice(0, 5);
    const target = toSimplified(baseName(track.name));
    cands.sort((a, b) => {
      const sa = similarity(toSimplified(a.songname || a.song || ''), target);
      const sb = similarity(toSimplified(b.songname || b.song || ''), target);
      return sb - sa;
    });
    const cand = cands[0];
    if (!cand) return '';
    const dl = await proxyJSON(
      `https://lyrics.kugou.com/download?ver=1&client=pc&id=${cand.id}&accesskey=${cand.accesskey}&fmt=lrc&charset=utf8`,
      { referer: 'https://www.kugou.com/', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } },
    );
    if (!dl?.content) return '';
    try { return decodeURIComponent(escape(atob(dl.content))); } catch { return atob(dl.content); }
  } catch {
    return '';
  }
}

function hasTimedLyric(lrc) {
  return parseLrc(lrc).length >= 1;
}

/** 给跨库搜到的歌词候选打分：歌名匹配为主，歌手与时长接近为辅 */
function scoreLyricCandidate(cand, track) {
  const tn = normSongForMatch(baseName(track.name));
  const cn = normSongForMatch(cand.name);
  if (!tn || !cn) return 0;
  const nameSim = cn === tn ? 1 : similarity(cn, tn);
  if (nameSim < 0.62 && !(tn.length >= 2 && (cn.includes(tn) || tn.includes(cn)))) return 0;

  const rawTa = toSimplified(String(track.artist || '').split('/')[0]);
  const isRealArtist = !!rawTa && rawTa !== '未知歌手' && !/UP\s*主/i.test(rawTa) && !(track.source === 'bilibili' && track.extra?.artistUnknown);
  const artistSim = isRealArtist ? similarity(toSimplified(String(cand.artist || '').split('/')[0]), rawTa) : 0.6;

  let durScore = 0.5;
  if (track.duration > 20000 && cand.duration > 20000) {
    const diff = Math.abs(cand.duration - track.duration);
    durScore = diff <= 5000 ? 1 : diff <= 12000 ? 0.8 : diff <= 25000 ? 0.4 : 0;
    if (diff > 45000) return 0; // 时长差太多，多半是另一首同名歌或剪辑版
  }
  return nameSim * 0.5 + artistSim * 0.32 + durScore * 0.18;
}

async function searchLyricOnPlatform(src, track) {
  const impl = SOURCE_IMPL[src];
  if (!impl?.search || !impl?.lyric) return null;
  const cleanName = baseName(track.name) || track.name;
  const artist = String(track.artist || '').split('/')[0].trim();
  const skipArtist = track.source === 'bilibili' && track.extra?.artistUnknown;
  const kw = !skipArtist && artist && artist !== '未知歌手' ? `${cleanName} ${artist}` : cleanName;
  const list = await impl.search(kw, { limit: 10 });
  const ranked = (list || [])
    .map((cand) => ({ cand, sc: scoreLyricCandidate(cand, track) }))
    .filter((x) => x.sc >= 0.56)
    .sort((a, b) => b.sc - a.sc)
    .slice(0, 2);
  for (const { cand } of ranked) {
    try {
      const r = await impl.lyric(cand);
      if (r?.lrc && hasTimedLyric(r.lrc)) return { lrc: r.lrc, tlyric: r.tlyric || '', from: src };
    } catch { /* 试下一个候选 */ }
  }
  return null;
}


/**
 * 取歌词：原音源优先；原音源没有歌词（如 B 站、部分聚合站/洛雪链）时，
 * 自动去网易云 / QQ / 酷我 / 酷狗的歌词库里按「歌名 + 歌手 + 时长」精确匹配同步歌词。
 */
export async function getLyric(track) {
  if (!track || track.source === 'local' || isPrivateTrack(track)) return { lrc: '', tlyric: '' };
  const cacheKey = JSON.stringify([track.source, track.id, track.variant || '', track.key || '']);
  const generation = lyricCacheGeneration();
  const hit = await cachedLyric(cacheKey);
  if (hit) return hit;
  const remember = (value) => { cacheLyric(cacheKey, value, generation); return value; };

  let res = { lrc: '', tlyric: '' };
  const impl = SOURCE_IMPL[track.source];
  if (impl?.lyric) {
    try {
      res = (await impl.lyric(track)) || res;
    } catch { /* 走全局兜底 */ }
  }
  if (res?.lrc && hasTimedLyric(res.lrc)) {
    return remember({ lrc: res.lrc, tlyric: res.tlyric || '', from: track.source });
  }

  // 原音源无同步歌词：自动到其它歌词库搜寻匹配歌词（网易云 / QQ / 酷我优先并行找，谁匹配好先用谁）
  const others = ['netease', 'qq', 'kuwo', 'kugou'].filter((s) => s !== track.source && s !== 'bilibili' && SOURCE_IMPL[s]);
  const results = await Promise.allSettled(
    others.map((src) => Promise.race([
      searchLyricOnPlatform(src, track),
      new Promise((r) => setTimeout(() => r(null), 6500)),
    ])),
  );
  for (let i = 0; i < results.length; i++) {
    const v = results[i].status === 'fulfilled' ? results[i].value : null;
    if (v?.lrc && hasTimedLyric(v.lrc)) {
      return remember(v);
    }
  }

  // 都没匹配上时退回酷狗关键词搜索；若原源只有纯文本歌词，也用它保底
  try {
    const lrc = await kugouLyricByKeyword(track);
    if (lrc && hasTimedLyric(lrc)) {
      return remember({ lrc, tlyric: '', from: 'kugou' });
    }
  } catch { /* ignore */ }

  const out = { lrc: res?.lrc || '', tlyric: res?.tlyric || '', from: track.source };
  return remember(out);
}

/** 解析 LRC 文本为 [{t, text}] */
export function parseLrc(lrc) {
  if (!lrc) return [];
  const lines = String(lrc).split(/\r?\n/);
  const out = [];
  const re = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  for (const line of lines) {
    let matched = false;
    let m;
    re.lastIndex = 0;
    const times = [];
    while ((m = re.exec(line)) !== null) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const ms = m[3] ? Number(m[3].padEnd(3, '0')) : 0;
      times.push(min * 60000 + sec * 1000 + ms);
      matched = true;
    }
    if (!matched) continue;
    const text = line.replace(/\[[^\]]*\]/g, '').trim();
    if (!text) continue;
    times.forEach((t) => out.push({ t, text }));
  }
  return out.sort((a, b) => a.t - b.t);
}

/** 首页榜单定义（网易云榜单 id 长期稳定） */
export const TOPLISTS = [
  { id: '19723756', name: '飙升榜', source: 'netease' },
  { id: '3779629', name: '新歌榜', source: 'netease' },
  { id: '3778678', name: '热歌榜', source: 'netease' },
  { id: '2884035', name: '原创榜', source: 'netease' },
  { id: '3779629', name: '云音乐新歌榜', source: 'netease' },
];

/** 首页推荐用的固定优质歌单（网易云公开歌单 id） */
export const FEATURED = [
  { id: '3778678', name: '热歌榜', tag: '榜单' },
  { id: '19723756', name: '飙升榜', tag: '榜单' },
  { id: '2884035', name: '原创榜', tag: '榜单' },
  { id: '3779629', name: '新歌榜', tag: '榜单' },
];
