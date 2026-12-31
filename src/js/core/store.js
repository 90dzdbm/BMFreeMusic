import { playbackSourceKey } from './player/source-memory.js';
/**
 * store.js — 全局状态 + localStorage 持久化 + 轻量事件总线
 */

import { newQueueEntryId, readQueue } from './storage/queue.js';
import { androidStorage, desktopStorage, persistSnapshot, readLocalState } from './storage/legacy.js';
import { useCheckpointRepository } from './storage/checkpoint.js';
import { openAndroidLibrary } from './storage/android-db.js';
import { captureLibrary } from './sync/journal.js';
import { randomId } from './sync/webdav.js';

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
  lastPlaybackSources: {},
  settings: {
    theme: 'system',        // light | dark | system
    accent: 'blue',
    quality: 'standard',    // standard | higher | exhigh | lossless
    volume: 0.8,
    volumeNormalization: false,
    crossfadeSeconds: 0,
    playbackRate: 1,
    muted: false,
    repeat: 'off',          // off | all | one
    shuffle: false,
    enabledSources: ['netease', 'qq', 'kugou', 'kuwo', 'migu', 'bilibili', 'higequ', 'gequbao', 'xiagebao', 'gequhai'],
    autoNext: true,
    searchLimit: 30,
    virtualSearchResults: true,
    proxyPrefix: '/api',
    apiBases: { netease: '', qq: '', kugou: '', kuwo: '', migu: '', bilibili: '' },
    showLyrics: true,
    animations: true,
    lowMemoryMode: false,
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
    npLyricFont: 'system',
    npLyricWeight: 'normal',
    npLyricSpacing: 'normal',
    npLyricAlign: 'auto',
    npLyricBackground: 'clear',
    npLyricOriginal: true,
    npLyricTranslation: true,
    npLyricRomanization: true,
    npCoverOnly: false,
    // 桌面歌词开关
    deskLyrics: false,
    deskLyricsColor: '#ffffff',
    deskLyricsAlpha: 0.9,
    deskLyricsDraggable: false,
    // 播放器样式：classic 经典 / minimal 极简
    playerStyle: 'classic',
    npDynamicBackground: true,
    npOled: false,
    // 外语歌词自动翻译（Bing）
    translateLyrics: true,
    lyricOffsets: {},
  },
  accounts: {},
  liked: [],
  playlists: [],
  queue: [],
  queueEntryIds: [],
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
      if (k === '__proto__') continue;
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
function readNative() {
  const bridge = androidStorage();
  if (!bridge) return null;
  try {
    const raw = bridge.loadStore();
    if (!raw || raw.length < 2) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function load() {
  const desktop = desktopStorage();
  const native = readNative();
  const local = readLocalState();

  let best = null;
  if (native && local) {
    // 两边都有时取写入时间更新的那一份
    best = (Number(native._savedAt) || 0) >= (Number(local._savedAt) || 0) ? native : local;
  } else {
    best = native || local;
  }
  if (desktop) best = desktop.loadSync();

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
  return Object.assign(state, readQueue(state));
}

export class Store {
  constructor() {
    this.state = load();
    this._listeners = new Map();
    this._saveTimer = null;
    this._saveGeneration = 0;
    this.dirty = false;
    this.saveStatus = null;
    this.browserLibrary = null;
    this.browserLibraryUnavailable = false;
    this.androidLibrary = null;
    this.androidLibraryUnavailable = false;
    this.lastSaveTimestamp = Number(this.state._savedAt) || 0;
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

  async prepareBrowserLibrary() {
    if (!globalThis.indexedDB || desktopStorage() || androidStorage()) return false;
    try {
      const { openBrowserLibrary } = await import('./storage/browser-db.js');
      const library = await openBrowserLibrary();
      this.browserLibrary = library;
      let saved = await library.read();
      const legacy = readLocalState();
      if (!saved && legacy && this.classifyImport(legacy) === 'backup') {
        const normalized = this._normalizeFullState(legacy).state;
        await library.migrate(normalized, legacy);
        saved = await library.read();
      }
      if (!saved && !legacy) {
        const initial = { ...this.state, _savedAt: Date.now() };
        await library.save(initial);
        saved = await library.read();
      }
      const normalized = saved && this._normalizeFullState(saved).state;
      try { await useCheckpointRepository(library); } catch { /* retain the former checkpoint */ }
      if (normalized) this.state = normalized;
      return !!saved;
    } catch {
      this.browserLibrary?.close();
      this.browserLibrary = null;
      this.browserLibraryUnavailable = true;
      this.dirty = true;
      this.saveStatus = { status: 'failed', backend: 'indexeddb' };
      return false;
    }
  }

  async prepareAndroidLibrary({ retry = false } = {}) {
    const bridge = androidStorage();
    if (typeof bridge?.loadLibrary !== 'function') return false;
    const library = openAndroidLibrary(bridge);
    try {
      let saved = library.read();
      if (retry && saved) return false;
      if (!saved) {
        const copies = library.legacyCopies().filter((copy) => this.classifyImport(copy.state) === 'backup');
        const source = copies[0];
        const normalized = this._normalizeFullState(retry ? this.state : (source?.state ?? this.state)).state;
        normalized._savedAt = retry ? Date.now() : (Number(source?.savedAt || normalized._savedAt) || Date.now());
        const failed = !library.migrate(normalized, copies);
        saved = library.read();
        if (!saved && failed) throw new Error('SQLite migration was rejected');
        if (!saved) throw new Error('SQLite migration produced no state');
      }
      this.state = this._normalizeFullState(saved).state;
      this.androidLibrary = library;
      this.androidLibraryUnavailable = false;
      // The main library remains usable if the optional checkpoint cannot be imported.
      try { await useCheckpointRepository(library); } catch { /* retain the former checkpoint */ }
      return true;
    } catch {
      this.androidLibraryUnavailable = true;
      this.dirty = true;
      this.saveStatus = { status: 'failed', backend: 'sqlite' };
      return false;
    }
  }

  async recoveryCopies() {
    const desktop = desktopStorage();
    return desktop ? await desktop.migrationCopies() : this.androidLibrary?.protectionCopies() ?? [];
  }

  get libraryReadOnly() {
    return desktopStorage()?.readOnly === true;
  }

  get localBackups() {
    return this.androidLibrary || this.browserLibrary || desktopStorage()?.backups;
  }

  async retrySave() {
    if (this.androidLibraryUnavailable) await this.prepareAndroidLibrary({ retry: true });
    return this.flush();
  }

  /* ---------- 原生存储补读 ----------
   * 模块加载时 BMFMAndroid 可能还没注入（取决于 WebView 时机），
   * 所以启动完成后再补一次：谁的时间戳更新就用谁。
   */
  tryRestoreFromNative() {
    const bridge = androidStorage();
    if (!bridge) return false;
    if (typeof bridge.loadLibrary === 'function') return false;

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
    this.dirty = true;
    this._saveGeneration++;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.flush(), 400);
  }

  /** 立即落盘：同时写 localStorage 与原生存储 */
  flush(state = this.state) {
    clearTimeout(this._saveTimer);
    const generation = ++this._saveGeneration;
    this.dirty = true;
    const savedAt = Math.max(Date.now(), this.lastSaveTimestamp + 1, (Number(state._savedAt) || 0) + 1);
    this.lastSaveTimestamp = savedAt;
    const complete = (result) => {
      if (generation === this._saveGeneration) {
        this.dirty = result.status !== 'saved';
        this.saveStatus = result;
        this.emit('save-status', result);
      }
      return result;
    };
    try {
      if (state._sync?.enabled && Array.isArray(state._sync.categories)) {
        state._sync = captureLibrary(state, state._sync, state._sync.categories);
      }
      const json = JSON.stringify({ ...state, _savedAt: savedAt });
      state._savedAt = savedAt;
      if (this.androidLibraryUnavailable) {
        return Promise.resolve(complete({ status: 'failed', backend: 'sqlite' }));
      }
      if (this.androidLibrary) {
        try {
          this.androidLibrary.save(JSON.parse(json));
          return Promise.resolve(complete({ status: 'saved', backend: 'sqlite' }));
        } catch {
          return Promise.resolve(complete({ status: 'failed', backend: 'sqlite' }));
        }
      }
      if (this.browserLibraryUnavailable) {
        return Promise.resolve(complete({ status: 'failed', backend: 'indexeddb' }));
      }
      if (this.browserLibrary) {
        return this.browserLibrary.save(JSON.parse(json)).then(
          () => complete({ status: 'saved', backend: 'indexeddb' }),
          () => complete({ status: 'failed', backend: 'indexeddb' }),
        );
      }
      return persistSnapshot(json).then(complete, () => complete({ status: 'failed' }));
    } catch {
      return Promise.resolve(complete({ status: 'failed' }));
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
      id: `pl_${randomId()}`,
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
      pl.tracks.push({ ...t, syncMemberId: randomId() });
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
  rememberPlaybackSource(track, source) {
    const key = playbackSourceKey(track);
    if (!key || !source) return;
    const saved = this.state.lastPlaybackSources;
    const previous = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    if (JSON.stringify(previous[key]) === JSON.stringify(source)) return;
    this.state.lastPlaybackSources = { ...previous, [key]: source };
    this.save();
  }

  recordPlay(track) {
    if (!track) return;
    const k = Store.keyOf(track);
    const event = { ...track, playEventId: randomId(), playedAt: Date.now() };
    const streamsHistory = this.state._sync?.enabled && this.state._sync.categories?.includes('recent');
    const history = streamsHistory ? this.state.recent : this.state.recent.filter((t) => Store.keyOf(t) !== k);
    this.state.recent = [event, ...history].slice(0, 100);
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
    const queue = readQueue({ queue: tracks, queueIndex: index });
    queue.queueEntryIds = queue.queue.map(newQueueEntryId);
    Object.assign(this.state, queue);
    this.flush();
    this.emit('queue', this.state.queue);
  }

  enqueue(tracks, { next = false } = {}) {
    const list = readQueue({ queue: Array.isArray(tracks) ? tracks : [tracks] }).queue;
    const ids = list.map(newQueueEntryId);
    if (next && this.state.queue.length) {
      this.state.queue.splice(this.state.queueIndex + 1, 0, ...list);
      this.state.queueEntryIds.splice(this.state.queueIndex + 1, 0, ...ids);
    } else {
      this.state.queue.push(...list);
      this.state.queueEntryIds.push(...ids);
    }
    this.flush();
    this.emit('queue', this.state.queue);
  }

  removeFromQueue(index) {
    if (index < 0 || index >= this.state.queue.length) return;
    this.state.queue.splice(index, 1);
    this.state.queueEntryIds.splice(index, 1);
    if (index < this.state.queueIndex) this.state.queueIndex--;
    else if (index === this.state.queueIndex) {
      this.state.queueIndex = Math.min(this.state.queueIndex, this.state.queue.length - 1);
    }
    this.flush();
    this.emit('queue', this.state.queue);
  }

  clearQueue() {
    this.state.queue = [];
    this.state.queueEntryIds = [];
    this.state.queueIndex = -1;
    this.flush();
    this.emit('queue', this.state.queue);
  }

  /* ---------- 数据导入导出 ---------- */
  exportData() {
    const { _sync, ...state } = this.state;
    return {
      ...state,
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
      Object.assign(cur, readQueue(structuredClone(data)));
    } else if (!cur.queue?.length) {
      Object.assign(cur, readQueue({}));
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
    const importedIndex = clean.queueIndex ?? -1;
    const next = migrate(deepMerge(structuredClone(DEFAULT_STATE), structuredClone(clean)));
    const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
    if (!isObj(next.settings)) next.settings = structuredClone(DEFAULT_STATE.settings);
    if (!isObj(next.settings.lyricOffsets)) next.settings.lyricOffsets = {};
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
      const k = typeof t.playEventId === 'string' && t.playEventId.length <= 900
        ? `event:${t.playEventId}` : Store.keyOf(t);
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

    skipped.queueIndexAdjusted = next.queueIndex !== importedIndex;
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
    const base = this.importPreviewBase();
    const mergeState = structuredClone(this.state);
    const counts = this._applyMerge(mergeState, data);
    const built = this._normalizeFullState(data);
    delete built.state._sync;
    if (this.state._sync) built.state._sync = { ...this.state._sync, enabled: false, needsPreview: true };
    return { kind, counts, base, mergeState, fullState: built.state, fullSkipped: built.skipped };
  }

  importPreviewBase() {
    const { _savedAt, ...content } = this.state;
    return JSON.stringify(content);
  }

  async commitImportPreview(info, { merge = true } = {}) {
    const changed = () => this.importPreviewBase() !== info.base;
    if (changed()) return { status: 'changed' };
    if (!merge) this.emit('sync-restore', null);
    if (!merge && this.localBackups) {
      const saved = await this.flush();
      if (saved.status !== 'saved') return saved;
      if (changed()) return { status: 'changed' };
      await this.localBackups.createBackup('restore');
      if (changed()) return { status: 'changed' };
    }
    const next = merge ? info.mergeState : info.fullState;
    const result = await this.flush(next);
    if (result.status !== 'saved') return result;
    if (changed()) {
      await this.flush();
      return { status: 'changed' };
    }
    this.state = next;
    this.emit('imported', next);
    this.emit('playlists', next.playlists);
    this.emit('liked', next.liked);
    return result;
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
      delete built.state._sync;
      if (this.state._sync) built.state._sync = { ...this.state._sync, enabled: false, needsPreview: true };
      this.emit('sync-restore', null);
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

  async commitSyncLibrary(state, journal) {
    const prior = this.state;
    const next = { ...state, _sync: journal };
    this.state = next;
    const write = this.flush();
    const generation = this._saveGeneration;
    const result = await write;
    if (result.status !== 'saved') {
      if (this.state === next && generation === this._saveGeneration) this.state = prior;
      return false;
    }
    for (const key of ['playlists', 'liked', 'recent', 'settings']) {
      if (prior[key] !== this.state[key]) this.emit(key, this.state[key]);
    }
    this.emit('sync', this.state._sync);
    return true;
  }

  resetAll() {
    this.state = structuredClone(DEFAULT_STATE);
    this.emit('reset', this.state);
    return this.flush();
  }
}

export const store = new Store();
export { DEFAULT_STATE };
