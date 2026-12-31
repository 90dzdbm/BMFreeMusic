import { uid } from '../util.js';

const remoteActions = new Set(['play', 'pause', 'next', 'previous', 'seek', 'volume', 'select']);

const transitions = ['track', 'state', 'queueindex', 'duration', 'ended', 'seek', 'volume'];

export function createPlaybackSession(engine, store, clock = () => performance.now()) {
  const sessionId = uid('playback');
  let revision = 0;
  let queueRevision = 0;
  let disposed = false;
  const commands = new Map();
  const subscribers = new Set();

  function getSnapshot() {
    const duration = engine.current && engine.audio.duration;
    return {
      sessionId,
      revision,
      entryId: engine.activeEntryId ?? store.state.queueEntryIds[store.state.queueIndex] ?? null,
      phase: engine.state,
      intent: engine.playbackIntent,
      positionMs: Math.max(0, (engine.audio.currentTime || 0) * 1000),
      durationMs: Number.isFinite(duration) && duration > 0 ? duration * 1000 : null,
      queueRevision,
      sampledAtMs: clock(),
    };
  }

  function getRemoteSnapshot(offset = 0) {
    const snapshot = getSnapshot();
    const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    const { queue, queueEntryIds } = store.state;
    const describe = (track, entryId) => ({
      entryId,
      name: typeof track.name === 'string' ? track.name.slice(0, 256) : '',
      artist: typeof track.artist === 'string' ? track.artist.slice(0, 256) : '',
    });
    return {
      ...snapshot,
      current: engine.current ? describe(engine.current, snapshot.entryId) : null,
      volume: store.state.settings?.muted ? 0 : store.state.settings?.volume ?? 0.8,
      queue: queue.slice(start, start + 50).map((track, index) => describe(track, queueEntryIds[start + index])),
      nextOffset: start + 50 < queue.length ? start + 50 : null,
    };
  }

  function publish() {
    revision++;
    const snapshot = getSnapshot();
    for (const fn of [...subscribers]) fn(snapshot);
  }

  function queueChanged() {
    queueRevision++;
    publish();
  }
  const cleanups = transitions.map((event) => engine.on(event, publish));
  for (const event of ['queue', 'imported', 'reset']) cleanups.push(store.on(event, queueChanged));

  const actions = {
    load: ({ track, options }) => engine.playTrack(track, options),
    play: () => engine.resume(),
    pause: () => engine.pause(),
    toggle: () => engine.toggle(),
    seek: ({ positionMs }) => {
      if (!Number.isFinite(positionMs) || positionMs < 0) throw new RangeError('Invalid seek position');
      engine.seek(positionMs);
    },
    next: () => engine.next(true),
    previous: () => engine.prev(),
    volume: ({ volume }) => {
      if (!Number.isFinite(volume) || volume < 0 || volume > 1) throw new RangeError('Invalid volume');
      engine.setVolume(volume);
    },
    select: ({ targetEntryId, targetQueueRevision }) => {
      const index = store.state.queueEntryIds.indexOf(targetEntryId);
      if (index < 0 || targetQueueRevision !== queueRevision) throw new Error('Queue changed');
      return engine.jumpTo(index);
    },
    setQueue: ({ tracks, index }) => {
      engine.reset();
      store.setQueue(tracks, index);
    },
  };

  function dispatch(command) {
    if (disposed || command?.sessionId !== sessionId || !command.commandId) {
      return Promise.resolve({ accepted: false, snapshot: getSnapshot() });
    }
    if (commands.has(command.commandId)) return commands.get(command.commandId);
    const action = Object.prototype.hasOwnProperty.call(actions, command.type) && actions[command.type];
    // Bind to the target again after queued renderer callbacks have run.
    const result = Promise.resolve().then(async () => {
      const current = getSnapshot();
      if (disposed || !action || command.entryId !== current.entryId
          || (command.expectedRevision !== undefined && command.expectedRevision !== current.revision)) {
        return { accepted: false, snapshot: current };
      }
      try {
        await action(command);
        return { accepted: true, snapshot: getSnapshot() };
      } catch {
        return { accepted: false, snapshot: getSnapshot() };
      }
    });
    commands.set(command.commandId, result);
    if (commands.size > 256) commands.delete(commands.keys().next().value);
    return result;
  }

  async function dispatchRemote(command) {
    const valid = remoteActions.has(command?.type)
      && typeof command.commandId === 'string' && command.commandId.length > 0
      && command.commandId.length <= 128
      && Number.isSafeInteger(command.expectedRevision) && command.expectedRevision >= 0;
    const result = valid ? await dispatch(command) : { accepted: false };
    return { accepted: result.accepted, snapshot: getRemoteSnapshot() };
  }

  function send(type, args = {}) {
    const { entryId } = getSnapshot();
    return dispatch({ ...args, type, entryId, sessionId, commandId: uid('command') });
  }

  return {
    getSnapshot, dispatch, send, getRemoteSnapshot, dispatchRemote,
    load: (track, options) => send('load', { track, options }),
    play: () => send('play'),
    pause: () => send('pause'),
    seek: (positionMs) => send('seek', { positionMs }),
    next: () => send('next'),
    previous: () => send('previous'),
    setQueue: (tracks, index) => send('setQueue', { tracks, index }),
    subscribe(fn) {
      if (disposed) return () => {};
      subscribers.add(fn);
      fn(getSnapshot());
      return () => subscribers.delete(fn);
    },
    dispose() {
      disposed = true;
      for (const cleanup of cleanups.splice(0)) cleanup();
      subscribers.clear();
      commands.clear();
    },
  };
}
