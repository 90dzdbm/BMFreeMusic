const key = 'bmfm:player-checkpoint:v1';
let repository = null;
let snapshot = null;

function valid(value) {
  return typeof value?.entryId === 'string' && value.entryId.length > 0 && value.entryId.length <= 256 &&
    Number.isFinite(value.positionMs) && value.positionMs >= 0;
}

export async function useCheckpointRepository(next) {
  const saved = await next.readCheckpoint();
  const legacy = saved === undefined ? readCheckpoint() : null;
  if (legacy) await next.saveCheckpoint(legacy);
  repository = next;
  snapshot = valid(saved) ? saved : (legacy || null);
}

export function readCheckpoint() {
  if (repository) return snapshot;
  try {
    const value = JSON.parse(localStorage.getItem(key));
    if (valid(value)) return value;
  } catch { /* a checkpoint is optional */ }
  return null;
}

export function saveCheckpoint(entryId, positionMs) {
  const value = entryId ? { entryId, positionMs } : null;
  if (repository) {
    snapshot = valid(value) ? value : null;
    void repository.saveCheckpoint(snapshot).catch(() => {});
    return;
  }
  try {
    if (!entryId) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* the queue remains in the main store */ }
}
