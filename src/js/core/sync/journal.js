import { projectLibrary, materializeLibrary, readEntity, SYNC_CATEGORIES } from './catalog.js';

const DEVICE = /^[a-zA-Z0-9_-]{8,96}$/;
const OP = /^[a-zA-Z0-9_-]{8,96}:[1-9][0-9]{0,15}$/;
const MAX_OPS = 100000;

export function newJournal(deviceId) {
  if (!DEVICE.test(deviceId)) throw new Error('INVALID_DEVICE');
  return { schema: 1, deviceId, seq: 0, ops: [], baseline: [], remote: null, enabled: false };
}

export function readOperation(input) {
  if (!input || !DEVICE.test(input.deviceId) || !Number.isSafeInteger(input.seq) || input.seq < 1 ||
      input.opId !== `${input.deviceId}:${input.seq}` || typeof input.entityId !== 'string' ||
      input.entityId.length > 2048 || !Array.isArray(input.baseRevision) || input.baseRevision.length > 100 ||
      new Set(input.baseRevision).size !== input.baseRevision.length ||
      input.baseRevision.some((id) => typeof id !== 'string' || id === input.opId || !OP.test(id)) ||
      typeof input.deleted !== 'boolean') throw new Error('INVALID_OPERATION');
  const entity = JSON.parse(input.entityId);
  if (!SYNC_CATEGORIES.includes(entity[0]) || JSON.stringify(entity) !== input.entityId) throw new Error('INVALID_ENTITY');
  return {
    opId: input.opId,
    deviceId: input.deviceId,
    seq: input.seq,
    entityId: input.entityId,
    baseRevision: input.baseRevision.slice().sort(),
    deleted: input.deleted,
    value: readEntity(input.entityId, input.value, input.deleted),
  };
}

export function mergeOperations(...logs) {
  const known = new Map();
  for (const log of logs) {
    if (!Array.isArray(log) || log.length > MAX_OPS) throw new Error('JOURNAL_TOO_LARGE');
    for (const entry of log) {
      const op = readOperation(entry);
      const duplicate = known.get(op.opId);
      if (duplicate && JSON.stringify(duplicate) !== JSON.stringify(op)) throw new Error('OPERATION_COLLISION');
      known.set(op.opId, op);
      if (known.size > MAX_OPS) throw new Error('JOURNAL_TOO_LARGE');
    }
  }
  const dependent = new Map();
  const needs = new Map();
  const ready = [];
  const superseded = new Set();
  for (const op of known.values()) {
    needs.set(op.opId, op.baseRevision.length);
    if (!op.baseRevision.length) ready.push(op.opId);
    for (const id of op.baseRevision) {
      if (known.get(id)?.entityId !== op.entityId) throw new Error('MISSING_PARENT');
      if (!dependent.has(id)) dependent.set(id, []);
      dependent.get(id).push(op.opId);
      superseded.add(id);
    }
  }
  // Every operation must be reachable from a root. The manifest can reference blocks in any order.
  for (let i = 0; i < ready.length; i++) {
    for (const id of dependent.get(ready[i]) || []) {
      const remaining = needs.get(id) - 1;
      needs.set(id, remaining);
      if (!remaining) ready.push(id);
    }
  }
  if (ready.length !== known.size) throw new Error('OPERATION_CYCLE');

  const heads = new Map();
  const ops = [...known.values()].sort((a, b) => a.opId < b.opId ? -1 : a.opId === b.opId ? 0 : 1);
  for (const op of ops) {
    if (superseded.has(op.opId)) continue;
    if (!heads.has(op.entityId)) heads.set(op.entityId, []);
    heads.get(op.entityId).push(op);
  }
  return { ops, heads };
}

function addOperation(journal, id, value, parents) {
  const seq = ++journal.seq;
  journal.ops.push(readOperation({
    opId: `${journal.deviceId}:${seq}`, deviceId: journal.deviceId, seq,
    entityId: id, baseRevision: parents.map(({ opId }) => opId), value, deleted: value === null,
  }));
}

/** Capture local mutations before persistence; this snapshot is the only source of outgoing operations. */
export function captureLibrary(state, journal, categories) {
  const before = new Map(journal.baseline);
  const after = projectLibrary(state, categories);
  const managed = new Set(categories);
  const changes = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (!managed.has(JSON.parse(id)[0])) continue;
    const previous = before.get(id) ?? null;
    const current = after.get(id) ?? null;
    if (JSON.stringify(previous) !== JSON.stringify(current)) changes.push([id, current]);
  }
  if (!changes.length) return journal;
  const { ops, heads } = mergeOperations(journal.ops);
  const next = { ...journal, ops };
  for (const [id, value] of changes) addOperation(next, id, value, heads.get(id) || []);
  next.baseline = [...before].filter(([id]) => !managed.has(JSON.parse(id)[0])).concat([...after]);
  return next;
}

export function reconcileLibrary(state, journal, remoteOps, categories) {
  const { ops, heads } = mergeOperations(journal.ops, remoteOps);
  const entities = new Map();
  const conflicts = [];
  const managed = new Set(categories);
  for (const [id, options] of heads) {
    if (!managed.has(JSON.parse(id)[0])) continue;
    const chosen = options.find((op) => !op.deleted);
    if (chosen) entities.set(id, chosen.value);
    const versions = new Set(options.map((op) => JSON.stringify(op.value)));
    if (versions.size > 1) conflicts.push({ entityId: id, options });
  }
  const next = materializeLibrary(state, entities, categories);
  const baseline = journal.baseline.filter(([id]) => !managed.has(JSON.parse(id)[0]));
  const projection = projectLibrary(next, categories);
  const previous = new Map(journal.baseline);
  const added = [...projection.keys()].filter((id) => !previous.has(id)).length;
  const modified = [...projection.entries()].filter(([id, value]) =>
    previous.has(id) && JSON.stringify(previous.get(id)) !== JSON.stringify(value)).length;
  const removed = [...previous.keys()].filter((id) => managed.has(JSON.parse(id)[0]) && !projection.has(id)).length;
  return { state: next, journal: { ...journal, ops, baseline: baseline.concat([...projection]) },
    conflicts, counts: { added, modified, removed, conflicts: conflicts.length } };
}

export function resolveConflict(journal, entityId, selectedId) {
  const { ops, heads } = mergeOperations(journal.ops);
  const options = heads.get(entityId) || [];
  const selected = options.find((op) => op.opId === selectedId);
  if (options.length < 2 || !selected) throw new Error('STALE_CONFLICT');
  const next = { ...journal, ops };
  addOperation(next, entityId, selected.value, options);
  return next;
}
