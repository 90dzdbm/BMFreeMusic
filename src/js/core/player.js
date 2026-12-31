import { playbackSource } from './player/source-memory.js';
/**
 * player.js — 播放内核
 *
 * 负责：队列调度、URL 解析、播放控制、循环/随机、MediaSession、事件广播
 */

import { store, Store } from './store.js';
import { resolveTrack, getLyric, quickAudioCheck } from '../api/sources.js';
import { translateLines, lyricNeedsTranslation } from '../api/translate.js';
import { markFailed, clearFailed, isFailed } from './playfail.js';
import { createPlaybackSession } from './player/session.js';
import { effectiveVolume } from './player/volume.js';
import { createCrossfade } from './player/crossfade.js';
import { isWindowsDesktop } from '../platform/detect.js';
import { nativeUpcomingEntries } from '../platform/android-audio.js';
import { readCheckpoint, saveCheckpoint } from './storage/checkpoint.js';
import { readQueue } from './storage/queue.js';
import { matchLocalReferences } from './sync/local-identity.js';
import { currentLyricLine, lyricClock, parseLyricTimeline } from './lyrics/timeline.js';

function lyricTrackKey(track) {
  return JSON.stringify([track.source, track.id, track.variant ?? '', track.key ?? '']);
}

function lyricOffsetKey(track, source) {
  return JSON.stringify([lyricTrackKey(track), source]);
}

class Player {
  constructor() {
    this.audio = document.getElementById('audio');
    this.state = 'idle';          // idle | loading | playing | paused | error
    this.current = null;
    this.lyric = { lines: [], raw: '', tlyric: '' };
    this._listeners = new Map();
    this._resolveToken = 0;
    this._autoplayToken = 0;        // pause()/reset() 递增，阻止正在加载的曲目加载完后又自动播放
    this._userPaused = false;       // 用户明确点击暂停后，在解析、重试、换源期间都保持静音暂停
    this._recordedToken = -1;       // 每次加载只在第一次真正开始播放时记录一次历史
    this._autoSkipCount = 0;
    this._recoverToken = -1;
    this._sessionFailed = new Set();
    this._waitingGesture = false;   // 自动播放被拦，等待用户手势
    this.activeEntryId = null;
    this._checkpointPosition = 0;
    this._restorePosition = null;
    if (isWindowsDesktop()) {
      this.crossfade = createCrossfade({
        prepare: async (track, signal) => {
          const response = await resolveTrack(track, { allowFallback: false, signal });
          return response?.trial ? null : response;
        },
        createAudio: () => new Audio(),
        restore: () => this.restoreVolume(),
        applyGains: ({ audio, incoming, track }, mix) => {
          const { muted, volume, volumeNormalization } = store.settings;
          audio.muted = incoming.muted = !!muted;
          audio.volume = effectiveVolume(volume, volumeNormalization ? this.current?.extra?.replayGain : null) * (1 - mix);
          incoming.volume = effectiveVolume(volume, volumeNormalization ? track.extra?.replayGain : null) * mix;
        },
        complete: (transition) => this._commitCrossfade(transition),
      });
      store.on('queue', () => this.crossfade.cancel());
      window.addEventListener('blur', () => this.crossfade.cancel());
      document.addEventListener('visibilitychange', () => { if (document.hidden) this.crossfade.cancel(); });
      store.on('settings', (settings) => {
        const mode = JSON.stringify([settings.crossfadeSeconds, settings.shuffle, settings.repeat,
          settings.autoNext, settings.playbackRate, settings.volume, settings.muted, settings.volumeNormalization]);
        if (this._crossfadeMode !== mode) this.crossfade.cancel();
        this._crossfadeMode = mode;
      });
    }
    this._bindAudio();
    this.restoreVolume();
    this.restoreRate();
  }

  /* ---------------- 事件 ---------------- */
  on(evt, fn) {
    if (!this._listeners.has(evt)) this._listeners.set(evt, new Set());
    this._listeners.get(evt).add(fn);
    return () => this._listeners.get(evt)?.delete(fn);
  }

  emit(evt, payload) {
    this._listeners.get(evt)?.forEach((fn) => {
      try { fn(payload); } catch (e) { console.error(`[player] ${evt}`, e); }
    });
  }

  /* ---------------- 初始化 ---------------- */
  restoreVolume() {
    const s = store.settings;
    const replayGain = s.volumeNormalization === true ? this.current?.extra?.replayGain : null;
    this.audio.volume = effectiveVolume(s.volume, replayGain);
    this.audio.muted = !!s.muted;
  }

  restoreRate() {
    const rate = Number(store.settings.playbackRate);
    if (rate >= 0.5 && rate <= 2) {
      this.audio.playbackRate = rate;
      if ('defaultPlaybackRate' in this.audio) this.audio.defaultPlaybackRate = rate;
    }
  }

  setPlaybackRate(value) {
    const rate = Number(value);
    if (!Number.isFinite(rate) || rate < 0.5 || rate > 2) return false;
    store.setSettings({ playbackRate: rate });
    this.restoreRate();
    return true;
  }

  _bindAudio() {
    const a = this.audio;
    const on = (name, fn) => a.addEventListener(name, (...args) => {
      if (this.audio === a) fn(...args);
    });

    on('play', () => {
      if (a === this.nativeAudio) this._userPaused = false;
      this.state = 'playing';
      this.emit('state', this.state);
      this._recordPlayOnce(this._resolveToken, false);
      this._updateMediaSession();
    });

    on('pause', () => {
      if (a.ended && this.crossfade?.finish()) return;
      this.crossfade?.cancel();
      if (a === this.nativeAudio) this._userPaused = true;
      if (this.state === 'error') return;
      this.state = 'paused';
      this.emit('state', this.state);
    });

    on('interrupted', () => {
      this.state = 'loading';
      this.emit('state', this.state);
    });

    on('timeupdate', () => {
      this._updateCrossfade();
      this.emit('time', { current: a.currentTime * 1000, duration: (a.duration || 0) * 1000 });
      if (this.isPlaying && Math.abs(a.currentTime * 1000 - this._checkpointPosition) >= 5000) {
        this.checkpoint();
      }
    });

    on('loadedmetadata', () => this._applyRestorePosition());

    on('durationchange', () => {
      this.emit('duration', (a.duration || 0) * 1000);
    });

    on('ended', () => {
      if (this.crossfade?.finish()) return;
      this.emit('ended');
      if (a === this.nativeAudio && a.snapshot.carQueue) {
        this._userPaused = true;
        this.state = 'paused';
        this.emit('state', this.state);
        this.checkpoint();
      } else this._handleEnded();
    });
    on('native-track', () => {
      if (a.snapshot.carQueue) this._adoptCarQueue(a.snapshot);
      else if (a.snapshot.nativeQueue) this._adoptNativeItem(a.snapshot, true);
    });

    on('error', () => {
      // 主动清空 src（切歌/停止/清空队列）时浏览器也会触发 error，忽略之
      if (!a.getAttribute('src') || !this.current) return;
      if (this.state === 'loading') return;
      const err = a.error;
      const msg = err ? `音频错误 (code ${err.code})` : '音频加载失败';
      this._recoverAudioError(this.current, this._resolveToken, msg);
    });

    on('waiting', () => this.emit('buffering', true));
    on('canplay', () => this.emit('buffering', false));
    on('playing', () => {
      this._recordPlayOnce(this._resolveToken);
      this.emit('buffering', false);
    });
  }

  attachAndroidAudio(audio) {
    this._clearAudio();
    this.nativeAudio = audio;
    this.audio = audio;
    this._bindAudio();
    store.on('queue', () => this._refreshNativeUpcoming());
    store.on('settings', (settings) => {
      const key = JSON.stringify([settings.autoNext, settings.shuffle, settings.repeat]);
      if (this._nativeQueueMode === key) return;
      this._nativeQueueMode = key;
      this._refreshNativeUpcoming();
    });
    this.restoreVolume();
    this.restoreRate();
    if (Array.isArray(audio.snapshot.carQueue) && this._adoptCarQueue(audio.snapshot)) return;
    if (audio.snapshot.id && !this._adoptNativeItem(audio.snapshot, false)) this._clearAudio();
  }

  _refreshNativeUpcoming() {
    const audio = this.nativeAudio;
    if (!audio || this.audio !== audio || !audio.id || audio.snapshot.carQueue) return;
    audio.setUpcoming(nativeUpcomingEntries(store.state, this.activeEntryId));
  }

  _adoptNativeItem(snapshot, record) {
    const { entryId, trackKey, playing, wantsPlay, ended } = snapshot;
    const { queue, queueEntryIds } = store.state;
    const index = queueEntryIds.indexOf(entryId);
    const track = queue[index];
    if (!track || track.key !== trackKey) return false;
    if (record) {
      ++this._resolveToken;
      ++this._autoplayToken;
      this._restorePosition = null;
    }
    store.state.queueIndex = index;
    this.activeEntryId = entryId;
    this.current = track;
    this._activeSource = null;
    this.restoreVolume();
    if (!record) this._recordedToken = this._resolveToken;
    this._userPaused = !wantsPlay || ended;
    this.state = playing ? 'playing' : this._userPaused ? 'paused' : 'loading';
    this.lyric = { lines: [], raw: '', tlyric: '' };
    this.emit('lyric', this.lyric);
    this.emit('track', track);
    this.emit('queueindex', index);
    this.emit('state', this.state);
    if (record) {
      if (playing) this._recordPlayOnce(this._resolveToken);
      store.save();
      this.checkpoint();
      this._refreshNativeUpcoming();
    }
    void this._loadLyric(track);
    return true;
  }

  _adoptCarQueue(snapshot) {
    const known = new Map();
    for (const playlist of store.state.playlists) {
      for (const track of playlist.tracks || []) {
        if (track.source === 'local' && track.extra?.androidUri) known.set(track.key, track);
      }
    }
    const entries = snapshot.carQueue.filter(({ trackKey }) => known.has(trackKey));
    const index = entries.findIndex(({ entryId }) => entryId === snapshot.entryId);
    if (index < 0) return false;
    ++this._autoplayToken;
    ++this._resolveToken;
    this._restorePosition = null;
    const queue = readQueue({
      queue: entries.map(({ trackKey }) => known.get(trackKey)),
      queueEntryIds: entries.map(({ entryId }) => entryId),
      queueIndex: index,
    });
    Object.assign(store.state, queue);
    this.activeEntryId = snapshot.entryId;
    this.current = queue.queue[index];
    this._activeSource = null;
    this._userPaused = !snapshot.wantsPlay || snapshot.ended;
    this.state = snapshot.playing ? 'playing' : this._userPaused ? 'paused' : 'loading';
    this.restoreVolume();
    store.save();
    store.emit('queue', queue.queue);
    this.emit('track', this.current);
    this.emit('state', this.state);
    if (snapshot.playing) this._recordPlayOnce(this._resolveToken);
    this.checkpoint();
    void this._loadLyric(this.current);
    return true;
  }

  /* ---------------- 队列 ---------------- */
  get queue() {
    return store.state.queue;
  }

  get index() {
    return store.state.queueIndex;
  }

  get isPlaying() {
    return this.state === 'playing';
  }

  get playbackIntent() {
    return this.current && !this._userPaused ? 'play' : 'pause';
  }

  checkpoint() {
    if (!this.activeEntryId) return;
    const positionMs = this._restorePosition ?? this.audio.currentTime * 1000;
    if (!Number.isFinite(positionMs) || positionMs < 0) return;
    this._checkpointPosition = positionMs;
    saveCheckpoint(this.activeEntryId, positionMs);
  }

  _applyRestorePosition() {
    if (this._restorePosition == null || !Number.isFinite(this.audio.duration) || this.audio.duration <= 0) return;
    const positionMs = this._restorePosition;
    this._restorePosition = null;
    this.seek(positionMs);
  }

  async restorePausedLocalQueue() {
    const { queue, queueIndex, queueEntryIds, settings } = store.state;
    const track = queue[queueIndex];
    if (this.current || !track || track.missing) return false;
    const downloaded = (settings.downloads || []).some((item) => item.key === track.key && (item.file || item.fileId));
    if (track.source !== 'local' && !downloaded) return false;
    const checkpoint = readCheckpoint();
    const positionMs = checkpoint?.entryId === queueEntryIds[queueIndex] ? checkpoint.positionMs : 0;
    this._userPaused = true;
    await this._load(track, { autoplay: false, positionMs, offlineOnly: true });
    return this.state === 'paused';
  }

  async restoreEngineHandoff(handoff) {
    const { queue, queueEntryIds, queueIndex } = store.state;
    const mode = this.audio === this.nativeAudio ? 'native' : 'web';
    const track = queue[queueIndex];
    if (this.current || !track || handoff?.mode !== mode || handoff.entryId !== queueEntryIds[queueIndex]
        || !Number.isFinite(handoff.positionMs)) return this.restorePausedLocalQueue();
    this._userPaused = !handoff.playing;
    await this._load(track, {
      autoplay: !!handoff.playing, positionMs: Math.max(0, handoff.positionMs), skipOnFailure: false,
    });
  }

  /** 播放单曲并替换队列 */
  async playTrack(track, { queue = null, index = 0 } = {}) {
    this._userPaused = false;
    if (queue) {
      store.setQueue(queue, index);
      this.emit('queue', store.state.queue);
    }
    await this._load(track);
  }

  /** 播放整个列表 */
  async playList(tracks, startIndex = 0) {
    this._userPaused = false;
    const list = (tracks || []).filter(Boolean);
    if (!list.length) return;
    const idx = Math.max(0, Math.min(startIndex, list.length - 1));
    this._autoSkipCount = 0;
    this._sessionFailed.clear();
    store.setQueue(list, idx);
    this.emit('queue', list);
    await this._load(list[idx]);
  }

  /** 停掉并清掉 <audio> 里旧的地址，确保失败/切歌时绝不会继续响上一首 */
  _updateCrossfade() {
    const { crossfadeSeconds, repeat, shuffle, autoNext } = store.settings;
    const hasFocus = () => !document.hidden && document.hasFocus?.() !== false;
    if (!this.crossfade || crossfadeSeconds !== 3 || shuffle || repeat === 'one' || !autoNext
        || this.state !== 'playing' || this.audio.paused || !hasFocus()) return;
    const { queue, queueIndex, queueEntryIds } = store.state;
    const nextIndex = queueIndex + 1 < queue.length ? queueIndex + 1 : repeat === 'all' && queue.length > 1 ? 0 : -1;
    const track = queue[nextIndex];
    const entryId = queueEntryIds[nextIndex];
    if (!track || track.missing || !entryId) return;
    const token = this._resolveToken;
    this.crossfade.update({
      audio: this.audio, track, entryId, seconds: crossfadeSeconds,
      valid: () => hasFocus() && this._resolveToken === token && !this._userPaused &&
        store.state.queueEntryIds[nextIndex] === entryId,
    });
  }

  _commitCrossfade({ audio, incoming, track, entryId, resolved }) {
    const index = store.state.queueEntryIds.indexOf(entryId);
    this.audio = incoming;
    audio.replaceWith(incoming);
    incoming.id = 'audio';
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    this._bindAudio();
    ++this._resolveToken;
    ++this._autoplayToken;
    this.current = track;
    this._activeSource = playbackSource(track, resolved);
    this.activeEntryId = entryId;
    this._restorePosition = null;
    store.state.queueIndex = index;
    this.restoreVolume();
    this.restoreRate();
    this.lyric = { lines: [], raw: '', tlyric: '' };
    this.state = 'playing';
    this.emit('queueindex', index);
    this.emit('track', track);
    this.emit('lyric', this.lyric);
    this.emit('state', this.state);
    this._recordPlayOnce(this._resolveToken);
    this._updateMediaSession();
    store.save();
    this.checkpoint();
    void this._loadLyric(track);
  }

  _clearAudio() {
    this.crossfade?.cancel();
    this._activeSource = null;
    const a = this.audio;
    try { a.pause(); } catch { /* noop */ }
    try {
      a.removeAttribute('src');
      a.load();
    } catch { /* noop */ }
  }

  /** 每次 _load 只在第一次真正开始播放时记一次；暂停续播不重复计数，预载未播不计数 */
  _recordPlayOnce(token, remember = true) {
    if (!this.current || token !== this._resolveToken) return;
    if (remember && this._activeSource) {
      store.rememberPlaybackSource(this.current, this._activeSource);
      if (this.current._playbackOrigin) store.rememberPlaybackSource(this.current._playbackOrigin, this._activeSource);
    }
    if (this._recordedToken === token) return;
    this._recordedToken = token;
    store.recordPlay(this.current);
  }

  async prepareHandoff(offer, signal) {
    const { queue, liked, recent, playlists } = store.state;
    const known = [...queue, ...liked, ...recent, ...playlists.flatMap((playlist) => playlist.tracks || [])];
    const tracks = offer.queue.map(({ track: ref, name, artist }) => {
      if (ref.source === 'local') return null;
      const existing = known.find((track) => track.source === ref.source
        && String(track.id) === ref.id && (track.variant || '') === (ref.variant || ''));
      return existing || {
        source: ref.source, id: ref.id, key: Store.keyOf(ref), variant: ref.variant,
        name: typeof name === 'string' ? name : '', artist: typeof artist === 'string' ? artist : '',
      };
    });
    const index = offer.queue.findIndex(({ entryId }) => entryId === offer.currentEntryId);
    if (index < 0 || signal.aborted) return null;
    const local = await matchLocalReferences(offer.queue, known, index, signal);
    for (const [position, track] of local) tracks[position] = track;
    if (!tracks[index] || signal.aborted) return null;
    const response = await resolveTrack(tracks[index], { allowFallback: false, signal });
    if (!response?.url || response.trial || signal.aborted || !(await quickAudioCheck(response.url, 5000))) return null;
    if (signal.aborted) return null;
    return { offer, tracks, index, response };
  }

  async startHandoff(staged, final) {
    const { offer, tracks, index, response } = staged;
    const previous = readQueue(store.state);
    const settings = store.settings;
    const previousMode = { repeat: settings.repeat, shuffle: settings.shuffle, playbackRate: settings.playbackRate };
    const queue = readQueue({
      queue: tracks.map((track, i) => track || {
        source: 'local', id: offer.queue[i].entryId, key: `missing:${offer.queue[i].entryId}`,
        name: offer.queue[i].name || '本机缺少文件', artist: offer.queue[i].artist || '', missing: true,
      }),
      queueEntryIds: offer.queue.map(({ entryId }) => entryId),
      queueIndex: index,
    });
    Object.assign(store.state, queue);
    store.setSettings({ repeat: offer.mode.repeat, shuffle: offer.mode.shuffle, playbackRate: offer.mode.rate });
    store.emit('queue', queue.queue);
    this.restoreRate();
    this._userPaused = final.intent !== 'play';
    const operation = this._load(tracks[index], {
      autoplay: final.intent === 'play', positionMs: final.positionMs, skipOnFailure: false, resolved: response,
    });
    const token = this._resolveToken;
    await operation;
    if (token !== this._resolveToken) return false;
    const started = final.intent === 'play' ? this.state === 'playing' : this.state === 'paused';
    if (!started) {
      this.reset();
      Object.assign(store.state, previous);
      store.setSettings(previousMode);
      store.emit('queue', previous.queue);
      this.restoreRate();
    }
    store.save();
    return started;
  }

  /** 加载并播放 */
  async _load(track, { autoplay = true, positionMs = null, offlineOnly = false, skipOnFailure = true, resolved = null } = {}) {
    if (!track) return;
    const token = ++this._resolveToken;
    const apToken = this._autoplayToken;
    const stillWantsPlay = () => autoplay
      && apToken === this._autoplayToken
      && !this._userPaused
      && token === this._resolveToken;

    // 先停掉旧音频并清 src：解析期间旧歌绝不能再响
    this._restorePosition = null;
    this._clearAudio();

    this.current = track;
    this.restoreVolume();
    this.activeEntryId = store.state.queue[store.state.queueIndex]?.key === track.key
      ? store.state.queueEntryIds[store.state.queueIndex] ?? null : null;
    this._restorePosition = positionMs;
    this.state = 'loading';
    this.lyric = { lines: [], raw: '', tlyric: '' };
    this.emit('track', track);
    this.emit('state', this.state);
    this.emit('lyric', this.lyric);
    this.emit('time', { current: 0, duration: track.duration || 0 });

    // 歌词并行拉取
    this._loadLyric(track, { offlineOnly });

    let res;
    const manualSource = track._manualSource === true;
    if (manualSource) delete track._manualSource;
    try {
      res = resolved || await resolveTrack(track, { allowFallback: true, offlineOnly, manualSource });
      if (!res || !res.url) throw new Error('没有获取到可用的播放地址');
    } catch (e) {
      if (token !== this._resolveToken) return;
      this._clearAudio();
      markFailed(track, e.message);
      this._sessionFailed.add(track.key || Store.keyOf(track));
      this._autoSkipCount++;
      this.state = 'error';
      this.emit('error', { message: e.message, track });
      this.emit('state', this.state);
      // 歌单里当前这首所有平台都解析不出来时，自动往后切到第一首可播的歌（不无限循环）
      if (skipOnFailure && autoplay && store.settings.autoNext && stillWantsPlay()) this._skipToPlayable(track, token, apToken);
      return;
    }
    if (token !== this._resolveToken) return; // 已被更新的请求取代或已清空

    clearFailed(track);
    this._autoSkipCount = 0;
    this.emit('playable', track);

    if (res.cover && !track.cover) {
      track.cover = res.cover;
      this.emit('track', track);
    }
    if (res.fallbackFrom || res.viaLx) {
      this.emit('fallback', {
        from: track.source,
        via: res.matched || res.matchedKw || null,
        matched: res.matched || null,
        lxName: res.viaLx || '',
        track,
      });
    }
    if (res.trial) {
      this.emit('trial', { reason: res.trialReason || '仅找到试听片段', track });
    }

    // 如果加载期间用户暂停了（或 autoplay=false 预载），保持静音暂停供用户稍后手动播放
    this.audio.setTrack?.(track, this.activeEntryId, this._restorePosition);
    if (this.audio === this.nativeAudio) this._restorePosition = null;
    this._activeSource = playbackSource(track, res);
    this.audio.src = res.url;
    this.audio.load();
    this._refreshNativeUpcoming();
    if (this.audio.readyState >= 1) this._applyRestorePosition();

    if (stillWantsPlay()) {
      try {
        await this.audio.play();
      } catch (e) {
        if (!stillWantsPlay()) return;
        if (this.audio === this.nativeAudio) {
          this.state = 'error';
          this.emit('state', this.state);
          this.emit('error', { message: e.message, track });
          return;
        }
        this._markBlocked(track, e);
        return;
      }
      if (token !== this._resolveToken) return;
      if (!stillWantsPlay()) {
        try { this.audio.pause(); } catch { /* noop */ }
        return;
      }
      this._recordPlayOnce(token);
    } else {
      try { this.audio.pause(); } catch { /* noop */ }
      if (token !== this._resolveToken) return;
      this.state = 'paused';
      this.emit('state', this.state);
    }
  }

  /** 音频播放中加载失败（如直链过期/防盗链）：清掉预检缓存重新走一次完整换源，再不行才切下一首 */
  async _recoverAudioError(track, token, msg) {
    if (!track || token !== this._resolveToken) return;
    const apToken = this._autoplayToken;
    const canAutoPlay = () => apToken === this._autoplayToken && !this._userPaused && token === this._resolveToken;
    if (this._recoverToken === token) {
      this._clearAudio();
      this.state = 'error';
      markFailed(track, msg);
      this._sessionFailed.add(track.key || Store.keyOf(track));
      this._autoSkipCount++;
      this.emit('error', { message: msg, track });
      this.emit('state', this.state);
      if (store.settings.autoNext && canAutoPlay()) this._skipToPlayable(track, token, apToken);
      return;
    }
    this._recoverToken = token;
    if (track.extra) delete track.extra.preResolved;
    try {
      const clean = { ...track };
      delete clean._lxId;
      const res = await resolveTrack(clean, { allowFallback: true, failedSource: this._activeSource });
      if (token !== this._resolveToken || !res?.url) throw new Error('换源未拿到地址');
      clearFailed(track);
      this.audio.setTrack?.(track, this.activeEntryId);
      this._activeSource = playbackSource(track, res);
      this.audio.src = res.url;
      this.audio.load();
      if (!canAutoPlay()) {
        this.audio.pause();
        if (token === this._resolveToken) {
          this.state = 'paused';
          this.emit('state', this.state);
        }
        return;
      }
      await this.audio.play();
      if (token !== this._resolveToken) return;
      if (!canAutoPlay()) {
        this.audio.pause();
        return;
      }
      this._recordPlayOnce(token);
      if (res.fallbackFrom || res.viaLx) {
        this.emit('fallback', { from: track.source, via: res.matched || null, matched: res.matched || null, lxName: res.viaLx || '', track });
      }
    } catch {
      if (token !== this._resolveToken) return;
      this._clearAudio();
      this.state = 'error';
      markFailed(track, msg);
      this._sessionFailed.add(track.key || Store.keyOf(track));
      this._autoSkipCount++;
      this.emit('error', { message: msg, track });
      this.emit('state', this.state);
      if (store.settings.autoNext && canAutoPlay()) this._skipToPlayable(track, token, apToken);
    }
  }

  async _loadLyric(track, { offlineOnly = false } = {}) {
    const token = this._resolveToken;
    const key = lyricTrackKey(track);
    const imported = store.settings.importedLyrics?.[key];
    const document = typeof imported === 'string' ? { raw: imported } : imported;
    if (typeof document?.raw === 'string') {
      this._useImportedLyric(document);
      return;
    }
    if (offlineOnly) return;
    try {
      const { lrc, tlyric, from } = await getLyric(track);
      if (token !== this._resolveToken || this.lyric.from === 'local-file') return;
      const lines = parseLyricTimeline(lrc);
      this._mergeTlyric(lines, tlyric);
      this.lyric = {
        raw: lrc,
        tlyric,
        lines,
        from: from || track.source,
      };
      this.emit('lyric', this.lyric);
      // 外语歌词且平台没给译文 → 调 Bing 自动翻译（不阻塞播放，失败静默）
      this._autoTranslateLyric(token);
    } catch {
      // 拉不到歌词也要通知界面，否则会一直停在初始的「…」
      if (token !== this._resolveToken || this.lyric.from === 'local-file') return;
      this.lyric = { raw: '', tlyric: '', lines: [] };
      this.emit('lyric', this.lyric);
    }
  }

  _useImportedLyric({ raw, translation, romanization }, lines = parseLyricTimeline(raw)) {
    this._mergeTlyric(lines, translation);
    this._mergeTimedLyric(lines, romanization, (line, text) => { line.romanization = text; });
    this.lyric = { raw, lines, tlyric: translation || '', from: 'local-file' };
    this.emit('lyric', this.lyric);
  }

  importLyrics(raw) {
    if (!this.current || typeof raw !== 'string' || raw.length > 512000) return false;
    const lines = parseLyricTimeline(raw);
    if (!lines.length) return false;
    const key = lyricTrackKey(this.current);
    const document = { raw, translation: '', romanization: '' };
    store.setSettings({ importedLyrics: { [key]: document } });
    this._useImportedLyric(document, lines);
    return true;
  }

  importLyricCompanion(kind, text) {
    if (!this.current || this.lyric.from !== 'local-file' ||
      (kind !== 'translation' && kind !== 'romanization') || typeof text !== 'string' || text.length > 512000) return false;
    const key = lyricTrackKey(this.current);
    const stored = store.settings.importedLyrics?.[key];
    const document = typeof stored === 'string' ? { raw: stored } : { ...stored };
    if (!document.raw) return false;
    const lines = parseLyricTimeline(document.raw);
    let matched = false;
    this._mergeTimedLyric(lines, text, () => { matched = true; });
    if (!matched) return false;
    document[kind] = text;
    store.setSettings({ importedLyrics: { [key]: document } });
    this._useImportedLyric(document, lines);
    return true;
  }

  removeImportedLyrics() {
    if (!this.current || this.lyric.from !== 'local-file') return;
    store.setSettings({ importedLyrics: { [lyricTrackKey(this.current)]: null } });
    this.lyric = { raw: '', lines: [], tlyric: '' };
    this.emit('lyric', this.lyric);
    void this._loadLyric(this.current);
  }

  /** 把平台自带的翻译歌词（tlyric）按时间轴合并到原歌词行上 → line.trans */
  _mergeTlyric(lines, tlyric) {
    this._mergeTimedLyric(lines, tlyric, (line, text) => { line.translation = line.trans = text; });
  }

  _mergeTimedLyric(lines, tlyric, assign) {
    if (!tlyric || !lines.length) return;
    const tlines = parseLyricTimeline(tlyric);
    if (!tlines.length) return;
    let j = 0;
    for (const line of lines) {
      while (j < tlines.length && tlines[j].t < line.t - 80) j++;
      if (j < tlines.length && Math.abs(tlines[j].t - line.t) <= 80 && tlines[j].text) {
        assign(line, tlines[j].text);
      }
    }
  }

  /**
   * 自动翻译外语歌词（Bing）。
   * 已有平台译文、不是外语、或设置里关掉时直接跳过。
   */
  async _autoTranslateLyric(token) {
    if (store.settings.translateLyrics === false) return;
    const lyricRef = this.lyric;
    const lines = lyricRef?.lines || [];
    if (!lines.length) return;
    if (lines.some((l) => l.trans)) return;
    if (!lyricNeedsTranslation(lines)) return;
    try {
      const trans = await translateLines(lines);
      if (token !== this._resolveToken || this.lyric !== lyricRef) return;
      let any = false;
      lines.forEach((l, i) => {
        if (trans[i]) { l.translation = l.trans = trans[i]; any = true; }
      });
      if (!any) return;
      this.lyric = { ...lyricRef, translated: true, transSource: 'bing' };
      this.emit('lyric', this.lyric);
    } catch (e) {
      // 翻译失败不影响播放，歌词照常显示原文
      console.warn('[player] 歌词翻译失败', e);
    }
  }

  /** 设置里切换「自动翻译外语歌词」后即时生效：先还原平台译文，再按开关决定是否重译 */
  async retranslateLyric() {
    const token = this._resolveToken;
    const lines = this.lyric?.lines || [];
    if (!lines.length) return;
    lines.forEach((l) => { delete l.trans; l.translation = ''; });
    this._mergeTlyric(lines, this.lyric.tlyric);
    this.emit('lyric', this.lyric);
    if (store.settings.translateLyrics === false) return;
    await this._autoTranslateLyric(token);
  }

  /* ---------------- 控制 ---------------- */
  async toggle() {
    if (this.current && !this.audio.paused) return this.pause();
    this._userPaused = false;
    if (!this.current) {
      // 没有当前曲目时，从队列或喜欢的歌开始；首次播必须把索引写回队列（否则仍是 -1）
      const q = store.state.queue;
      if (q.length) {
        const startIdx = store.state.queueIndex >= 0 && store.state.queueIndex < q.length
          ? store.state.queueIndex : 0;
        store.state.queueIndex = startIdx;
        store.save();
        this.emit('queueindex', startIdx);
        const checkpoint = readCheckpoint();
        const positionMs = checkpoint?.entryId === store.state.queueEntryIds[startIdx] ? checkpoint.positionMs : null;
        return this._load(q[startIdx], { positionMs });
      }
      if (store.state.liked.length) return this.playList(store.state.liked, 0);
      return;
    }
    // 上次解析失败或 audio 已无地址：点播放 = 重试当前曲目，而不是去放残留的旧歌
    if (this.state === 'error' || !this.audio.getAttribute('src')) {
      this._autoplayToken++;
      return this._load(this.current);
    }
    return this.resume();
  }

  pause() {
    this.crossfade?.cancel();
    this._userPaused = true;
    this._autoplayToken++;
    this._waitingGesture = false;
    this.audio.pause();
    this.checkpoint();
    if (this.state === 'loading') {
      this.state = 'paused';
      this.emit('state', this.state);
    }
  }

  /** 停止播放并彻底清空当前曲目（清空队列时调用，使未完成的加载立即失效） */
  reset() {
    this._userPaused = false;
    this._resolveToken++;
    this._autoplayToken++;
    this._waitingGesture = false;
    this.activeEntryId = null;
    this._restorePosition = null;
    saveCheckpoint(null, 0);
    this._clearAudio();
    this.current = null;
    this.restoreVolume();
    this.lyric = { lines: [], raw: '', tlyric: '' };
    this.state = 'idle';
    this.emit('track', null);
    this.emit('state', 'idle');
    this.emit('lyric', this.lyric);
    this.emit('time', { current: 0, duration: 0 });
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.playbackState = 'none';
      } catch { /* noop */ }
    }
  }

  /** 从队列移除第 index 首；仅删到「正在播放的那一项」（按队列位置而非曲名）才切到后继 */
  async removeFromQueue(index) {
    const q = store.state.queue;
    if (index < 0 || index >= q.length) return;
    const curIdx = store.state.queueIndex;
    const hasValidCur = Number.isInteger(curIdx) && curIdx >= 0 && curIdx < q.length;
    // 队列里可能有同名同 ID 的重复曲目：位置有效时只比较位置，绝不用 key 判断「是不是当前这首」
    const isCurrent = hasValidCur ? index === curIdx : false;
    const wasPlaying = !this._userPaused && (this.state === 'playing' || this.state === 'loading' || !this.audio.paused);

    store.removeFromQueue(index);
    const after = store.state.queue;
    if (!after.length) {
      store.state.queueIndex = -1;
      store.save();
      this.reset();
      return;
    }

    if (isCurrent) {
      let nextIdx = index < after.length ? index : 0;
      store.state.queueIndex = nextIdx;
      store.save();
      this.emit('queueindex', nextIdx);
      await this._load(after[nextIdx], { autoplay: wasPlaying });
    } else {
      this.emit('queueindex', store.state.queueIndex);
    }
  }

  async resume() {
    this._userPaused = false;
    if (!this.current) return this.toggle();
    const track = this.current;
    const token = this._resolveToken;
    const intent = ++this._autoplayToken;
    if (this.state === 'error' || !this.audio.getAttribute('src')) return this._load(track);
    this._waitingGesture = false;
    try {
      await this.audio.play();
      if (token !== this._resolveToken) return;
      if (intent !== this._autoplayToken || this._userPaused) {
        if (this._userPaused) this.audio.pause();
        return;
      }
      this._recordPlayOnce(token);
    } catch (e) {
      if (token === this._resolveToken && intent === this._autoplayToken && !this._userPaused) {
        this._markBlocked(track, e);
      }
    }
  }

  /** 自动播放被浏览器/WebView 拦截：记住状态，等下一次用户手势自动续播 */
  _markBlocked(track, error) {
    this._waitingGesture = true;
    this.state = 'paused';
    this.emit('state', this.state);
    this.emit('blocked', { track, error });
  }

  /** 下一首；manual=true 表示用户主动切歌（单曲循环时不重复同一首） */
  async next(manual = false) {
    this._userPaused = false;
    const q = store.state.queue;
    if (!q.length) return;

    if (store.settings.repeat === 'one' && !manual) {
      this.audio.currentTime = 0;
      return this.audio.play().catch(() => {});
    }

    let nextIndex;
    if (store.settings.shuffle) {
      nextIndex = this._randomIndex(q.length, store.state.queueIndex);
    } else if (store.state.queueIndex < 0) {
      nextIndex = 0; // 尚未开始播放队列时，下一首就是第一首
    } else {
      nextIndex = store.state.queueIndex + 1;
    }

    if (nextIndex >= q.length) {
      if (store.settings.repeat === 'all' || manual) {
        nextIndex = 0;
      } else {
        this.state = 'paused';
        this.emit('state', this.state);
        return;
      }
    }
    store.state.queueIndex = nextIndex;
    store.save();
    this.emit('queueindex', nextIndex);
    await this._load(q[nextIndex]);
  }

  async prev() {
    this._userPaused = false;
    const q = store.state.queue;
    if (!q.length) return;
    // 播放超过 3 秒时，先回到本曲开头
    if (this.audio.currentTime > 3) {
      this.audio.currentTime = 0;
      return;
    }
    let prevIndex = store.state.queueIndex - 1;
    if (prevIndex < 0) prevIndex = store.settings.repeat === 'all' ? q.length - 1 : 0;
    store.state.queueIndex = prevIndex;
    store.save();
    this.emit('queueindex', prevIndex);
    await this._load(q[prevIndex]);
  }

  _randomIndex(len, exclude) {
    if (len <= 1) return 0;
    let idx = exclude;
    let guard = 0;
    while (idx === exclude && guard++ < 12) idx = Math.floor(Math.random() * len);
    return idx;
  }

  /** 当前曲彻底失败后自动顺延到后面第一个未失败的曲目（仅向前，不开循环就不回卷） */
  _skipToPlayable(failedTrack, token, apToken = this._autoplayToken) {
    const q = store.state.queue || [];
    // 用户已暂停或已换歌/清空：解析或重试失败后绝不自动跳歌或恢复出声
    if (this._userPaused || apToken !== this._autoplayToken) return;
    if (q.length < 2 || token !== this._resolveToken) return;
    if (this._autoSkipCount >= q.length) return;
    const curIdx = store.state.queueIndex >= 0
      ? store.state.queueIndex
      : q.findIndex((x) => Store.keyOf(x) === Store.keyOf(failedTrack));
    const start = curIdx >= 0 ? curIdx : 0;
    const loop = store.settings.repeat === 'all';
    for (let step = 1; step < q.length; step++) {
      if (this._userPaused || apToken !== this._autoplayToken) return;
      const raw = start + step;
      if (!loop && raw >= q.length) break;
      const idx = raw % q.length;
      const cand = q[idx];
      if (!cand || Store.keyOf(cand) === Store.keyOf(failedTrack)) continue;
      if (isFailed(cand) || this._sessionFailed.has(Store.keyOf(cand))) continue;
      store.state.queueIndex = idx;
      store.save();
      this.emit('queueindex', idx);
      this.emit('skipfailed', { from: failedTrack, to: cand });
      this._load(cand, { autoplay: true });
      return;
    }
  }

  async _handleEnded() {
    if (this._userPaused || !store.settings.autoNext) {
      this.state = 'paused';
      this.emit('state', this.state);
      return;
    }
    await this.next(false);
  }

  /** 跳到列表中的某一首 */
  async jumpTo(index) {
    this._userPaused = false;
    const q = store.state.queue;
    if (index < 0 || index >= q.length) return;
    store.state.queueIndex = index;
    store.save();
    this.emit('queueindex', index);
    await this._load(q[index]);
  }

  /* ---------------- 进度 / 音量 ---------------- */
  seek(ms) {
    const d = this.audio.duration;
    if (!d || !isFinite(d)) return;
    this.crossfade?.cancel();
    this.audio.currentTime = Math.max(0, Math.min(d - 0.05, ms / 1000));
    this.checkpoint();
    // 通知界面：进度条 / 歌词跳转后需要立即按新位置重新对齐歌词
    this.emit('seek', ms);
  }

  setVolume(v) {
    const vol = Math.max(0, Math.min(1, v));
    store.setSettings({ volume: vol, muted: vol === 0 });
    this.restoreVolume();
    this.emit('volume', vol);
  }

  toggleMute() {
    this.audio.muted = !this.audio.muted;
    store.setSettings({ muted: this.audio.muted });
    this.emit('volume', this.audio.muted ? 0 : store.settings.volume);
    return this.audio.muted;
  }

  setRepeat(mode) {
    store.setSettings({ repeat: mode });
    this.emit('repeat', mode);
  }

  cycleRepeat() {
    const order = ['off', 'all', 'one'];
    const cur = store.settings.repeat || 'off';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    this.setRepeat(next);
    return next;
  }

  toggleShuffle() {
    const next = !store.settings.shuffle;
    store.setSettings({ shuffle: next });
    this.emit('shuffle', next);
    return next;
  }

  /* ---------------- MediaSession ---------------- */
  _updateMediaSession() {
    if (this.audio === this.nativeAudio) return;
    if (!('mediaSession' in navigator) || !this.current) return;
    const t = this.current;
    const artwork = t.cover ? [{ src: t.cover, sizes: '512x512', type: 'image/jpeg' }] : [];
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.name,
        artist: t.artist,
        album: t.album,
        artwork,
      });
      navigator.mediaSession.setActionHandler('play', () => playbackSession.play());
      navigator.mediaSession.setActionHandler('pause', () => playbackSession.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => playbackSession.previous());
      navigator.mediaSession.setActionHandler('nexttrack', () => playbackSession.next());
      navigator.mediaSession.setActionHandler('seekto', (d) => {
        if (d.seekTime != null) playbackSession.seek(d.seekTime * 1000);
      });
    } catch {
      /* 某些浏览器不支持 */
    }
  }

  get lyricOffsetMs() {
    if (!this.current || !this.lyric.from) return 0;
    return Number(store.settings.lyricOffsets?.[lyricOffsetKey(this.current, this.lyric.from)]) || 0;
  }

  setLyricOffset(offsetMs) {
    if (!this.current || !this.lyric.from || !Number.isFinite(offsetMs)) return;
    const key = lyricOffsetKey(this.current, this.lyric.from);
    const lyricOffsets = { ...store.settings.lyricOffsets };
    const offset = Math.max(-30000, Math.min(30000, Math.round(offsetMs)));
    if (offset) lyricOffsets[key] = offset;
    else delete lyricOffsets[key];
    store.setSettings({ lyricOffsets });
    this.emit('lyric-offset', offset);
  }

  get lyricTimeMs() {
    return lyricClock(this.audio.currentTime * 1000, this.lyricOffsetMs);
  }

  currentLyricIndex() {
    return currentLyricLine(this.lyric?.lines || [], this.lyricTimeMs);
  }
}

export const player = new Player();
export const playbackSession = createPlaybackSession(player, store);
export default player;
