/**
 * player.js — 播放内核
 *
 * 负责：队列调度、URL 解析、播放控制、循环/随机、MediaSession、事件广播
 */

import { store, Store } from './store.js';
import { resolveTrack, getLyric, parseLrc } from '../api/sources.js';
import { translateLines, lyricNeedsTranslation } from '../api/translate.js';
import { markFailed, clearFailed, isFailed } from './playfail.js';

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
    this._playSeq = 0;              // 每次 play() 请求递增，过期 promise 的结果一律丢弃
    this._recordedToken = -1;       // 每次加载只在第一次真正开始播放时记录一次历史
    this._autoSkipCount = 0;
    this._recoverToken = -1;
    this._sessionFailed = new Set();
    this._waitingGesture = false;   // 自动播放被拦，等待用户手势
    this._bindAudio();
    this._restoreVolume();
    // 数据恢复/合并写入队列后同步播放器本体（保留暂停/合并保留原队列时绝不打断当前播放）
    this._offImportApplied = store.on('importapplied', (info) => {
      try { this._onImportApplied(info); } catch (e) { console.error('[player] importapplied', e); }
    });
  }

  /** 导入完成后让播放器与 store 同步（默认暂停，不自动出声，不记播放次数） */
  _onImportApplied(info) {
    if (!info || info.merge) {
      // 合并导入：保留原队列时不打断播放；仅在本机原本没有正在播放内容而队列被补上时预载当前位置（保持暂停）
      if (!info || !info.queueChanged || this.current || !this.audio.paused) return;
      const q = store.state.queue || [];
      const idx = store.state.queueIndex;
      this._userPaused = true;
      if (q.length && Number.isInteger(idx) && idx >= 0 && idx < q.length) {
        return this._load(q[idx], { autoplay: false }).catch(() => {});
      }
      return;
    }
    return this.applyRestoredQueue();
  }

  /**
   * 完整恢复后的播放器同步：
   * - 递增 _resolveToken/_autoplayToken/_playSeq，取消一切在途解析、歌词翻译、play() 结果和自动重试；
   * - 停掉旧 audio，应用新音量与静音设置，清空旧曲目/歌词/进度再加载恢复位置曲目；
   * - 保持暂停（用户按播放才从恢复位置出声，恢复动作本身不计播放次数）；
   * - 非空与空队列都不会让旧请求回写；重复曲目靠索引定位不靠 ID。
   */
  applyRestoredQueue() {
    this._userPaused = true;
    this._autoplayToken++;
    this._resolveToken++;
    this._playSeq++;
    this._recoverToken = -1;
    this._waitingGesture = false;
    this._autoSkipCount = 0;
    this._sessionFailed.clear();
    this._clearAudio();
    this._restoreVolume();
    this.emit('volume', this.audio.muted ? 0 : this.audio.volume);

    const s = store.settings || {};
    const q = Array.isArray(store.state.queue) ? store.state.queue : [];
    const idx = store.state.queueIndex;
    this.emit('queueindex', idx);
    this.emit('repeat', s.repeat || 'off');

    if (q.length && Number.isInteger(idx) && idx >= 0 && idx < q.length) {
      return this._load(q[idx], { autoplay: false }).catch(() => {});
    }
    // 空队列（或无有效索引）：彻底清空播放器
    this._recordedToken = -1;
    this.current = null;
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
    return Promise.resolve();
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
  _restoreVolume() {
    const s = store.settings;
    this.audio.volume = Math.min(1, Math.max(0, s.volume ?? 0.8));
    this.audio.muted = !!s.muted;
  }

  _bindAudio() {
    const a = this.audio;

    a.addEventListener('play', () => {
      // 用户已经明确暂停时，迟到的 play() 不得再把播放器拉回 playing
      if (this._userPaused) {
        try { a.pause(); } catch { /* noop */ }
        return;
      }
      this.state = 'playing';
      this.emit('state', this.state);
      this._recordPlayOnce(this._resolveToken);
      this._updateMediaSession();
    });

    a.addEventListener('pause', () => {
      if (this.state === 'error') return;
      this.state = 'paused';
      this.emit('state', this.state);
    });

    a.addEventListener('timeupdate', () => {
      this.emit('time', { current: a.currentTime * 1000, duration: (a.duration || 0) * 1000 });
    });

    a.addEventListener('durationchange', () => {
      this.emit('duration', (a.duration || 0) * 1000);
    });

    a.addEventListener('ended', () => {
      this.emit('ended');
      this._handleEnded();
    });

    a.addEventListener('error', () => {
      // 主动清空 src（切歌/停止/清空队列）时浏览器也会触发 error，忽略之
      if (!a.getAttribute('src') || !this.current) return;
      if (this.state === 'loading') return;
      const err = a.error;
      const msg = err ? `音频错误 (code ${err.code})` : '音频加载失败';
      this._recoverAudioError(this.current, this._resolveToken, msg);
    });

    a.addEventListener('waiting', () => this.emit('buffering', true));
    a.addEventListener('canplay', () => this.emit('buffering', false));
    a.addEventListener('playing', () => this.emit('buffering', false));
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
  _clearAudio() {
    const a = this.audio;
    try { a.pause(); } catch { /* noop */ }
    try {
      a.removeAttribute('src');
      a.load();
    } catch { /* noop */ }
  }

  /** 每次 _load 只在第一次真正开始播放时记一次；暂停续播不重复计数，预载未播不计数 */
  _recordPlayOnce(token) {
    if (!this.current || token !== this._resolveToken) return;
    if (this._recordedToken === token) return;
    this._recordedToken = token;
    store.recordPlay(this.current);
  }

  /** 加载并播放 */
  async _load(track, { autoplay = true } = {}) {
    if (!track) return;
    const token = ++this._resolveToken;
    const apToken = this._autoplayToken;
    const stillWantsPlay = () => autoplay
      && apToken === this._autoplayToken
      && !this._userPaused
      && token === this._resolveToken;

    // 先停掉旧音频并清 src：解析期间旧歌绝不能再响
    this._clearAudio();

    this.current = track;
    this.state = 'loading';
    this.lyric = { lines: [], raw: '', tlyric: '' };
    this.emit('track', track);
    this.emit('state', this.state);
    this.emit('lyric', this.lyric);
    this.emit('time', { current: 0, duration: track.duration || 0 });

    // 歌词并行拉取
    this._loadLyric(track);

    let res;
    try {
      res = await resolveTrack(track, { allowFallback: true });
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
      if (autoplay && store.settings.autoNext && stillWantsPlay()) this._skipToPlayable(track, token, apToken);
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
    this.audio.src = res.url;
    this.audio.load();

    if (stillWantsPlay()) {
      const r = await this._playAudio(track, token);
      if (r.stale || !r.ok) return;
      if (!stillWantsPlay()) {
        try { this.audio.pause(); } catch { /* noop */ }
        if (token === this._resolveToken) {
          this.state = 'paused';
          this.emit('state', 'paused');
        }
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
      const res = await resolveTrack(clean, { allowFallback: true });
      if (token !== this._resolveToken || !res?.url) throw new Error('换源未拿到地址');
      clearFailed(track);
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
      const r = await this._playAudio(track, token);
      if (r.stale) return;
      if (!r.ok) {
        if (r.blocked) return; // 真自动播放拦截已由 _markBlocked 进入等待手势状态
        throw r.error || new Error('播放失败');
      }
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

  async _loadLyric(track) {
    const token = this._resolveToken;
    try {
      const { lrc, tlyric, from } = await getLyric(track);
      if (token !== this._resolveToken) return;
      const lines = parseLrc(lrc);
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
      if (token !== this._resolveToken) return;
      this.lyric = { raw: '', tlyric: '', lines: [] };
      this.emit('lyric', this.lyric);
    }
  }

  /** 把平台自带的翻译歌词（tlyric）按时间轴合并到原歌词行上 → line.trans */
  _mergeTlyric(lines, tlyric) {
    if (!tlyric || !lines.length) return;
    const tlines = parseLrc(tlyric);
    if (!tlines.length) return;
    let j = 0;
    for (const line of lines) {
      while (j < tlines.length && tlines[j].t < line.t - 80) j++;
      if (j < tlines.length && Math.abs(tlines[j].t - line.t) <= 80 && tlines[j].text) {
        line.trans = tlines[j].text;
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
        if (trans[i]) { l.trans = trans[i]; any = true; }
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
    lines.forEach((l) => { delete l.trans; });
    this._mergeTlyric(lines, this.lyric.tlyric);
    this.emit('lyric', this.lyric);
    if (store.settings.translateLyrics === false) return;
    await this._autoTranslateLyric(token);
  }

  /* ---------------- 控制 ---------------- */
  async toggle() {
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
        return this._load(q[startIdx]);
      }
      if (store.state.liked.length) return this.playList(store.state.liked, 0);
      return;
    }
    // 上次解析失败或 audio 已无地址：点播放 = 重试当前曲目，而不是去放残留的旧歌
    if (this.state === 'error' || !this.audio.getAttribute('src')) {
      this._autoplayToken++;
      return this._load(this.current);
    }
    if (this.audio.paused) {
      this._waitingGesture = false;
      this._autoplayToken++;
      await this._playAudio(this.current, this._resolveToken);
    } else {
      this.pause();
    }
  }

  pause() {
    this._userPaused = true;
    this._autoplayToken++;
    this._playSeq++;
    this._waitingGesture = false;
    this.audio.pause();
    if (this.state === 'loading') {
      this.state = 'paused';
      this.emit('state', this.state);
    }
    this._updateMediaSession();
  }

  /** 停止播放并彻底清空当前曲目（清空队列时调用，使未完成的加载立即失效） */
  reset() {
    this._userPaused = false;
    this._resolveToken++;
    this._autoplayToken++;
    this._playSeq++;
    this._waitingGesture = false;
    this._clearAudio();
    this.current = null;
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
    if (this.state === 'error' || !this.audio.getAttribute('src')) return this._load(this.current);
    this._waitingGesture = false;
    await this._playAudio(this.current, this._resolveToken);
  }

  /**
   * 统一执行 audio.play() 并按结果分类：
   * - stale（期间切歌/暂停/恢复数据/更新请求）：成功或失败一律丢弃，绝不改 state、绝不动新曲目、绝不碰 _waitingGesture；
   * - 当前请求且为 NotAllowedError：才是自动播放拦截，进入 _markBlocked（blocked = true，等待用户手势）；
   * - 其它当前错误（如 AbortError / 网络或解码失败）：只恢复一致的 paused 状态，不进入手势拦截也不弹授权提示。
   */
  async _playAudio(track, token = this._resolveToken) {
    const seq = ++this._playSeq;
    const isStale = () => seq !== this._playSeq || token !== this._resolveToken || this.current !== track;
    try {
      await this.audio.play();
      if (isStale()) return { ok: false, stale: true };
      this._waitingGesture = false;
      this.state = 'playing';
      this.emit('state', 'playing');
      this._updateMediaSession();
      return { ok: true };
    } catch (e) {
      if (isStale()) return { ok: false, stale: true };
      if (e && e.name === 'NotAllowedError') {
        this._markBlocked(track, e);
        return { ok: false, blocked: true, error: e };
      }
      this._waitingGesture = false;
      if (this.state !== 'error') {
        this.state = 'paused';
        this.emit('state', 'paused');
      }
      this._updateMediaSession();
      return { ok: false, error: e };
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
    this.audio.currentTime = Math.max(0, Math.min(d - 0.05, ms / 1000));
    // 通知界面：进度条 / 歌词跳转后需要立即按新位置重新对齐歌词
    this.emit('seek', ms);
  }

  setVolume(v) {
    const vol = Math.max(0, Math.min(1, v));
    this.audio.volume = vol;
    this.audio.muted = vol === 0;
    store.setSettings({ volume: vol, muted: this.audio.muted });
    this.emit('volume', vol);
  }

  toggleMute() {
    this.audio.muted = !this.audio.muted;
    store.setSettings({ muted: this.audio.muted });
    this.emit('volume', this.audio.muted ? 0 : this.audio.volume);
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
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = !this.current
        ? 'none'
        : (this.state === 'playing' && !this.audio.paused ? 'playing' : 'paused');
    } catch { /* noop */ }
    if (!this.current) return;
    const t = this.current;
    const artwork = t.cover ? [{ src: t.cover, sizes: '512x512', type: 'image/jpeg' }] : [];
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.name,
        artist: t.artist,
        album: t.album,
        artwork,
      });
      navigator.mediaSession.setActionHandler('play', () => this.resume());
      navigator.mediaSession.setActionHandler('pause', () => this.pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => this.prev());
      navigator.mediaSession.setActionHandler('nexttrack', () => this.next(true));
      navigator.mediaSession.setActionHandler('seekto', (d) => {
        if (d.seekTime != null) this.seek(d.seekTime * 1000);
      });
    } catch {
      /* 某些浏览器不支持 */
    }
  }

  /** 当前播放进度对应的歌词行索引 */
  currentLyricIndex() {
    const lines = this.lyric?.lines || [];
    if (!lines.length) return -1;
    const t = this.audio.currentTime * 1000 + 120;
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].t <= t) idx = i;
      else break;
    }
    return idx;
  }
}

export const player = new Player();
export default player;
