import { uid } from '../util.js';

export function newQueueEntryId() {
  return globalThis.crypto?.randomUUID?.() || uid('entry');
}

// Legacy IDs are deterministic across preview, import and restart.
export function readQueue(state) {
  const raw = Array.isArray(state.queue) ? state.queue : [];
  const oldIds = Array.isArray(state.queueEntryIds) ? state.queueEntryIds : [];
  const requested = Number.isInteger(state.queueIndex) ? state.queueIndex : 0;
  const queue = [];
  const queueEntryIds = [];
  const used = new Set();
  let before = 0;
  for (const [index, track] of raw.entries()) {
    if (!track || typeof track !== 'object' || Array.isArray(track)) continue;
    if (index < requested) before++;
    let id = oldIds[index];
    if (typeof id !== 'string' || !id || used.has(id)) {
      id = `legacy:${index}`;
      while (used.has(id)) id += ':';
    }
    used.add(id);
    queueEntryIds.push(id);
    queue.push(track);
  }
  return {
    queue,
    queueEntryIds,
    queueIndex: queue.length ? Math.min(queue.length - 1, before) : -1,
  };
}
