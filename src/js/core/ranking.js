/**
 * core/ranking.js — 搜索结果的去重与排序
 *
 * 两个问题：
 *   1. 同一首歌在多个平台各有一条，歌名/专辑/歌手都一样 → 只留一条
 *   2. 现场版、翻唱、纯音乐、DJ 版混在原曲中间 → 全部沉到后面
 *
 * 去重时选谁留下，按这个优先级：
 *   用户偏好的音源 > 网易云 > QQ 音乐 > 其它（按平台顺序）
 *   同一个平台内部则保留原曲（没有变体标记的那条）。
 */

/** 变体标记：命中任意一个就认为不是原曲 */
const VARIANT_PATTERNS = [
  /纯音乐/i,
  /instrumental/i,
  /伴奏/i,
  /钢琴版/i,
  /吉他版/i,
  /翻唱/i,
  /cover/i,
  /\blive\b/i,
  /现场/i,
  /演唱会/i,
  /dj\s*版?/i,
  /\bremix\b/i,
  /remix/i,
  /extended/i,
  /extended\s*mix/i,
  /电影剪辑/i,
  /影视剪辑/i,
  /高音质/i,
  /无损/i,
  /消音/i,
  /人声消除/i,
  /加速/i,
  /慢速/i,
  /八音盒/i,
  /钢琴/i,
  /\bbeat\b/i,
  /铃声/i,
  /彩铃/i,
  /版$/,
];

/** 歌名里的括号内容 */
const BRACKET_RE = /[（(\[【][^）)\]】]{0,20}[）)\]】]/g;

/** 常用繁简字对（成对 [繁, 简] 列表，避免错位），用于搜索歌名/歌手比对 */
const SIMP_PAIRS = [
  ['採', '采'], ['樂', '乐'], ['愛', '爱'], ['聽', '听'], ['時', '时'], ['後', '后'],
  ['這', '这'], ['個', '个'], ['們', '们'], ['沒', '没'], ['見', '见'], ['說', '说'],
  ['話', '话'], ['開', '开'], ['關', '关'], ['門', '门'], ['問', '问'], ['間', '间'],
  ['聲', '声'], ['長', '长'], ['風', '风'], ['雲', '云'], ['電', '电'], ['車', '车'],
  ['馬', '马'], ['鳥', '鸟'], ['魚', '鱼'], ['龍', '龙'], ['飛', '飞'], ['機', '机'],
  ['場', '场'], ['國', '国'], ['語', '语'], ['學', '学'], ['經', '经'], ['線', '线'],
  ['現', '现'], ['實', '实'], ['夢', '梦'], ['溫', '温'], ['陽', '阳'], ['紅', '红'],
  ['藍', '蓝'], ['綠', '绿'], ['黃', '黄'], ['萬', '万'], ['強', '强'], ['質', '质'],
  ['遠', '远'], ['東', '东'], ['錄', '录'], ['無', '无'], ['損', '损'], ['為', '为'],
  ['麼', '么'], ['與', '与'], ['戀', '恋'], ['謝', '谢'], ['讓', '让'], ['認', '认'],
  ['識', '识'], ['記', '记'], ['詩', '诗'], ['詞', '词'], ['謊', '谎'], ['講', '讲'],
  ['讀', '读'], ['書', '书'], ['畫', '画'], ['圖', '图'], ['視', '视'], ['頻', '频'],
  ['訊', '讯'], ['號', '号'], ['碼', '码'], ['頭', '头'], ['髮', '发'], ['發', '发'],
  ['覺', '觉'], ['動', '动'], ['靜', '静'], ['淚', '泪'], ['傷', '伤'], ['難', '难'],
  ['過', '过'], ['還', '还'], ['會', '会'], ['來', '来'], ['從', '从'], ['離', '离'],
  ['別', '别'], ['懷', '怀'], ['舊', '旧'], ['歲', '岁'], ['獨', '独'], ['憂', '忧'],
  ['鬱', '郁'], ['偽', '伪'], ['淺', '浅'], ['寬', '宽'], ['熱', '热'], ['塵', '尘'],
  ['樹', '树'], ['葉', '叶'], ['鳳', '凤'], ['鶴', '鹤'], ['鷹', '鹰'], ['鴿', '鸽'],
  ['蟬', '蝉'], ['螢', '萤'], ['燈', '灯'], ['橋', '桥'], ['鄉', '乡'], ['飯', '饭'],
  ['湯', '汤'], ['鍋', '锅'], ['錢', '钱'], ['銀', '银'], ['鐵', '铁'], ['鋼', '钢'],
  ['劍', '剑'], ['槍', '枪'], ['砲', '炮'], ['彈', '弹'], ['灣', '湾'], ['島', '岛'],
  ['鏡', '镜'], ['鐘', '钟'], ['錶', '表'], ['鎖', '锁'], ['鑰', '钥'], ['隨', '随'],
  ['應', '应'], ['該', '该'], ['須', '须'], ['當', '当'], ['終', '终'], ['於', '于'],
  ['並', '并'], ['僅', '仅'], ['卻', '却'], ['將', '将'], ['極', '极'], ['盡', '尽'],
  ['類', '类'], ['種', '种'], ['樣', '样'], ['級', '级'], ['階', '阶'], ['層', '层'],
  ['數', '数'], ['計', '计'], ['設', '设'], ['備', '备'], ['裝', '装'], ['系', '系'],
  ['統', '统'], ['網', '网'], ['絡', '络'], ['資', '资'], ['庫', '库'], ['檔', '档'],
  ['頁', '页'], ['欄', '栏'], ['連', '连'], ['結', '结'], ['構', '构'], ['組', '组'],
  ['織', '织'], ['團', '团'], ['隊', '队'], ['員', '员'], ['眾', '众'], ['觀', '观'],
  ['調', '调'], ['節', '节'], ['韻', '韵'], ['響', '响'], ['鍵', '键'], ['盤', '盘'],
  ['鈴', '铃'], ['優', '优'], ['勝', '胜'], ['勢', '势'], ['單', '单'],
];
const TRAD_TO_SIMP = new Map(SIMP_PAIRS);

/** 把常用繁体字转成简体（用于歌名/歌手/搜索词匹配，不影响展示文案） */
export function toSimplified(str) {
  const s = String(str || '');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    out += TRAD_TO_SIMP.get(s[i]) || s[i];
  }
  return out;
}

/** 匹配比对用的紧凑归一：简繁统一 + 小写 + 去空格标点 */
function compactText(s) {
  return toSimplified(String(s || ''))
    .toLowerCase()
    .replace(/[\s\-_·・,，.。、/\\|:：;；!！?？'‘’"“”（）()\[\]【】]+/g, '');
}

/** 二字元 Dice 相似度（0~1），用于歌名模糊匹配 */
function dice(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const map = new Map();
  for (let i = 0; i < a.length - 1; i++) {
    const k = a.slice(i, i + 2);
    map.set(k, (map.get(k) || 0) + 1);
  }
  let hit = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const k = b.slice(i, i + 2);
    const c = map.get(k) || 0;
    if (c > 0) { hit++; map.set(k, c - 1); }
  }
  return (2 * hit) / (a.length + b.length - 2);
}

/**
 * 结果与搜索词的歌名匹配分（分越高越靠前）：
 *   1200 歌名主名与关键词完全一致（简繁归一后）
 *   1000 歌名包含关键词（或关键词包含歌名主名且歌手也命中）
 *    850 关键词的各分词都出现在「歌名 + 歌手」中（如「采石 万能青年旅店」）
 *      0 其它（与关键词基本无关的结果，如搜「河北墨麒麟」出「星夜」）
 */
export function queryMatchScore(track, query) {
  const q = compactText(query);
  if (!q) return 0;
  const mainName = compactText(baseName(track?.name));
  const fullName = compactText(track?.name);
  const artist = compactText(String(track?.artist || '').split('/')[0]);

  if (mainName && (mainName === q || fullName === q)) return 1200;
  if (mainName.length >= 2 && (mainName.includes(q) || fullName.includes(q))) {
    // 歌名包含搜索词，但歌名比搜索词长太多时略降分（防止泛词霸榜）
    const extra = mainName.length - q.length;
    return extra <= 4 ? 1000 : 920;
  }
  if (mainName.length >= 2 && q.includes(mainName)) {
    const rest = q.replace(mainName, '');
    // 剩余部分命中歌手（如搜「万能青年旅店 采石」「采石 万青」）
    if (rest && artist && (artist.includes(rest) || rest.includes(artist) || dice(artist, rest) >= 0.6)) return 1000;
  }

  const tokens = String(query || '').split(/[\s,，、/|]+/).map(compactText).filter(Boolean);
  if (tokens.length >= 2) {
    const allIn = tokens.every((tk) => mainName.includes(tk) || fullName.includes(tk) || artist.includes(tk));
    if (allIn) {
      const inName = tokens.some((tk) => mainName.includes(tk));
      return inName ? 860 : 820;
    }
  }
  return 0;
}

/**
 * 判定是不是「非原曲」。
 * 返回 { variant: bool, reason: string }
 */
export function variantInfo(track) {
  const name = String(track?.name || '');
  const album = String(track?.album || '');
  const artist = String(track?.artist || '');

  // 括号里写了这些词，一定是变体
  const brackets = name.match(BRACKET_RE) || [];
  for (const b of brackets) {
    for (const re of VARIANT_PATTERNS) {
      if (re.test(b)) return { variant: true, reason: b };
    }
  }

  // 歌名整体命中
  for (const re of VARIANT_PATTERNS) {
    if (re.test(name)) return { variant: true, reason: name };
  }

  // 专辑名带这些词，多半是现场/合辑版本
  if (album) {
    for (const re of [/\blive\b/i, /现场/i, /演唱会/i, /精选/i, /合辑/i, /翻唱/i, /dj/i, /remix/i]) {
      if (re.test(album)) return { variant: true, reason: album };
    }
  }

  // 歌手名带「翻唱」「Cover」之类
  if (artist && /(翻唱|cover\s*band|原唱)/i.test(artist)) {
    return { variant: true, reason: artist };
  }

  return { variant: false, reason: '' };
}

/** 把歌名里的括号内容去掉，得到「可用于比对的主名」 */
export function baseName(name) {
  return String(name || '').replace(BRACKET_RE, ' ').replace(/\s+/g, ' ').trim();
}

/** 归一化：去空格、去括号内容、小写、去常见噪声词 */
function normKey(s) {
  return toSimplified(String(s || ''))
    .toLowerCase()
    .replace(/[\s\-_·・,，.。、/\\|]+/g, '')
    .replace(/(官方|完整版|高音质|无损|hi-?res|remaster(ed)?)/g, '');
}

/**
 * 去重键：主名 + 歌手 + 专辑。
 * 三个都相同基本就是同一条。
 */
export function dedupeKey(track) {
  const name = normKey(baseName(track.name));
  const artist = normKey(String(track.artist || '').split('/')[0]);
  const album = normKey(track.album || '');
  return `${name}|${artist}|${album}`;
}

/** 宽松键：主名 + 歌手，用来识别「专辑名不同但其实是同一首」 */
export function looseKey(track) {
  const name = normKey(baseName(track.name));
  const artist = normKey(String(track.artist || '').split('/')[0]);
  return `${name}|${artist}`;
}

/**
 * 音源优先级：数字越小越优先。
 * 偏好音源排最前，然后网易云、QQ，最后其它。
 */
export function sourceRank(track, prefSources = []) {
  const src = track.source;
  const list = (Array.isArray(prefSources) && prefSources.length)
    ? prefSources
    : ['netease', 'qq', 'kuwo', 'kugou', 'migu'];
  const pi = list.indexOf(src);
  if (pi >= 0) return pi;
  const base = list.length + 10;
  if (src === 'netease') return base + 1;
  if (src === 'qq') return base + 2;
  if (src === 'kuwo') return base + 3;
  if (src === 'kugou') return base + 4;
  if (src === 'migu') return base + 5;
  if (src === 'bilibili') return base + 6;
  if (src === 'higequ') return base + 7;
  return base + 9;   // 聚合站
}

/**
 * 组内封面优先级：网易云 → QQ → 任意有封面的平台（酷我等源搜索常返回空封面，不能直接用 primary 的封面）。
 */
function pickGroupCover(tracks) {
  return (
    tracks.find((t) => t.source === 'netease' && t.cover)?.cover ||
    tracks.find((t) => t.source === 'qq' && t.cover)?.cover ||
    tracks.find((t) => t.cover)?.cover ||
    ''
  );
}

/**
 * 去重 + 排序。
 * @param {Array} list 原始结果
 * @param {Array} prefSources 用户偏好的音源
 */
export function dedupeAndRank(list, prefSources = [], query = '') {
  const seen = new Map();   // dedupeKey -> track
  const loose = new Map();  // looseKey -> dedupeKey

  for (const t of list) {
    if (!t) continue;
    const dk = dedupeKey(t);
    const prev = seen.get(dk);
    if (prev) {
      // 已有一条，留更好的那条
      if (betterThan(t, prev, prefSources)) seen.set(dk, t);
      continue;
    }
    // 宽松比对：主名+歌手相同但专辑不同，很可能是同一条
    const lk = looseKey(t);
    const linked = loose.get(lk);
    if (linked && seen.has(linked)) {
      const prev2 = seen.get(linked);
      if (betterThan(t, prev2, prefSources)) seen.set(linked, t);
      continue;
    }
    seen.set(dk, t);
    loose.set(lk, dk);
  }

  const out = Array.from(seen.values());

  // 排序：先按与搜索词的歌名匹配度分档，同档内原曲优先，再按音源优先级
  out.sort((a, b) => {
    const qa = Math.floor(queryMatchScore(a, query) / 100);
    const qb = Math.floor(queryMatchScore(b, query) / 100);
    if (qa !== qb) return qb - qa;

    const va = variantInfo(a).variant ? 1 : 0;
    const vb = variantInfo(b).variant ? 1 : 0;
    if (va !== vb) return va - vb;

    const qsA = queryMatchScore(a, query);
    const qsB = queryMatchScore(b, query);
    if (qsA !== qsB) return qsB - qsA;

    const ra = sourceRank(a, prefSources);
    const rb = sourceRank(b, prefSources);
    if (ra !== rb) return ra - rb;

    // 同优先级：原曲度高的、名字更短的排前面
    const la = baseName(a.name).length;
    const lb = baseName(b.name).length;
    if (la !== lb) return la - lb;
    return String(a.name).localeCompare(String(b.name));
  });

  return out;
}

/**
 * 把多平台结果合并成「一首歌一组」（搜索页：一首歌一行 + 多平台来源）。
 * 同一首歌的不同版本（Live、翻唱、伴奏…）各自成组，并沉到原曲之后。
 * 每组内 tracks 按音源优先级排序，primary 是默认播放的那条。
 */
export function groupResults(list, prefSources = [], query = '') {
  const groups = new Map();
  for (const t of list) {
    if (!t) continue;
    const v = variantInfo(t);
    const nameKey = normKey(baseName(t.name));
    let artistKey = normKey(String(t.artist || '').split('/')[0]);
    const key = v.variant
      ? `v|${nameKey}|${artistKey}|${normKey(t.name)}`
      : `o|${nameKey}|${artistKey}`;
    let g = groups.get(key);
    // B 站没识别出歌手时：仅当视频原始标题里提到了组歌手名，才并入该同名组（避免把别人的同名曲并进来）
    if (!g && !v.variant && t.source === 'bilibili' && nameKey && t.extra?.artistUnknown) {
      const rawTitle = toSimplified(String(t.extra?.rawTitle || ''));
      for (const cand of groups.values()) {
        if (!cand.variant && normKey(cand.name) === nameKey
            && cand.artist && rawTitle.includes(toSimplified(String(cand.artist).split('/')[0]))) {
          g = cand;
          break;
        }
      }
    }
    if (!g) {
      g = { key, variant: v.variant, name: baseName(t.name) || t.name, artist: t.artist || '', tracks: [] };
      groups.set(key, g);
    }
    // 同一音源只留一条：音源内部按 betterThan 选更好的
    t.__qscore = queryMatchScore(t, query);
    const at = g.tracks.findIndex((x) => x.source === t.source);
    if (at >= 0) {
      if (betterThan(t, g.tracks[at], prefSources)) g.tracks[at] = t;
    } else {
      g.tracks.push(t);
    }
  }
  const out = Array.from(groups.values());
  for (const g of out) {
    g.tracks.sort((a, b) => {
      // 组内默认版本：先看是否与搜索词精准同名（B 站视频标题没匹配上时不抢在歌名完全匹配的前面），再按音源优先级
      const qa = query ? (queryMatchScore(a, query) >= 1000 ? 1 : 0) : 0;
      const qb = query ? (queryMatchScore(b, query) >= 1000 ? 1 : 0) : 0;
      if (qa !== qb) return qb - qa;
      return sourceRank(a, prefSources) - sourceRank(b, prefSources);
    });
    g.cover = pickGroupCover(g.tracks);
    g.qscore = queryMatchScore(g.tracks[0] || g, query);
    if (query && g.qscore === 0) {
      // 组名本身与搜索词匹配时也认（例如组内 primary 标题带后缀但组名匹配）
      const dummy = { name: g.name, artist: g.artist };
      g.qscore = queryMatchScore(dummy, query);
    }
    g.primary = { ...g.tracks[0], cover: g.cover || g.tracks[0].cover };
  }
  out.sort((a, b) => {
    const qa = Math.floor((a.qscore || 0) / 100);
    const qb = Math.floor((b.qscore || 0) / 100);
    if (qa !== qb) return qb - qa;
    if (a.variant !== b.variant) return a.variant ? 1 : -1;
    if ((a.qscore || 0) !== (b.qscore || 0)) return (b.qscore || 0) - (a.qscore || 0);
    const ra = sourceRank(a.primary, prefSources);
    const rb = sourceRank(b.primary, prefSources);
    if (ra !== rb) return ra - rb;
    const la = normKey(a.name).length;
    const lb = normKey(b.name).length;
    if (la !== lb) return la - lb;
    return String(a.name).localeCompare(String(b.name));
  });
  return out;
}

/** a 是否比 b 更值得保留 */
function betterThan(a, b, prefSources) {
  const va = variantInfo(a).variant;
  const vb = variantInfo(b).variant;
  if (va !== vb) return !va;               // 原曲优先
  const ra = sourceRank(a, prefSources);
  const rb = sourceRank(b, prefSources);
  if (ra !== rb) return ra < rb;
  // 同源时专辑更完整的保留（有专辑名说明是正式版本）
  const aa = a.album ? 1 : 0;
  const ab = b.album ? 1 : 0;
  if (aa !== ab) return aa > ab;
  return baseName(a.name).length < baseName(b.name).length;
}
