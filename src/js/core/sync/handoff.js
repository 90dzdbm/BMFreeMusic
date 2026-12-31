import { uid } from '../util.js';

const TRANSFER_TTL_MS = 30_000;

function trackReference(track) {
  if (!track || typeof track.source !== 'string' || typeof track.id !== 'string' || !track.id) {
    throw new Error('INVALID_TRACK');
  }
  if (track.source === 'local') {
    const contentId = track.extra?.contentId;
    if (typeof contentId !== 'string' || !contentId) return { source: 'local', unavailable: true };
    const size = track.extra?.size;
    return { source: 'local', contentId,
      ...(Number.isSafeInteger(size) && size > 0 ? { size } : {}) };
  }
  return {
    source: track.source,
    id: track.id,
    ...(typeof track.variant === 'string' && track.variant ? { variant: track.variant } : {}),
  };
}

export function createHandoffOffer({ session, queue, queueEntryIds, settings }, now = Date.now()) {
  if (!session.entryId || !queueEntryIds.includes(session.entryId)
      || queue.length !== queueEntryIds.length || new Set(queueEntryIds).size !== queue.length
      || !Number.isFinite(session.positionMs) || session.positionMs < 0) throw new Error('INVALID_QUEUE');
  return {
    transferId: uid('handoff'),
    expiresAt: now + TRANSFER_TTL_MS,
    sessionId: session.sessionId,
    queueRevision: session.queueRevision,
    currentEntryId: session.entryId,
    positionMs: session.positionMs,
    intent: session.intent === 'play' ? 'play' : 'pause',
    queue: queue.map((track, index) => ({
      entryId: queueEntryIds[index],
      track: trackReference(track),
      name: typeof track.name === 'string' ? track.name.slice(0, 120) : '',
      artist: typeof track.artist === 'string' ? track.artist.slice(0, 120) : '',
    })),
    mode: {
      repeat: ['all', 'one'].includes(settings.repeat) ? settings.repeat : 'off',
      shuffle: settings.shuffle === true,
      rate: Number(settings.playbackRate) >= 0.5 && Number(settings.playbackRate) <= 2
        ? Number(settings.playbackRate) : 1,
    },
  };
}

/** Final source-side cutover. The caller supplies the authoritative player operations. */
export function createHandoffSource({ snapshot, pause, now = Date.now }) {
  let transfer = null;

  const current = (id) => transfer?.offer.transferId === id ? transfer : null;
  const matches = (offer, state) => state.sessionId === offer.sessionId
    && state.entryId === offer.currentEntryId && state.queueRevision === offer.queueRevision;

  return {
    offer(data) {
      if (transfer?.phase === 'pausing'
          || (transfer?.phase === 'paused' && transfer.offer.expiresAt > now())) {
        throw new Error('HANDOFF_ALREADY_PENDING');
      }
      const offer = createHandoffOffer(data, now());
      transfer = { offer, phase: 'offered' };
      return offer;
    },

    ready(id) {
      const item = current(id);
      if (!item || item.offer.expiresAt <= now()) return Promise.reject(new Error('HANDOFF_EXPIRED'));
      if (item.phase === 'cancelled' || item.phase === 'failed') return Promise.reject(new Error('HANDOFF_NOT_AVAILABLE'));
      if (item.finalPosition) return item.finalPosition;
      if (item.phase !== 'offered') return Promise.reject(new Error('HANDOFF_NOT_AVAILABLE'));
      item.phase = 'pausing';
      item.finalPosition = Promise.resolve().then(async () => {
        const before = snapshot();
        if (!matches(item.offer, before) || item.offer.expiresAt <= now()) throw new Error('SOURCE_CHANGED');
        await pause();
        const after = snapshot();
        if (!matches(item.offer, after) || after.intent !== 'pause') throw new Error('SOURCE_CHANGED');
        item.phase = 'paused';
        return { transferId: id, positionMs: after.positionMs, intent: before.intent };
      }).catch((error) => {
        item.phase = 'failed';
        throw error;
      });
      return item.finalPosition;
    },

    finish(id) {
      const item = current(id);
      if (!item || item.offer.expiresAt <= now()) return false;
      if (item.phase === 'completed') return true;
      if (item.phase !== 'paused') return false;
      item.phase = 'completed';
      return true;
    },

    cancel(id) {
      const item = current(id);
      if (!item || item.phase === 'completed' || item.phase === 'pausing') return false;
      item.phase = 'cancelled';
      return true;
    },
  };
}

function validateOffer(offer, now) {
  if (!offer || typeof offer.transferId !== 'string' || offer.transferId.length > 128
      || !Number.isSafeInteger(offer.expiresAt) || offer.expiresAt <= now
      || offer.expiresAt - now > TRANSFER_TTL_MS + 5000
      || !Array.isArray(offer.queue) || !offer.queue.length || offer.queue.length > 2000
      || !Number.isFinite(offer.positionMs) || offer.positionMs < 0
      || !['play', 'pause'].includes(offer.intent)
      || !offer.mode || !['off', 'all', 'one'].includes(offer.mode.repeat)
      || typeof offer.mode.shuffle !== 'boolean'
      || !Number.isFinite(offer.mode.rate) || offer.mode.rate < 0.5 || offer.mode.rate > 2) {
    throw new Error('INVALID_HANDOFF');
  }
  const ids = new Set();
  for (const entry of offer.queue) {
    const ref = entry?.track;
    if (typeof entry?.entryId !== 'string' || !entry.entryId || ids.has(entry.entryId)
        || typeof ref?.source !== 'string'
        || (ref.source === 'local' ? !ref.unavailable && !ref.contentId : typeof ref.id !== 'string' || !ref.id)) {
      throw new Error('INVALID_HANDOFF_QUEUE');
    }
    ids.add(entry.entryId);
  }
  if (!ids.has(offer.currentEntryId)) throw new Error('INVALID_HANDOFF_TARGET');
}

/** Receiving device. Transport operations belong to the authenticated peer session. */
export function createHandoffReceiver({ prepare, start, ready, finish, now = Date.now }) {
  let active = null;
  const completed = new Map();

  async function confirm(item) {
    if (!await finish(item.offer.transferId)) throw new Error('HANDOFF_CONFIRMATION_PENDING');
    item.phase = 'completed';
    const result = { transferId: item.offer.transferId, positionMs: item.final.positionMs };
    completed.set(item.offer.transferId, result);
    if (completed.size > 100) completed.delete(completed.keys().next().value);
    return result;
  }

  return {
    accept(offer) {
      const id = offer?.transferId;
      if (completed.has(id)) return Promise.resolve(completed.get(id));
      if (active?.offer.transferId === id) return active.operation;
      if (active && ['preparing', 'waiting', 'starting', 'confirming'].includes(active.phase)) {
        return Promise.reject(new Error('HANDOFF_ALREADY_PENDING'));
      }
      try { validateOffer(offer, now()); }
      catch (error) { return Promise.reject(error); }
      const item = { offer, phase: 'preparing', abort: new AbortController() };
      active = item;
      item.operation = Promise.resolve().then(async () => {
        const staged = await prepare(offer, item.abort.signal);
        if (!staged) throw new Error('TARGET_UNAVAILABLE');
        if (item.abort.signal.aborted) throw new Error('HANDOFF_CANCELLED');
        if (offer.expiresAt <= now()) throw new Error('HANDOFF_EXPIRED');
        item.phase = 'waiting';
        const final = await ready(id);
        if (final?.transferId !== id || !Number.isFinite(final.positionMs) || final.positionMs < 0
            || !['play', 'pause'].includes(final.intent)) throw new Error('INVALID_HANDOFF_POSITION');
        if (offer.expiresAt <= now()) throw new Error('HANDOFF_EXPIRED');
        item.final = final;
        item.phase = 'starting';
        if (!await start(staged, final)) throw new Error('TARGET_START_FAILED');
        item.phase = 'confirming';
        return confirm(item);
      }).catch((error) => {
        if (item.phase !== 'confirming') item.phase = 'failed';
        throw error;
      });
      return item.operation;
    },

    cancel() {
      if (active?.phase !== 'preparing') return false;
      active.abort.abort();
      return true;
    },

    retryConfirmation() {
      const item = active;
      if (item?.phase !== 'confirming') return Promise.reject(new Error('HANDOFF_NOT_CONFIRMING'));
      if (!item.retry) {
        item.retry = confirm(item).finally(() => { item.retry = null; });
      }
      return item.retry;
    },
  };
}

/** Windows receiver mailbox, polled only by the paired phone that created it. */
export function createHandoffMailbox({ prepare, start, now = Date.now }) {
  let pending = null;
  const matching = (deviceId, id) => pending?.deviceId === deviceId
    && pending.offer.transferId === id ? pending : null;

  return {
    submit(deviceId, offer) {
      validateOffer(offer, now());
      if (matching(deviceId, offer.transferId)) return true;
      if (pending && ['starting', 'committing'].includes(pending.phase)) return false;
      if (pending && pending.offer.expiresAt > now()
          && ['approval', 'preparing', 'ready'].includes(pending.phase)) return false;
      pending?.controller.abort();
      pending = { deviceId, offer, phase: 'approval', controller: new AbortController() };
      return true;
    },

    invitation() {
      if (!pending || pending.phase !== 'approval' || pending.offer.expiresAt <= now()) return null;
      return pending.offer;
    },

    async accept(id) {
      const item = pending;
      if (!item || item.offer.transferId !== id || item.phase !== 'approval' || item.offer.expiresAt <= now()) return false;
      item.phase = 'preparing';
      try {
        item.staged = await prepare(item.offer, item.controller.signal);
        if (item.controller.signal.aborted || item.offer.expiresAt <= now()) {
          item.phase = 'cancelled';
          return false;
        }
        item.phase = item.staged ? 'ready' : 'unavailable';
        return item.phase === 'ready';
      } catch {
        item.phase = 'unavailable';
        return false;
      }
    },

    decline(id) {
      if (!pending || pending.offer.transferId !== id || !['approval', 'preparing', 'ready'].includes(pending.phase)) return false;
      pending.controller.abort();
      pending.phase = 'cancelled';
      return true;
    },

    state(deviceId, id) {
      const item = matching(deviceId, id);
      if (!item) return { phase: 'unknown' };
      if (item.offer.expiresAt <= now() && ['approval', 'preparing', 'ready'].includes(item.phase)) {
        item.controller.abort();
        item.phase = 'expired';
      }
      return { phase: item.phase };
    },

    commit(deviceId, final) {
      const item = matching(deviceId, final?.transferId);
      if (!item) return Promise.resolve({ phase: 'unknown' });
      if (item.started) return item.started;
      if (item.phase !== 'ready' || item.offer.expiresAt <= now()
          || !Number.isFinite(final.positionMs) || final.positionMs < 0
          || !['play', 'pause'].includes(final.intent)) return Promise.resolve({ phase: 'unavailable' });
      item.phase = 'starting';
      item.started = Promise.resolve().then(() => start(item.staged, final)).then(
        (ok) => ({ phase: item.phase = ok ? 'completed' : 'unavailable' }),
        () => ({ phase: item.phase = 'unavailable' }),
      );
      return item.started;
    },

    cancel(deviceId, id) {
      const item = matching(deviceId, id);
      return item ? this.decline(id) : false;
    },
  };
}
