import { captureLibrary, newJournal, reconcileLibrary, resolveConflict } from './journal.js';
import { projectLibrary, SYNC_CATEGORIES } from './catalog.js';
import { SyncError, checkConditionalWrites, randomId, readReplica, syncReplica } from './webdav.js';

function categoryKeys(categories) {
  const result = SYNC_CATEGORIES.filter((category) => categories.includes(category));
  if (!result.length) throw new SyncError('CHOOSE_CATEGORIES');
  return result;
}

function fingerprint(state, categories) {
  return JSON.stringify([...projectLibrary(state, categories)]);
}

function requiresManualRetry(code) {
  return ['AUTH', 'REMOTE_MISSING', 'REMOTE_CHANGED', 'UNKNOWN_SCHEMA', 'REMOTE_FULL'].includes(code) ||
    code?.startsWith('INVALID_');
}

export function createSyncController(store, transport, { wifi = () => false } = {}) {
  const request = transport.request.bind(transport);
  let active = null;
  let pausing = null;
  let timer;
  let restoring = false;
  let attempts = 0;
  let lastRunSeq = -1;
  const cancel = () => {
    clearTimeout(timer);
    active?.abort();
  };
  const useTask = async (run) => {
    if (active || pausing) throw new SyncError('BUSY');
    const controller = new AbortController();
    const done = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw new SyncError('CANCELLED');
      return run(controller.signal);
    });
    active = { abort: () => controller.abort(), done };
    try { return await done; }
    finally { active = null; }
  };

  function journalFor(endpoint, categories) {
    const existing = store.state._sync;
    if (existing?.schema === 1 && existing.endpoint === endpoint) return { ...existing, categories };
    return { ...newJournal(randomId()), endpoint, categories, needsPreview: true };
  }

  async function save(state, journal) {
    if (!await store.commitSyncLibrary(state, journal)) throw new SyncError('LOCAL_WRITE');
  }

  async function configure(credentials) {
    if (active || pausing) throw new SyncError('BUSY');
    const journal = store.state._sync;
    if (journal?.enabled) await save(store.state, { ...journal, enabled: false, needsPreview: true });
    cancel();
    return transport.configure(credentials);
  }

  async function preview(selection, wifiOnly) {
    const categories = categoryKeys(selection);
    return useTask(async (signal) => {
      const connection = await transport.status();
      if (signal.aborted) throw new SyncError('CANCELLED');
      if (!connection.configured) throw new SyncError('NOT_CONFIGURED');
      const current = store.state._sync;
      if (current?.enabled) await save(store.state, { ...current, enabled: false, needsPreview: true });
      let writable = false;
      try { writable = await checkConditionalWrites(request, signal); }
      catch (error) {
        if (signal.aborted || !['AUTH', 'HTTP_405', 'HTTP_501', 'HTTP_403'].includes(error.code)) throw error;
      }
      const journal = journalFor(connection.endpoint, categories);
      const remote = await readReplica(request, journal.remote, signal);
      if (signal.aborted) throw new SyncError('CANCELLED');
      const state = store.state;
      const base = fingerprint(state, categories);
      const captured = captureLibrary(state, journal, categories);
      const merged = reconcileLibrary(state, captured, remote.ops, categories);
      const count = (ops) => {
        const summary = { liked: 0, playlists: 0, recent: 0, preferences: 0 };
        for (const id of ops) {
          const [category, , field] = JSON.parse(id);
          if (category !== 'playlists' || field === 'name') summary[category]++;
        }
        return summary;
      };
      const empty = { liked: [], playlists: [], recent: [], settings: {} };
      const remoteOnly = reconcileLibrary(empty, newJournal(captured.deviceId), remote.ops, categories);
      return {
        base, endpoint: connection.endpoint, categories, wifiOnly: !!wifiOnly, writable: writable && remote.writable,
        etag: remote.etag, libraryId: remote.manifest?.libraryId || null,
        counts: merged.counts, localCounts: count(projectLibrary(state, categories).keys()),
        remoteCounts: count(projectLibrary(remoteOnly.state, categories).keys()),
      };
    });
  }

  async function synchronize(initial) {
    return useTask(async (signal) => {
      const connection = await transport.status();
      if (signal.aborted) throw new SyncError('CANCELLED');
      if (!connection.configured) throw new SyncError('NOT_CONFIGURED');
      let journal = store.state._sync;
      if (initial) {
        if (connection.endpoint !== initial.endpoint ||
          fingerprint(store.state, initial.categories) !== initial.base) throw new SyncError('PREVIEW_CHANGED');
        if (initial.wifiOnly && !wifi()) throw new SyncError('WIFI_REQUIRED');
        journal = captureLibrary(store.state, journalFor(connection.endpoint, initial.categories), initial.categories);
        await save(store.state, { ...journal, enabled: false, needsPreview: true });
        restoring = false;
      } else if (!journal?.enabled || journal.needsPreview || restoring || journal.endpoint !== connection.endpoint) {
        throw new SyncError('PREVIEW_REQUIRED');
      }
      if ((initial?.wifiOnly ?? journal.wifiOnly) && !wifi()) throw new SyncError('WIFI_REQUIRED');
      if (signal.aborted) throw new SyncError('CANCELLED');

      try {
        const result = await syncReplica(request, {
          signal,
          categories: journal.categories,
          expected: initial && { etag: initial.etag, libraryId: initial.libraryId },
          canWrite: initial ? initial.writable : !journal.readOnly,
          async readLocal() {
            if ((await store.flush()).status !== 'saved') throw new SyncError('LOCAL_WRITE');
            if (signal.aborted) throw new SyncError('CANCELLED');
            return store.state._sync;
          },
          async acceptRemote(ops, manifest, readOnly) {
            if (signal.aborted) throw new SyncError('CANCELLED');
            const latest = store.state._sync;
            if (latest.endpoint !== connection.endpoint) throw new SyncError('PREVIEW_CHANGED');
            const state = store.state;
            const categories = latest.categories;
            const captured = captureLibrary(state, latest, categories);
            const merged = reconcileLibrary(state, captured, ops, categories);
            await save(merged.state, {
              ...merged.journal, remote: manifest, enabled: true, needsPreview: false,
              wifiOnly: initial?.wifiOnly ?? latest.wifiOnly,
              readOnly,
              lastError: null,
              last: { at: Date.now(), ...merged.counts, failed: 0 },
            });
            return { counts: merged.counts, conflicts: merged.conflicts };
          },
        });
        attempts = 0;
        return result;
      } catch (error) {
        const latest = store.state._sync;
        if (!signal.aborted && latest?.enabled && requiresManualRetry(error.code)) {
          await save(store.state, { ...latest, lastError: { code: error.code, at: Date.now() } }).catch(() => {});
        }
        throw error;
      }
    });
  }

  async function disconnect() {
    await pause();
    return transport.disconnect();
  }

  function pause() {
    if (pausing) return pausing;
    cancel();
    const inFlight = active?.done;
    pausing = (async () => {
      await inFlight?.catch(() => {});
      const journal = store.state._sync;
      if (journal) await save(store.state, { ...journal, enabled: false, needsPreview: true });
    })().finally(() => { pausing = null; });
    return pausing;
  }

  async function applyConflict(entity, selected) {
    return useTask(async () => {
      const state = store.state;
      const journal = state._sync;
      if (!journal?.enabled || restoring) throw new SyncError('PREVIEW_REQUIRED');
      const captured = captureLibrary(state, journal, journal.categories);
      const resolved = resolveConflict(captured, entity, selected);
      const merged = reconcileLibrary(state, resolved, [], journal.categories);
      await save(merged.state, merged.journal);
      schedule();
      return merged.conflicts;
    });
  }

  function schedule(delay = 20000) {
    clearTimeout(timer);
    const journal = store.state._sync;
    if (pausing || !journal?.enabled || journal.needsPreview || restoring ||
        requiresManualRetry(journal.lastError?.code) || globalThis.navigator?.onLine === false ||
        globalThis.document?.hidden || (journal.wifiOnly && !wifi())) return;
    timer = setTimeout(async () => {
      if (active) { schedule(); return; }
      const before = store.state._sync.seq;
      try {
        await synchronize();
        lastRunSeq = before;
        if (store.state._sync.seq !== before) schedule();
        else schedule(600000);
      } catch (error) {
        const latest = store.state._sync;
        if (!latest?.enabled || restoring || error.code === 'CANCELLED') return;
        lastRunSeq = latest.seq;
        if (requiresManualRetry(error.code)) return;
        await save(store.state, { ...latest, lastError: { code: error.code || 'NETWORK', at: Date.now() } })
          .catch(() => {});
        schedule(Math.min(600000, 30000 * 2 ** Math.min(++attempts, 5)));
      }
    }, delay);
  }

  store.on('sync-restore', () => { restoring = true; cancel(); });
  store.on('save-status', ({ status }) => {
    const journal = store.state._sync;
    if (!active && status === 'saved' && journal && lastRunSeq !== journal.seq) schedule();
  });

  return {
    status: () => transport.status(),
    configure, preview, synchronize, pause, disconnect, applyConflict, cancel, schedule,
    conflicts() {
      const journal = store.state._sync;
      return journal?.enabled ? reconcileLibrary(store.state, journal, [], journal.categories).conflicts : [];
    },
  };
}
