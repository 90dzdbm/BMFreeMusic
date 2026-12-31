export function createCrossfade({ prepare, complete, applyGains, restore, createAudio }) {
  let transition = null;

  function cancel() {
    const pending = transition;
    if (!pending) return;
    transition = null;
    pending.abort.abort();
    clearInterval(pending.timer);
    pending.incoming.pause();
    pending.incoming.removeAttribute('src');
    pending.incoming.load();
    restore();
  }

  function finish() {
    const pending = transition;
    if (!pending?.started || pending.incoming.paused) {
      cancel();
      return false;
    }
    if (!pending.valid()) {
      cancel();
      return false;
    }
    transition = null;
    clearInterval(pending.timer);
    complete(pending);
    return true;
  }

  function update({ audio, track, entryId, seconds, valid }) {
    const remaining = (audio.duration - audio.currentTime) / audio.playbackRate;
    if (!Number.isFinite(remaining) || remaining <= 0 || remaining > seconds + 3) return;
    if (!transition) {
      const abort = new AbortController();
      const incoming = createAudio();
      const pending = { audio, incoming, abort, track, entryId, valid };
      transition = pending;
      incoming.preload = 'auto';
      incoming.volume = 0;
      incoming.playbackRate = audio.playbackRate;
      void Promise.resolve().then(() => prepare(track, abort.signal)).then((resolved) => {
        if (transition !== pending) return;
        const url = typeof resolved === 'string' ? resolved : resolved?.url;
        if (!url || !valid()) { cancel(); return; }
        pending.resolved = typeof resolved === 'string' ? null : resolved;
        incoming.src = url;
        incoming.load();
      }).catch(() => { if (transition === pending) cancel(); });
    }
    const pending = transition;
    if (pending.audio !== audio || pending.entryId !== entryId || !pending.valid()) {
      cancel();
      return;
    }
    if (pending.starting || remaining > seconds || remaining < 0.25 || pending.incoming.readyState < 2) return;
    pending.starting = true;
    const fadeDuration = Math.min(seconds, remaining);
    void pending.incoming.play().then(() => {
      if (transition !== pending) { pending.incoming.pause(); return; }
      if (!valid() || audio.paused) { cancel(); return; }
      pending.started = true;
      const initial = audio.currentTime;
      const ramp = () => {
        if (!valid() || pending.incoming.paused || audio.seeking) { cancel(); return; }
        if (audio.ended) { finish(); return; }
        if (audio.paused) { cancel(); return; }
        const mix = Math.min(1, Math.max(0, (audio.currentTime - initial) / (fadeDuration * audio.playbackRate)));
        applyGains(pending, mix);
      };
      pending.timer = setInterval(ramp, 25);
      ramp();
    }).catch(() => { if (transition === pending) cancel(); });
  }

  return { update, finish, cancel };
}
