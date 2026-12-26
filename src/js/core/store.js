/**
 * store.js — 全局状态 + localStorage 持久化 + 轻量事件总线
 */

const STORAGE_KEY = 'bmfm:state:v1';

export const SOURCES = {
  netease: { name: '网易云音乐', short: '网易云', color: '#c20c0c', logo: '网' },
  qq: { name: 'QQ 音乐', short: 'QQ', color: '#1aab5a', logo: 'Q' },
  kugou: { name: '酷狗音乐', short: '酷狗', color: '#1e6fff', logo: '酷' },
  kuwo: { name: '酷我音乐', short: '酷我', color: '#ff7500', logo: 'K' },
  migu: { name: '咪咕音乐', short: '咪咕', color: '#e6005c', logo: '咪' },
  bilibili: { name: '哔哩哔哩音频', short: 'B站', color: '#ff6699', logo: 'B' },
  gequbao: { name: '歌曲宝', short: '歌曲宝', color: '#31c27c', logo: '宝', aggregator: true },
  xiagebao: { name: '下歌宝', short: '下歌宝', color: '#0aa1ed', logo: '下', aggregator: true },
  gequhai: { name: '歌曲海', short: '歌曲海', color: '#2b6cb0', logo: '海', aggregator: true },
  higequ: { name: 'Hi 歌曲', short: 'Hi歌曲', color: '#a05a2c', logo: 'Hi' },
  local: { name: '本地文件', short: '本地', color: '#0b57d0', logo: '本' },
};

/** 偏好曲风：key 用于存储，q 是实际丢给搜索引擎的关键词 */
export const GENRES = [
  { key: 'cn', name: '华语流行', q: '华语流行' },
  { key: 'en', name: '欧美流行', q: '欧美流行' },
  { key: 'jp', name: '日语', q: '日语歌曲' },
  { key: 'kr', name: '韩语', q: '韩语歌曲' },
  { key: 'rock', name: '摇滚', q: '摇滚' },
  { key: 'folk', name: '民谣', q: '民谣' },
  { key: 'electronic', name: '电子', q: '电子音乐' },
  { key: 'rap', name: '说唱', q: '说唱' },
  { key: 'guofeng', name: '古风', q: '古风' },
  { key: 'jazz', name: '爵士', q: '爵士乐' },
  { key: 'rnb', name: 'R&B', q: 'R&B' },
  { key: 'acg', name: 'ACG', q: '动漫歌曲' },
  { key: 'cantonese', name: '粤语', q: '粤语经典' },
  { key: 'piano', name: '纯音乐', q: '纯音乐' },
];

export const ALL_SOURCE_KEYS = Object.keys(SOURCES);

/** 第三方聚合站：能拿到转存的完整音频，适合在会员曲目上兜底 */
export const AGG_SOURCE_KEYS = ['gequbao', 'xiagebao', 'gequhai'];

/** 平台账号可绑定的平台（本地与聚合站都不需要绑定） */
export const BINDABLE_SOURCES = ALL_SOURCE_KEYS.filter(
  (k) => k !== 'local' && !SOURCES[k].aggregator,
);

const DEFAULT_STATE = {
  version: 1,
  settings: {
    theme: 'system',        // light | dark | system
    accent: 'blue',
    quality: 'standard',    // standard | higher | exhigh | lossless
    volume: 0.8,
    muted: false,
    repeat: 'off',          // off | all | one
    shuffle: false,
    enabledSources: ['netease', 'qq', 'kugou', 'kuwo', 'migu', 'bilibili', 'higequ', 'gequbao', 'xiagebao', 'gequhai'],
    autoNext: true,
    searchLimit: 30,
    proxyPrefix: '/api',
    apiBases: { netease: '', qq: '', kugou: '', kuwo: '', migu: '', bilibili: '' },
    showLyrics: true,
    animations: true,
    // 偏好的音源：非空时搜索与换源都优先走这些平台
    prefSources: ['netease', 'qq', 'kuwo', 'kugou', 'migu'],
    // 洛雪音源（lx-music-source）：原生解析失败时的优先换源链
    lxEnabled: true,
    enabledLxSources: ['xinghai', 'jiexiang', 'xinglan', 'yuningxi', 'huibq', 'doubao', 'qdy', 'qingliang', 'suyin', 'huanyin', 'flower', 'grass', 'fish', 'hyw', 'changqing', 'helloworld', 'feichangdao', 'juhe'],
    lxSourceOrder: [],
    // 搜索出结果后后台预检可播放性；以及是否把无法播放的曲目隐藏起来
    precheckEnabled: true,
    searchShowLx: true,
    hideUnplayable: false,
    // 偏好的曲风：随便听听按这些关键词抓歌
    prefGenres: [],
    // 已下载到本机的曲目索引（仅下载成功且文件确认存在的）
    downloads: [],
    // 正在下载中的任务（确认成功后才移入 downloads）
    downloadTasks: [],
    // 上次检查更新的时间戳，避免每次启动都请求
    lastUpdateCheck: 0,
    // 全屏播放页样式：blur 模糊封面 / gradient 渐变 / plain 纯色
    npStyle: 'blur',
    // 全屏播放页歌词字号（px）
    npFontSize: 16,
    // 桌面歌词开关
    deskLyrics: false,
    deskLyricsColor: '#ffffff',
    deskLyricsAlpha: 0.9,
    deskLyricsDraggable: false,
    // 播放器样式：classic 经典 / minimal 极简
    playerStyle: 'classic',
    // 外语歌词自动翻译（Bing）
    translateLyrics: true,
  },
  accounts: {},
  liked: [],
  playlists: [],
  queue: [],
  queueIndex: -1,
  recent: [],
  recentSearches: [],
  stats: { plays: 0, since: Date.now() },
};

function deepMerge(base, patch) {
  if (Array.isArray(patch)) return patch.slice();
  if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
    const out = Array.isArray(base) ? {} : { ...(base || {}) };
    for (const k of Object.keys(patch)) {
      out[k] = deepMerge(base ? base[k] : undefined, patch[k]);
    }
    return out;
  }
  return patch === undefined ? base : patch;
}

/* --------------------------------------------------------------------------
   双通道持久化
   · localStorage：网页版与 APK 都可用，按 origin 隔离
   · BMFMAndroid.saveStore：APK 原生 SharedPreferences，origin 变了也不会丢
   -------------------------------------------------------------------------- */
const NATIVE_BRIDGE = () => {
  try {
    const b = window.BMFMAndroid;
    return (b && typeof b.loadStore === 'function') ? b : null;
  } catch {
    return null;
  }
};

function readNative() {
  const bridge = NATIVE_BRIDGE();
  if (!bridge) return null;
  try {
    const raw = bridge.loadStore();
    if (!raw || raw.length < 2) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function load() {
  const native = readNative();
  const local = readLocal();

  let best = null;
  if (native && local) {
    // 两边都有时取写入时间更新的那一份
    best = (Number(native._savedAt) || 0) >= (Number(local._savedAt) || 0) ? native : local;
  } else {
    best = native || local;
  }

  if (!best) return structuredClone(DEFAULT_STATE);
  try {
    const st = migrate(deepMerge(structuredClone(DEFAULT_STATE), best));
    if (!Array.isArray(st.settings.prefSources) || !st.settings.prefSources.length) {
      st.settings.prefSources = DEFAULT_STATE.settings.prefSources.slice();
    }
    return st;
  } catch (e) {
    console.warn('[store] 数据损坏，使用默认状态', e);
    return structuredClone(DEFAULT_STATE);
  }
}

/**
 * 版本迁移：老用户的状态里补上新增的音源（只补一次，之后用户自己关掉不会再被打开）。
 */
function migrate(state) {
  if (!state || typeof state !== 'object') return state;
  const s = state.settings;
  if (s && Array.isArray(s.enabledSources) && !state._migSources) {
    state._migSources = true;
    for (const k of ['higequ']) {
      if (SOURCES[k] && !s.enabledSources.includes(k)) s.enabledSources.push(k);
    }
  }
  return state;
}

export class Store {
  constructor() {
    this.state = load();
    this._listeners = new Map();
    this._saveTimer = null;
  }

  /* ---------- 订阅 ---------- */
  on(event, fn) {
    if (!this._listeners.has(event)) this._listeners.set(event, new Set());
    this._listeners.get(event).add(fn);
    return () => this._listeners.get(event)?.delete(fn);
  }

  emit(event, payload) {
    this._listeners.get(event)?.forEach((fn) => {
      try { fn(payload); } catch (e) { console.error(`[store] ${event} 处理异常`, e); }
    });
  }

  /* ---------- 原生存储补读 ----------
   * 模块加载时 BMFMAndroid 可能还没注入（取决于 WebView 时机），
   * 所以启动完成后再补一次：谁的时间戳更新就用谁。
   */
  tryRestoreFromNative() {
    const bridge = NATIVE_BRIDGE();
    if (!bridge) return false;

    const native = readNative();
    if (!native) return false;

    const localSaved = Number(this.state._savedAt) || 0;
    const nativeSaved = Number(native._savedAt) || 0;
    if (nativeSaved <= localSaved) return false;

    try {
      this.state = migrate(deepMerge(structuredClone(DEFAULT_STATE), native));
    } catch {
      return false;
    }
    this.flush();
    this.emit('imported', this.state);
    return true;
  }

  /* ---------- 持久化 ---------- */
  save() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.flush(), 400);
  }

  /** 立即落盘：同时写 localStorage 与原生存储 */
  flush() {
    clearTimeout(this._saveTimer);
    this.state._savedAt = Date.now();

    let json;
    try {
      json = JSON.stringify(this.state);
    } catch (e) {
      console.warn('[store] 序列化失败', e);
      return;
    }

    try {
      localStorage.setItem(STORAGE_KEY, json);
    } catch (e) {
      console.warn('[store] localStorage 写入失败（可能超出配额）', e);
      if (this.state.recent.length > 50) {
        this.state.recent = this.state.recent.slice(0, 50);
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state)); } catch { /* noop */ }
      }
    }

    const bridge = NATIVE_BRIDGE();
    if (bridge) {
      try { bridge.saveStore(json); } catch { /* noop */ }
    }
  }

  /* ---------- 设置 ---------- */
  setSettings(patch) {
    // 值没变就别折腾：开关来回点、滑块抖动都会走到这里，
    // 每次都 stringify 全量状态再写两处存储，状态一大就是肉眼可见的卡。
    let changed = false;
    for (const k of Object.keys(patch)) {
      const a = this.state.settings[k];
      const b = patch[k];
      if (JSON.stringify(a) !== JSON.stringify(b)) { changed = true; break; }
    }
    if (!changed) return;

    this.state.settings = deepMerge(this.state.settings, patch);
    // 设置项不是关键数据，交给 debounce 合并写入；
    // 真正退到后台时 onPause 会强制 flush，不会丢。
    this.save();
    this.emit('settings', this.state.settings);
  }

  get settings() {
    return this.state.settings;
  }

  /* ---------- 账号 ---------- */
  getAccount(source) {
    return this.state.accounts[source] || null;
  }

  setAccount(source, data) {
    this.state.accounts[source] = { ...data, updatedAt: Date.now() };
    this.flush();
    this.emit('accounts', this.state.accounts);
  }

  clearAccount(source) {
    delete this.state.accounts[source];
    this.flush();
    this.emit('accounts', this.state.accounts);
  }

  /* ---------- 喜欢 ---------- */
  static keyOf(track) {
    if (!track) return '';
    return `${track.source}:${track.id}`;
  }

  isLiked(track) {
    const k = Store.keyOf(track);
    return this.state.liked.some((t) => Store.keyOf(t) === k);
  }

  toggleLike(track) {
    const k = Store.keyOf(track);
    const idx = this.state.liked.findIndex((t) => Store.keyOf(t) === k);
    let liked;
    if (idx >= 0) {
      this.state.liked.splice(idx, 1);
      liked = false;
    } else {
      this.state.liked.unshift({ ...track, likedAt: Date.now() });
      liked = true;
    }
    this.flush();
    this.emit('liked', this.state.liked);
    return liked;
  }

  /* ---------- 本地歌单 ---------- */
  createPlaylist(name, desc = '') {
    const pl = {
      id: `pl_${Date.now().toString(36)}`,
      name: name || '新建歌单',
      desc,
      cover: '',
      createdAt: Date.now(),
      tracks: [],
    };
    this.state.playlists.unshift(pl);
    this.flush();
    this.emit('playlists', this.state.playlists);
    return pl;
  }

  getPlaylist(id) {
    return this.state.playlists.find((p) => p.id === id) || null;
  }

  updatePlaylist(id, patch) {
    const pl = this.getPlaylist(id);
    if (!pl) return null;
    Object.assign(pl, patch);
    this.flush();
    this.emit('playlists', this.state.playlists);
    return pl;
  }

  deletePlaylist(id) {
    this.state.playlists = this.state.playlists.filter((p) => p.id !== id);
    this.flush();
    this.emit('playlists', this.state.playlists);
  }

  addTracksToPlaylist(id, tracks) {
    const pl = this.getPlaylist(id);
    if (!pl) return 0;
    const existing = new Set(pl.tracks.map(Store.keyOf));
    let added = 0;
    for (const t of tracks) {
      const k = Store.keyOf(t);
      if (existing.has(k)) continue;
      existing.add(k);
      pl.tracks.push(t);
      added++;
    }
    if (!pl.cover && pl.tracks[0]?.cover) pl.cover = pl.tracks[0].cover;
    this.flush();
    this.emit('playlists', this.state.playlists);
    return added;
  }

  removeTrackFromPlaylist(id, track) {
    const pl = this.getPlaylist(id);
    if (!pl) return;
    const k = Store.keyOf(track);
    pl.tracks = pl.tracks.filter((t) => Store.keyOf(t) !== k);
    this.flush();
    this.emit('playlists', this.state.playlists);
  }

  /* ---------- 最近播放 ---------- */
  recordPlay(track) {
    if (!track) return;
    const k = Store.keyOf(track);
    this.state.recent = [track, ...this.state.recent.filter((t) => Store.keyOf(t) !== k)].slice(0, 100);
    this.state.stats.plays = (this.state.stats.plays || 0) + 1;
    this.flush();
    this.emit('recent', this.state.recent);
  }

  clearRecent() {
    this.state.recent = [];
    this.flush();
    this.emit('recent', this.state.recent);
  }

  /* ---------- 搜索历史 ---------- */
  addSearchHistory(q) {
    const s = String(q || '').trim();
    if (!s) return;
    this.state.recentSearches = [s, ...this.state.recentSearches.filter((x) => x !== s)].slice(0, 12);
    this.flush();
  }

  clearSearchHistory() {
    this.state.recentSearches = [];
    this.flush();
    this.emit('searchHistory', []);
  }

  /* ---------- 队列 ---------- */
  setQueue(tracks, index = 0) {
    this.state.queue = (Array.isArray(tracks) ? tracks : []).filter((t) => t && typeof t === 'object').slice();
    const n = this.state.queue.length;
    this.state.queueIndex = n
      ? (Number.isInteger(index) ? Math.max(0, Math.min(n - 1, index)) : 0)
      : -1;
    this.flush();
    this.emit('queue', this.state.queue);
  }

  enqueue(tracks, { next = false } = {}) {
    const list = Array.isArray(tracks) ? tracks : [tracks];
    if (next && this.state.queue.length) {
      this.state.queue.splice(this.state.queueIndex + 1, 0, ...list);
    } else {
      this.state.queue.push(...list);
    }
    this.flush();
    this.emit('queue', this.state.queue);
  }

  removeFromQueue(index) {
    if (index < 0 || index >= this.state.queue.length) return;
    this.state.queue.splice(index, 1);
    if (index < this.state.queueIndex) this.state.queueIndex--;
    else if (index === this.state.queueIndex) {
      this.state.queueIndex = Math.min(this.state.queueIndex, this.state.queue.length - 1);
    }
    this.flush();
    this.emit('queue', this.state.queue);
  }

  clearQueue() {
    this.state.queue = [];
    this.state.queueIndex = -1;
    this.flush();
    this.emit('queue', this.state.queue);
  }

  /* ---------- 数据导入导出 ---------- */
  exportData() {
    return {
      ...this.state,
      exportedAt: new Date().toISOString(),
      app: 'BM Free Music',
    };
  }

  /** 识别导入文件类型：'backup' 全量备份 | 'playlist' 单歌单 | 'invalid' 不认识的格式 */
  classifyImport(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'invalid';
    const backupKeys = ['playlists', 'liked', 'settings', 'accounts', 'recent', 'recentSearches', 'queue', 'stats'];
    if (backupKeys.some((k) => data[k] !== undefined)) {
      // 单歌单导出格式是 { name, tracks, ... }，不含上述备份字段，不会被误判
      return 'backup';
    }
    if (typeof data.name === 'string' && Array.isArray(data.tracks)) return 'playlist';
    return 'invalid';
  }

  /** 合并去重核心：Set 在循环内同步 add，备份文件自身有重复项也只加一次 */
  _applyMerge(cur, data) {
    const counts = { playlistsAdded: 0, playlistsSkipped: 0, likedAdded: 0, likedSkipped: 0, recentAdded: 0 };
    if (Array.isArray(data.playlists)) {
      const ids = new Set(cur.playlists.map((p) => p.id));
      for (const p of data.playlists) {
        if (!p || typeof p !== 'object' || !Array.isArray(p.tracks)) continue;
        const id = p.id || `pl_${Date.now()}_${ids.size}`;
        if (ids.has(id)) { counts.playlistsSkipped++; continue; }
        ids.add(id);
        cur.playlists.push({ ...structuredClone(p), id });
        counts.playlistsAdded++;
      }
    }
    if (Array.isArray(data.liked)) {
      const keys = new Set(cur.liked.map(Store.keyOf));
      for (const t of data.liked) {
        if (!t || typeof t !== 'object') continue;
        const k = Store.keyOf(t);
        if (keys.has(k)) { counts.likedSkipped++; continue; }
        keys.add(k);
        cur.liked.push(structuredClone(t));
        counts.likedAdded++;
      }
    }
    if (Array.isArray(data.recent)) {
      // 保留策略明确：本机已有最近播放优先（保持原顺序），备份中不重复且能放进 100 条上限的项按备份顺序补入。
      // 只按最终真正进入 cur.recent 的数量统计 recentAdded，不再出现「报了新增又被 slice 掉」。
      const keys = new Set();
      const baseRecent = [];
      for (const t of cur.recent || []) {
        if (!t || typeof t !== 'object') continue;
        const k = Store.keyOf(t);
        if (keys.has(k)) continue;
        keys.add(k);
        baseRecent.push(t);
        if (baseRecent.length >= 100) break;
      }
      const fromBackup = [];
      let added = 0;
      for (const t of data.recent) {
        if (!t || typeof t !== 'object') continue;
        const k = Store.keyOf(t);
        if (keys.has(k)) continue;
        if (baseRecent.length + fromBackup.length >= 100) break;
        keys.add(k);
        fromBackup.push(structuredClone(t));
        added++;
      }
      cur.recent = baseRecent.concat(fromBackup).slice(0, 100);
      counts.recentAdded = added;
    }
    if (Array.isArray(data.recentSearches)) {
      const seen = new Set(cur.recentSearches);
      for (const s of data.recentSearches) {
        if (typeof s !== 'string' || !s.trim() || seen.has(s)) continue;
        seen.add(s);
        cur.recentSearches.push(s);
      }
      cur.recentSearches = cur.recentSearches.slice(0, 12);
    }
    if (Array.isArray(data.queue) && !cur.queue.length) {
      cur.queue = data.queue.filter((t) => t && typeof t === 'object').map((t) => structuredClone(t));
      cur.queueIndex = Number.isInteger(data.queueIndex)
        ? Math.max(cur.queue.length ? 0 : -1, Math.min(cur.queue.length - 1, data.queueIndex))
        : (cur.queue.length ? 0 : -1);
    } else if (!cur.queue?.length) {
      cur.queue = [];
      cur.queueIndex = -1;
    }
    if (data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)) {
      cur.settings = deepMerge(cur.settings, data.settings);
    }
    if (data.accounts && typeof data.accounts === 'object' && !Array.isArray(data.accounts)) {
      cur.accounts = { ...cur.accounts, ...structuredClone(data.accounts) };
    }
    if (data.stats && typeof data.stats === 'object') {
      cur.stats = { ...cur.stats, plays: Math.max(cur.stats?.plays || 0, Number(data.stats.plays) || 0) };
    }
    return counts;
  }

  /**
   * 纯函数规范化一份完整备份状态（预览与完整恢复共用同一实现，保证预览数字 == 实际恢复结果）。
   * 在临时对象上完成全部校验；任何异常都不触碰当前 this.state。
   */
  _normalizeFullState(data) {
    const clean = { ...(data && typeof data === 'object' ? data : {}) };
    delete clean.exportedAt;
    delete clean.app;
    const next = migrate(deepMerge(structuredClone(DEFAULT_STATE), structuredClone(clean)));
    const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
    if (!isObj(next.settings)) next.settings = structuredClone(DEFAULT_STATE.settings);
    if (!isObj(next.accounts)) next.accounts = {};
    if (!isObj(next.stats)) next.stats = { ...DEFAULT_STATE.stats };

    const skipped = { playlists: 0, liked: 0, recent: 0, queueIndexAdjusted: false };

    // 歌单：非法项丢弃，按 id 去重（同名不同 id 全部保留）
    const plIds = new Set();
    const playlists = [];
    for (const p of (Array.isArray(next.playlists) ? next.playlists : [])) {
      if (!isObj(p)) { skipped.playlists++; continue; }
      const item = structuredClone(p);
      if (!Array.isArray(item.tracks)) item.tracks = [];
      const id = item.id || `pl_${playlists.length}`;
      if (plIds.has(id)) { skipped.playlists++; continue; }
      plIds.add(id);
      item.id = id;
      playlists.push(item);
    }
    next.playlists = playlists;

    // 喜欢：按曲目 key 去重
    const lKeys = new Set();
    const liked = [];
    for (const t of (Array.isArray(next.liked) ? next.liked : [])) {
      if (!isObj(t)) { skipped.liked++; continue; }
      const k = Store.keyOf(t);
      if (lKeys.has(k)) { skipped.liked++; continue; }
      lKeys.add(k);
      liked.push(structuredClone(t));
    }
    next.liked = liked;

    // 最近播放：按 key 去重、最多 100 条
    const rKeys = new Set();
    const recent = [];
    for (const t of (Array.isArray(next.recent) ? next.recent : [])) {
      if (!isObj(t)) { skipped.recent++; continue; }
      const k = Store.keyOf(t);
      if (rKeys.has(k)) { skipped.recent++; continue; }
      rKeys.add(k);
      recent.push(structuredClone(t));
    }
    next.recent = recent.slice(0, 100);

    // 搜索历史：去重非字符串、最多 12 条
    const sSeen = new Set();
    const searches = [];
    for (const s of (Array.isArray(next.recentSearches) ? next.recentSearches : [])) {
      if (typeof s !== 'string' || !s.trim() || sSeen.has(s)) continue;
      sSeen.add(s);
      searches.push(s);
      if (searches.length >= 12) break;
    }
    next.recentSearches = searches;

    // 队列与当前索引：非数组回退 []；非法索引按有曲目/空队列收敛
    const q = (Array.isArray(next.queue) ? next.queue : []).filter(isObj).map((t) => structuredClone(t));
    if (!q.length) {
      skipped.queueIndexAdjusted = next.queueIndex !== -1;
      next.queueIndex = -1;
    } else if (Number.isInteger(next.queueIndex)) {
      const ci = Math.max(0, Math.min(q.length - 1, next.queueIndex));
      skipped.queueIndexAdjusted = ci !== next.queueIndex;
      next.queueIndex = ci;
    } else {
      skipped.queueIndexAdjusted = true;
      next.queueIndex = 0;
    }
    next.queue = q;
    return { state: next, skipped };
  }

  /** 预览导入会产生什么变化（不改 state） */
  inspectImport(data) {
    const kind = this.classifyImport(data);
    if (kind === 'invalid') {
      const err = new Error('无法识别的备份文件：里面没有歌单、喜欢、设置等有效备份内容');
      err.code = 'INVALID_BACKUP';
      throw err;
    }
    if (kind === 'playlist') {
      const err = new Error('这是单个歌单文件，不是全量备份');
      err.code = 'SINGLE_PLAYLIST';
      err.playlist = data;
      throw err;
    }
    const counts = this._applyMerge(structuredClone(this.state), data);
    const built = this._normalizeFullState(data);
    return { kind, counts, mergeState: null, fullState: built.state, fullSkipped: built.skipped };
  }

  importData(data, { merge = true } = {}) {
    const kind = this.classifyImport(data);
    if (kind === 'invalid') {
      const err = new Error('无法识别的备份文件格式');
      err.code = 'INVALID_BACKUP';
      throw err;
    }
    if (kind === 'playlist') {
      const err = new Error('这是单个歌单文件，请到「歌单迁移」页导入，或选择「作为歌单导入」');
      err.code = 'SINGLE_PLAYLIST';
      throw err;
    }

    if (!merge) {
      // 完整恢复：先在临时对象上验证并规范化，全部成功后才替换 state
      const built = this._normalizeFullState(data);
      this.state = built.state;
    } else {
      this._applyMerge(this.state, data);
    }
    this.flush();
    this.emit('imported', this.state);
    this.emit('playlists', this.state.playlists);
    this.emit('liked', this.state.liked);
    return this.state;
  }

  resetAll() {
    this.state = structuredClone(DEFAULT_STATE);
    this.flush();
    const bridge = NATIVE_BRIDGE();
    if (bridge?.clearStore) {
      try { bridge.clearStore(); } catch { /* noop */ }
    }
    this.emit('reset', this.state);
  }
}

export const store = new Store();
export { DEFAULT_STATE };
