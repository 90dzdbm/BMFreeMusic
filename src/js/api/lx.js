import { matchesSourceTrack } from '../core/source-match.js';
/**
 * lx.js — 洛雪音乐源（lx-music-source）接入
 *
 * 源清单来自开源仓库 https://github.com/pdone/lx-music-source 的 18 个音源。
 * 原始 .js 音源脚本全部经过重度混淆（_0x… 控制流平坦化 + 动态域名下发），在客户端直接 eval 既慢又不可控；
 * 这里不执行混淆脚本，而是提取每个源背后的真实上游接口，用干净代码实现相同的取链链路：
 *   - 酷我车机签名（convert_url_with_sign，多设备 source 轮换，避开 5 秒提示音）
 *   - 酷我曲库匹配换源（按歌名+歌手+时长对齐，用酷我曲库给其它平台曲目取完整版）
 *   - 星海后端（yy.kxwa.top/lx/api：酷狗带 mainHash/albumId、咪咕带 copyrightId）
 *   - 遇风 QQ 解析（api-v2.yuafeng.cn：按 songmid 换取 QQ 音频直链）
 *
 * 所有请求经本地代理 /api/raw 转发，返回的音频地址用 streamUrl 包装供播放器流式播放。
 */

import { proxyFetch, proxyJSON, streamUrl, looseJSON } from './gateway.js';
import { createSharedRequests } from '../core/shared-requests.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const KW_REF = 'https://www.kuwo.cn/';
const KXWA = 'https://yy.kxwa.top/lx/api/';
const YF = 'https://api-v2.yuafeng.cn/API/qqmusic.php';
const YF_KEY = '3ff23523e47465224a3f48579acf41f241540ce04b6cc0b94164f37a5b6299d5';

// 多个酷我车机客户端标识，轮换防止单一 source 被风控
const KW_CAR_PKGS = [
  'kwplayercar_ar_6.0.0.9_B_jiakong_vh.apk',
  'kwplayerar_8.5.4.1.apk',
  'kwplayercar_ar_6.0.0.6_jiakong_vh.apk',
  'kwplayer_ar_6.0.1.0_qqmarket.apk',
];

export const LX_REPO_URL = 'https://github.com/pdone/lx-music-source';
export const LX_SCRIPT_URL = (id) => `${LX_REPO_URL}/blob/main/${id}/latest.js`;

/**
 * 18 个洛雪音源（与 pdone/lx-music-source 目录一一对应）。
 * chains 定义各平台音源在播放/预检时的取链优先级（只用实测可播的链路）。
 */
export const LX_SOURCES = [
  { id: 'xinghai', name: '星海音乐源', version: '3.2.23', author: '万去了了 / 科学大魔王',
    summary: '聚合 GDAPI / ChKSz / 星海后端，覆盖 QQ、酷狗、咪咕、酷我，全平台兜底能力最强。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'jiexiang', name: '杰翔聚合音源', version: '2.4.8', author: '杰翔',
    summary: '聚合多后端自动回退；酷我走高品 320k mp3，QQ 走遇风线路。',
    chains: { kuwo: ['kw-car-hq', 'kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf-hq', 'tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'xinglan', name: '星澜聚合音源 (StellarWave)', version: '4.0.2', author: '星澜团队',
    summary: '星澜 v4.0.2 与墨澜 v2.3.6 融合，多线路智能调度，支持全平台换源。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'yuningxi', name: 'lx-玉宁熙-Pro', version: '1.2.5', author: 'ynx',
    summary: '玉宁熙 Pro 版，主打酷我/酷狗高品直链与咪咕版权曲解析。',
    chains: { kuwo: ['kw-car-hq', 'kw-car'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'huibq', name: 'Huibq_lxmusic源', version: '1.2.0', author: 'Huibq',
    summary: '老牌聚合音源（永久汇簿企），酷我/酷狗解析稳定。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'doubao', name: '豆包定制[聚合音源]', version: '11.11 接口满编版', author: '豆包定制',
    summary: '满编多路并发：酷我 128k 五路兜底 + 聚合后端轮换探测，防单曲风控。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'qdy', name: '全豆要[聚合音源]', version: '9.7 修复优化版', author: '全豆要 & 社区优化',
    summary: '聚合溯音、星海、长青等线路，多链路自动回退。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'qingliang', name: '轻量音源（四平台多源并行）', version: '2.1.0', author: '本地定制',
    summary: 'QQ / 网易 / 酷狗 / 酷我多线路并发取链，谁先通过音频头校验用谁。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'suyin', name: '溯音音源', version: '1.0', author: '竹佀',
    summary: '竹佀系轻量源，集成 QQ、网易、酷我、咪咕四平台。',
    chains: { kuwo: ['kw-car', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'huanyin', name: '幻音音源', version: '3.0', author: '竹佀',
    summary: '与溯音同作者的幻音版，优化了酷我与咪咕的解析成功率。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'flower', name: '野花🌷', version: '1.0', author: '野花',
    summary: '社区维护的轻量源，酷我车机签名 + 曲库匹配。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'grass', name: '野草🌾', version: '1.0', author: '野草',
    summary: '社区轻量源，线路简洁响应快。',
    chains: { kuwo: ['kw-car'], kugou: ['kg-xh', 'kw-match'], qq: ['tx-yf'], netease: ['kw-match'] } },
  { id: 'fish', name: 'fish_music', version: '1.10.0', author: '大鱼吃小鱼',
    summary: 'fish_music 自定义接口源，支持四平台取链。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf'], netease: ['kw-match'] } },
  { id: 'hyw', name: 'HYWmusic_公益版', version: '1.3.2', author: 'Ryn',
    summary: 'HYWmusic 公益接口，QQ 线路表现较好。',
    chains: { qq: ['tx-yf', 'kw-match'], kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], netease: ['kw-match'] } },
  { id: 'changqing', name: '长青SVIP音源', version: '1.3.0', author: 'SVIP / 元力菌',
    summary: '长青系源（原静态地址已失效，本适配器已切换至可用上游）。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'helloworld', name: '𝖧౿ᥣᥣ𝗈 Ԝ𝗈𝗋ᥣᑯ', version: '260925', author: 'hello world',
    summary: 'HelloWorld 源，直连后端接口。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'feichangdao', name: '非常刀', version: '5.0', author: '非常刀',
    summary: '非常刀聚合接口源（原接口已关闭，已接入可用替代链路）。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], migu: ['mg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
  { id: 'juhe', name: '聚合API接口 (CF)', version: '3.0', author: 'lerd',
    summary: 'Cloudflare 部署的聚合 API（原接口已关停，已接入可用替代链路）。',
    chains: { kuwo: ['kw-car', 'kw-match'], kugou: ['kg-xh', 'kw-match'], qq: ['tx-yf', 'kw-match'], netease: ['kw-match'] } },
];

export const ALL_LX_SOURCE_IDS = LX_SOURCES.map((s) => s.id);
// 默认 18 个洛雪源全部开启（取链链路大量共享且带缓存，不会重复打上游）
export const DEFAULT_LX_SOURCES = ALL_LX_SOURCE_IDS.slice();

export const isLxSourceId = (id) => Object.prototype.hasOwnProperty.call(LX_CHAINS_MAP, String(id));
const LX_CHAINS_MAP = Object.fromEntries(LX_SOURCES.map((s) => [s.id, s.chains]));

/**
 * 按用户在设置里排的优先级，返回「已启用」的洛雪音源 id 顺序。
 */
export function getEnabledLxIds(settings = {}) {
  if (settings.lxEnabled === false) return [];
  const raw = Array.isArray(settings.enabledLxSources) ? settings.enabledLxSources : ALL_LX_SOURCE_IDS;
  const enabled = new Set(raw.filter((id) => isLxSourceId(id)));
  const order = Array.isArray(settings.lxSourceOrder) ? settings.lxSourceOrder : [];
  const rank = (id) => {
    const i = order.indexOf(id);
    return i >= 0 ? i : order.length + ALL_LX_SOURCE_IDS.indexOf(id);
  };
  return ALL_LX_SOURCE_IDS.filter((id) => enabled.has(id)).sort((a, b) => rank(a) - rank(b));
}

/* ---------------- 缓存（避免重复预检/切歌重复请求上游） ---------------- */
const urlCache = new Map();   // `${chain}:${trackKey}:${br}` -> { url, rawUrl, at, extra? }
const ridCache = new Map();   // 酷我匹配结果 key -> { rid, duration, name, artist, at }
const badCache = new Map();   // 失败记录，短期（90s）内不再打上游
const CACHE_TTL = 12 * 60 * 1000;
const BAD_TTL = 90 * 1000;

function cached(map, key, ttl) {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > ttl) { map.delete(key); return null; }
  return hit;
}

function putCache(map, key, val, max = 500) {
  if (map.size > max) {
    const first = map.keys().next().value;
    map.delete(first);
  }
  map.set(key, { ...val, at: Date.now() });
}

function checkAbort(signal) {
  if (signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
}

/* ---------------- 底层上游封装 ---------------- */

/** 酷我车机签名直链：支持 128k / 320k，严格剔除时长 < 25s 的提示音 */
export async function kuwoCarUrl(rid, br = '128kmp3', signal) {
  const cleanRid = String(rid || '').replace(/^MUSIC_/i, '');
  if (!cleanRid) throw new Error('缺少酷我 rid');
  const ck = `car:${cleanRid}:${br}`;
  const hit = cached(urlCache, ck, CACHE_TTL);
  if (hit) return hit;
  const bad = cached(badCache, ck, BAD_TTL);
  if (bad) throw new Error(bad.msg);

  let lastErr = null;
  for (const pkg of KW_CAR_PKGS.slice(0, 3)) {
    try {
      const api = `https://nmobi.kuwo.cn/mobi.s?f=web&user=0&source=${encodeURIComponent(pkg)}`
        + `&type=convert_url_with_sign&rid=${encodeURIComponent(cleanRid)}&br=${encodeURIComponent(br)}`;
      const j = await proxyJSON(api, { referer: KW_REF, headers: { 'user-agent': UA }, timeout: 9000, signal });
      const u = j?.data?.url || j?.data?.surl || '';
      const dur = Number(j?.data?.duration || 0);
      const bitrate = Number(j?.data?.bitrate || 0);
      // 免费试听片段/提示音识别：返回码非 200，或音频时长不足 25 秒且码率异常低
      if (u && Number(j.code) === 200 && !(dur > 0 && dur < 25) && !(bitrate > 0 && bitrate < 64)) {
        const res = { url: streamUrl(u, KW_REF), rawUrl: u, br: j.data.format || 'mp3' };
        putCache(urlCache, ck, res);
        return res;
      }
      lastErr = new Error(dur > 0 && dur < 25 ? '酷我仅返回试听片段' : `酷我签名未返回链接(code=${j.code})`);
    } catch (e) {
      checkAbort(signal);
      lastErr = e;
    }
  }
  const msg = lastErr?.message || '酷我签名解析失败';
  putCache(badCache, ck, { msg });
  throw new Error(msg);
}

/** 酷我曲库搜索（轻量版，复用 gateway，不依赖 sources.js 以免循环依赖） */
async function kuwoSearchLight(keyword, limit = 8, signal) {
  const url = 'http://search.kuwo.cn/r.s?all=' + encodeURIComponent(keyword)
    + '&ft=music&itemset=web_2013&client=kt&pn=0&rn=' + limit + '&rformat=json&encoding=utf8';
  const text = (await proxyFetch(url, { referer: KW_REF, headers: { 'user-agent': UA }, timeout: 9000, signal })).text;
  const data = looseJSON(text) || {};
  const clean = (s) => String(s || '').replace(/&nbsp;|&amp;nbsp;|<[^>]+>/g, '').trim();
  return (data.abslist || []).map((it) => ({
    rid: String(it.MUSICRID || '').replace('MUSIC_', ''),
    name: clean(it.SONGNAME),
    artist: clean(it.ARTIST),
    duration: Number(it.DURATION || 0) * 1000,
    coverRaw: it.web_albumpic_short || it.PICPATH || it.albumpic || '',
  })).filter((x) => x.rid);
}

function kwCoverUrl(raw) {
  if (!raw) return '';
  return /^https?:\/\//i.test(raw) ? raw : `https://img1.kuwo.cn/star/albumcover/${raw}`;
}

const artistParts = (s) => String(s || '').split(/[\/、,，;；&]+/).map((x) => x.trim()).filter(Boolean);

/**
 * 在酷我曲库里找「同一首歌」并用酷我车机链接播放。
 * 匹配准则：校验歌名、歌手和时长，优先选择有时长且最接近原曲的结果。
 */
export async function matchKuwoTrack(track, br = '128kmp3', signal) {
  const mk = `kwmatch:${track.name}:${track.artist}:${Number(track.duration || 0)}:${br}`;
  const hit = cached(urlCache, mk, CACHE_TTL);
  if (hit) return hit;
  const bad = cached(badCache, mk, BAD_TTL);
  if (bad) throw new Error(bad.msg);

  const a0 = artistParts(track.artist)[0] || track.artist || '';
  const keywords = a0 ? [`${track.name} ${a0}`, track.name] : [track.name];
  let best = null;
  let bestDiff = Infinity;

  for (const kw of keywords) {
    try {
      const list = await kuwoSearchLight(kw, 10, signal);
      for (const c of list) {
        if (!matchesSourceTrack(c, track)) continue;
        const difference = c.duration > 0 ? Math.abs(c.duration - track.duration) : Infinity;
        if (!best || difference < bestDiff) { bestDiff = difference; best = c; }
      }
    } catch { checkAbort(signal); /* 换下一个关键词 */ }
    if (bestDiff <= 2000) break;
  }

  if (!best) {
    const msg = '酷我曲库未找到匹配版本';
    putCache(badCache, mk, { msg });
    throw new Error(msg);
  }

  const res = await kuwoCarUrl(best.rid, br, signal);
  const out = { ...res, matchedKw: best, cover: kwCoverUrl(best.coverRaw) };
  putCache(urlCache, mk, out);
  return out;
}

/** 星海酷狗：mainHash 必须小写，带 albumId 与 quality */
async function kxwaKugou(track, quality = '128k', signal) {
  const mainHash = String(track.extra?.hash || track.extra?.FileHash || track.id || '').toLowerCase();
  if (!mainHash) throw new Error('酷狗曲目缺少 hash');
  const ck = `kgxh:${mainHash}:${quality}`;
  const bad = cached(badCache, ck, BAD_TTL);
  if (bad) throw new Error(bad.msg);
  const albumId = String(track.extra?.albumId || track.extra?.album_id || track.extra?.albumid || '0');
  const q = ['320k', 'flac', '192k', '128k'].includes(quality) ? quality : '128k';
  const api = `${KXWA}?source=kg&mainHash=${encodeURIComponent(mainHash)}&albumId=${encodeURIComponent(albumId)}`
    + `&quality=${encodeURIComponent(q)}&name=${encodeURIComponent(track.name || '')}&singer=${encodeURIComponent(track.artist || '')}`;
  const j = await proxyJSON(api, { referer: 'https://yy.kxwa.top/', headers: { 'user-agent': UA }, timeout: 10000, signal });
  if (Number(j?.code) === 200 && j?.url) return { url: streamUrl(j.url, 'https://www.kugou.com/'), rawUrl: j.url };
  const msg = j?.msg || '星海酷狗未返回地址';
  putCache(badCache, ck, { msg });
  throw new Error(msg);
}

/** 星海咪咕：mid 传 copyrightId */
async function kxwaMigu(track, quality = '128k', signal) {
  const mid = String(track.extra?.copyrightId || track.id || '');
  if (!mid) throw new Error('咪咕曲目缺少 copyrightId');
  const ck = `mgxh:${mid}:${quality}`;
  const bad = cached(badCache, ck, BAD_TTL);
  if (bad) throw new Error(bad.msg);
  const q = ['128k', '320k', 'flac'].includes(quality) ? quality : '128k';
  const api = `${KXWA}?source=mg&mid=${encodeURIComponent(mid)}&quality=${q}`
    + `&name=${encodeURIComponent(track.name || '')}&singer=${encodeURIComponent(track.artist || '')}`;
  const j = await proxyJSON(api, { referer: 'https://yy.kxwa.top/', headers: { 'user-agent': UA }, timeout: 10000, signal });
  if (Number(j?.code) === 200 && j?.url) return { url: streamUrl(j.url, 'https://music.migu.cn/'), rawUrl: j.url };
  const msg = j?.msg || '星海咪咕未返回地址';
  putCache(badCache, ck, { msg });
  throw new Error(msg);
}

/** 遇风 QQ 解析：mid 传 songmid，type 标准/高品/无损 */
async function yuafengQQ(track, high = false, signal) {
  const mid = String(track.extra?.songmid || track.id || '');
  if (!mid) throw new Error('QQ 曲目缺少 songmid');
  const type = high ? '高品' : '标准';
  const ck = `yf:${mid}:${type}`;
  const hit = cached(urlCache, ck, CACHE_TTL);
  if (hit) return hit;
  const bad = cached(badCache, ck, BAD_TTL);
  if (bad) throw new Error(bad.msg);
  const api = `${YF}?type=${encodeURIComponent(type)}&mid=${encodeURIComponent(mid)}&apikey=${YF_KEY}`;
  const j = await proxyJSON(api, { headers: { 'user-agent': UA }, timeout: 10000, signal });
  const u = j?.data?.music || '';
  if (Number(j?.code) === 0 && /^https?:\/\//i.test(u)) {
    const res = { url: streamUrl(u, 'https://y.qq.com/'), rawUrl: u };
    putCache(urlCache, ck, res);
    return res;
  }
  const msg = j?.msg || 'QQ 遇风解析未返回地址';
  putCache(badCache, ck, { msg });
  throw new Error(msg);
}

/* ---------------- 链路执行 ---------------- */

/**
 * 用某个洛雪音源配置解析一个曲目。
 * @param {string} lxId LX_SOURCES 的 id
 * @param {object} track 统一曲目模型 { id, source, name, artist, duration, extra }
 * @param {object} opts { quality }
 * @returns {Promise<{url, rawUrl, via, lxId, lxName}>}
 */
export async function resolveByLx(lxId, track, opts = {}) {
  const chainsMap = LX_CHAINS_MAP[lxId];
  if (!chainsMap) throw new Error(`未知洛雪音源：${lxId}`);
  // 非五主流平台（如聚合站、Hi歌曲）默认走酷我曲库按歌名+歌手+时长匹配链路
  const list = chainsMap[track.source]?.length ? chainsMap[track.source] : ['kw-match'];

  const q = opts.quality || 'standard';
  const errs = [];
  // 多个链路顺序尝试，单个链路超时控制在 12s 内（kuwo 最快，酷狗/QQ 次之）
  const tried = opts._triedSteps instanceof Set ? opts._triedSteps : null;
  for (const step of list) {
    if (opts.signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
    if (tried && tried.has(step)) continue;
    if (tried) tried.add(step);
    const controller = new AbortController();
    const { signal } = controller;
    const abort = () => controller.abort(opts.signal.reason);
    opts.signal?.addEventListener('abort', abort, { once: true });
    let timer;
    try {
      const task = (async () => {
        switch (step) {
          case 'kw-car':
            return kuwoCarUrl(track.extra?.rid || track.id, '128kmp3', signal);
          case 'kw-car-hq':
            return kuwoCarUrl(track.extra?.rid || track.id, (q === 'exhigh' || q === 'lossless' || q === 'higher') ? '320kmp3' : '128kmp3', signal);
          case 'kw-match':
          case 'netease-car':
            return matchKuwoTrack(track, (q === 'exhigh' || q === 'lossless') ? '320kmp3' : '128kmp3', signal);
          case 'kg-xh':
            return kxwaKugou(track, '128k', signal);
          case 'mg-xh':
            return kxwaMigu(track, '128k', signal);
          case 'tx-yf':
            return yuafengQQ(track, false, signal);
          case 'tx-yf-hq':
            return yuafengQQ(track, true, signal);
          default:
            return null;
        }
      })();
      const timeoutMs = Number(opts.stepTimeout) > 0 ? Number(opts.stepTimeout) : 8000;
      const res = await Promise.race([
        task,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const error = new Error('链路响应超时');
            controller.abort(error);
            reject(error);
          }, timeoutMs);
        }),
      ]);
      checkAbort(signal);
      if (res?.url) {
        const meta = LX_SOURCES.find((s) => s.id === lxId);
        const result = { ...res, via: step, lxId, lxName: meta ? meta.name : lxId };
        if (!opts.accept) return result;
        const accepted = await opts.accept(result, signal);
        checkAbort(signal);
        if (accepted) return accepted;
      }
    } catch (e) {
      checkAbort(opts.signal);
      errs.push(e?.message || '解析失败');
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', abort);
    }
  }
  throw new Error(errs[0] || `洛雪音源 ${lxId} 解析失败`);
}

/**
 * 跨所有「已启用的洛雪音源」按顺序尝试解析（用于原生平台失败的兜底）。
 */
const automaticRequests = createSharedRequests();

export function resolveByAnyEnabledLx(track, enabledIds, opts = {}) {
  const ids = (Array.isArray(enabledIds) ? enabledIds : []).filter((id) => isLxSourceId(id));
  if (opts.accept) return resolveAutomatic(track, ids, opts);
  const extra = track.extra || {};
  const key = JSON.stringify([
    ids, opts.quality || 'standard', opts.stepTimeout || 8000, opts.totalTimeout || 22000,
    track.source, track.id, track.variant, track.name, track.artist, track.duration,
    extra.rid, extra.hash, extra.FileHash, extra.albumId, extra.album_id, extra.albumid,
    extra.copyrightId, extra.songmid,
  ]);
  return automaticRequests(key, (signal) => resolveAutomatic(track, ids, { ...opts, signal }), opts.signal)
    .then((result) => ({ ...result }));
}

async function resolveAutomatic(track, ids, opts) {
  const errs = [];
  const triedSteps = new Set();
  const totalBudget = Number(opts.totalTimeout) > 0 ? Number(opts.totalTimeout) : 22000;
  const startedAt = Date.now();
  for (const id of ids) {
    if (opts.signal?.aborted) throw new DOMException('请求已取消', 'AbortError');
    if (Date.now() - startedAt > totalBudget) {
      errs.push('洛雪音源整体解析超时');
      break;
    }
    const remain = Math.max(2000, totalBudget - (Date.now() - startedAt));
    let timer;
    const chain = new AbortController();
    const stop = () => chain.abort();
    opts.signal?.addEventListener('abort', stop, { once: true });
    try {
      return await Promise.race([
        resolveByLx(id, track, { ...opts, signal: chain.signal, _triedSteps: triedSteps }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            chain.abort();
            reject(new Error('洛雪解析整体超时'));
          }, remain);
        }),
      ]);
    } catch (e) {
      errs.push(e?.message || '');
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', stop);
    }
  }
  throw new Error(errs.filter(Boolean).pop() || '所有洛雪音源均未解析成功');
}
