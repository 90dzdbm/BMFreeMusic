import { imgUrl } from '../api/gateway.js';
import { uid } from '../core/util.js';

export function nativeUpcomingEntries({ queue, queueEntryIds, settings }, entryId) {
  const index = queueEntryIds.indexOf(entryId);
  if (index < 0 || settings.autoNext === false || settings.shuffle || settings.repeat === 'one') return [];

  const remaining = settings.repeat === 'all' ? queue.length - 1 : queue.length - index - 1;
  const upcoming = [];
  for (let offset = 1; offset <= Math.min(12, remaining); offset++) {
    const next = (index + offset) % queue.length;
    const track = queue[next];
    if (track?.source !== 'local' || !track.extra?.androidUri || track.missing) break;
    upcoming.push({ track, entryId: queueEntryIds[next] });
  }
  return upcoming;
}

function artworkUrl(track) {
  if (!/^https?:\/\//i.test(track?.cover || '')) return '';
  const result = new URL(imgUrl(track.cover, '', 96), location.href);
  return result.origin === location.origin && result.pathname === '/api/img' ? result.href : '';
}

const HANDOFF_KEY = 'bmfm-android-engine-handoff';

export function saveEngineHandoff(handoff) {
  try { sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(handoff)); } catch { /* the regular checkpoint is still saved */ }
}

export function takeEngineHandoff() {
  try {
    const data = sessionStorage.getItem(HANDOFF_KEY);
    sessionStorage.removeItem(HANDOFF_KEY);
    return data ? JSON.parse(data) : null;
  } catch { return null; }
}

export class AndroidAudio {
  constructor(bridge, initial) {
    this.bridge = bridge;
    this.events = document.createElement('span');
    this.snapshot = initial;
    this.sampledAt = performance.now();
    this.id = initial.id || '';
    this.entryId = initial.entryId || '';
    this.src = initial.id ? 'native:session' : '';
    this.track = null;
    this.pending = null;
    this.error = null;
    this.volumeLevel = 1;
    this.isMuted = false;
    this.rate = Number(initial.rate) || 1;
    this.clientId = uid('renderer');
    this.commandSequence = 0;
  }

  get currentTime() {
    const sample = this.snapshot;
    const elapsed = sample.playing ? Math.max(0, performance.now() - this.sampledAt) * (Number(sample.rate) || this.rate) : 0;
    const seconds = (Number(sample.positionMs || 0) + elapsed) / 1000;
    return Number.isFinite(this.duration) ? Math.min(seconds, this.duration) : seconds;
  }

  set currentTime(seconds) {
    if (!Number.isFinite(seconds) || !this.id) return;
    this.snapshot = { ...this.snapshot, positionMs: seconds * 1000 };
    this.sampledAt = performance.now();
    this.command('seek', { positionMs: Math.round(seconds * 1000) });
  }

  get duration() {
    return Number.isFinite(this.snapshot.durationMs) ? this.snapshot.durationMs / 1000 : NaN;
  }
  get readyState() { return this.snapshot.ready ? 1 : 0; }
  get paused() { return this.snapshot.ended || (!this.snapshot.wantsPlay && !this.pending); }
  get playbackRate() { return this.rate; }
  set playbackRate(value) {
    if (!Number.isFinite(value)) return;
    this.rate = Math.min(2, Math.max(0.5, value));
    this.command('rate', { rate: this.rate });
  }
  get volume() { return this.volumeLevel; }
  set volume(value) {
    this.volumeLevel = Math.min(1, Math.max(0, value));
    this.updateVolume();
  }
  get muted() { return this.isMuted; }
  set muted(value) { this.isMuted = !!value; this.updateVolume(); }

  updateVolume() { this.command('volume', { volume: this.muted ? 0 : this.volume }); }
  addEventListener(name, handler) { this.events.addEventListener(name, handler); }
  dispatch(name) { this.events.dispatchEvent(new Event(name)); }
  getAttribute(name) { return name === 'src' && this.src ? this.src : null; }
  removeAttribute(name) { if (name === 'src') this.src = ''; }
  setTrack(track, entryId, positionMs) { this.track = track; this.nextEntryId = entryId; this.resumeAt = positionMs; }

  command(action, args = {}) {
    this.bridge.nativeAudioCommand(JSON.stringify({
      action, id: this.id, entryId: this.entryId, clientId: this.clientId,
      commandSequence: ++this.commandSequence, ...args,
    }));
  }

  load() {
    this.cancelPlay('播放已切换');
    const revision = this.snapshot.revision;
    if (!this.src) {
      if (this.id) this.command('clear');
      this.id = '';
      this.snapshot = { revision };
      return;
    }
    this.id = uid('audio');
    this.entryId = this.nextEntryId || '';
    this.snapshot = { revision };
    this.error = null;
    const uri = this.track?.extra?.androidUri || new URL(this.src, location.href).href;
    this.command('load', {
      url: uri, entryId: this.entryId, trackKey: this.track?.key, positionMs: this.resumeAt,
      title: this.track?.name, artist: this.track?.artist, album: this.track?.album,
      artwork: artworkUrl(this.track),
    });
  }

  setUpcoming(tracks) {
    if (!this.id || this.id.startsWith('bmfm:track:')) return;
    const upcoming = tracks.map(({ track, entryId }) => ({
      entryId, trackKey: track.key, url: track.extra.androidUri,
      title: String(track.name || '').slice(0, 256),
      artist: String(track.artist || '').slice(0, 256),
      album: String(track.album || '').slice(0, 256),
      artwork: artworkUrl(track),
    }));
    // Keep the bridge message below its size limit, including unusual provider URIs.
    while (upcoming.length && JSON.stringify(upcoming).length > 30_000) upcoming.pop();
    const key = JSON.stringify([this.id, upcoming]);
    if (key === this.upcomingKey) return;
    this.upcomingKey = key;
    this.command('upcoming', { tracks: upcoming });
  }

  play() {
    if (!this.id) return Promise.reject(new Error('没有准备好的音频'));
    if (this.snapshot.playing) return Promise.resolve();
    if (this.pending) return this.pending.promise;
    if (this.error) return Promise.reject(new Error(this.error.code));
    const pending = {};
    pending.promise = new Promise((resolve, reject) => {
      pending.resolve = resolve;
      pending.reject = reject;
    });
    pending.timer = setTimeout(() => {
      this.command('pause');
      this.cancelPlay('原生播放启动超时');
    }, 18000);
    this.pending = pending;
    this.command('play');
    return pending.promise;
  }

  cancelPlay(reason) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    if (reason) pending.reject(new Error(reason));
    else pending.resolve();
  }

  pause() {
    if (this.id) this.command('pause');
    this.cancelPlay('已暂停');
  }

  receive(snapshot) {
    if (snapshot.connected && snapshot.queueAction) {
      if (snapshot.id === this.id && this.id && ['next', 'previous'].includes(snapshot.queueAction)) {
        this.dispatch(`native-${snapshot.queueAction}`);
      }
      return;
    }
    if (!snapshot.connected || snapshot.revision <= this.snapshot.revision) return;
    if (this.commandSequence && (snapshot.clientId !== this.clientId || snapshot.commandSequence < this.commandSequence)) return;
    if (snapshot.id !== this.id && snapshot.id && (Array.isArray(snapshot.carQueue) || snapshot.nativeQueue === true)) {
      this.cancelPlay('播放已切换');
      this.id = snapshot.id;
      this.entryId = snapshot.entryId;
      this.src = 'native:session';
      this.snapshot = snapshot;
      this.sampledAt = performance.now();
      this.error = snapshot.error ? { code: snapshot.error } : null;
      this.dispatch('native-track');
      this.dispatch('timeupdate');
      return;
    }
    if (!this.id || snapshot.id !== this.id) return;
    const last = this.snapshot;
    const pendingBefore = !!this.pending;
    this.snapshot = snapshot;
    this.sampledAt = performance.now();
    if (snapshot.error) {
      this.error = { code: snapshot.error };
      this.cancelPlay(snapshot.error);
      if (!last.error && !pendingBefore) this.dispatch('error');
      return;
    }
    if (snapshot.durationMs !== last.durationMs) this.dispatch('durationchange');
    if (snapshot.ready && !last.ready) this.dispatch('loadedmetadata');
    if (snapshot.buffering !== !!last.buffering) this.dispatch(snapshot.buffering ? 'waiting' : 'canplay');
    if (snapshot.playing && !last.playing) {
      this.dispatch('play');
      this.dispatch('playing');
      this.cancelPlay();
    } else if (!snapshot.wantsPlay && (last.playing || last.wantsPlay) && !snapshot.ended) {
      this.cancelPlay('已暂停');
      this.dispatch('pause');
    } else if (last.playing && !snapshot.playing && snapshot.wantsPlay && !snapshot.ended) {
      this.dispatch('interrupted');
    }
    this.dispatch('timeupdate');
    if (snapshot.ended && !last.ended) this.dispatch('ended');
  }
}

export function connectAndroidAudio(bridge) {
  return new Promise((resolve) => {
    let audio;
    const finish = (value) => {
      clearTimeout(timer);
      if (!value) {
        delete window.__bmfmNativeAudio;
        bridge.cancelNativeAudio?.();
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 2800);
    window.__bmfmNativeAudio = (json) => {
      const snapshot = JSON.parse(json);
      if (audio) { audio.receive(snapshot); return; }
      if (!snapshot.connected) { finish(null); return; }
      audio = new AndroidAudio(bridge, snapshot);
      finish(audio);
    };
    bridge.connectNativeAudio();
  });
}
