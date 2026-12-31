import { mergeOperations } from './journal.js';

const SCHEMA = 1;
const MANIFEST = 'manifest.json';
const MAX_BLOCKS = 4096;
const OPS_PER_BLOCK = 64;
const BLOCK = /^b-[a-f0-9]{32}.json$/;
const LIBRARY = /^[a-f0-9]{32}$/;
const STRONG_ETAG = /^"[!#-~-ÿ]*"$/;

export class SyncError extends Error {
  constructor(code) {
    super(code);
    this.name = 'SyncError';
    this.code = code;
  }
}

export function randomId() {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0')).join('');
}

function ensure(status, ...accepted) {
  if (accepted.includes(status)) return;
  if (status === 401 || status === 403) throw new SyncError('AUTH');
  if (status === 507) throw new SyncError('REMOTE_FULL');
  throw new SyncError('HTTP_' + status);
}

function active(signal) {
  if (signal?.aborted) throw new SyncError('CANCELLED');
}

function json(response, type) {
  try {
    const value = JSON.parse(response.body);
    if (value?.schema !== SCHEMA) throw new SyncError('UNKNOWN_SCHEMA');
    return value;
  } catch (error) {
    if (error instanceof SyncError) throw error;
    throw new SyncError('INVALID_' + type);
  }
}

/** A conditionally created probe is deleted even if the server cannot safely host this protocol. */
export async function checkConditionalWrites(request, signal) {
  active(signal);
  const collection = await request('MKCOL', '', {}, signal);
  ensure(collection.status, 201, 405);
  const name = `probe-${randomId()}.json`;
  const body = JSON.stringify({ nonce: randomId() });
  const probe = { body, ifNoneMatch: '*' };
  let mayExist = false;
  try {
    active(signal);
    mayExist = true;
    ensure((await request('PUT', name, probe, signal)).status, 200, 201, 204);
    const read = await request('GET', name, {}, signal);
    ensure(read.status, 200);
    if (read.body !== body || !STRONG_ETAG.test(read.etag || '')) return false;
    const badBody = JSON.stringify({ nonce: randomId() });
    const refusedCreate = await request('PUT', name, { body: badBody, ifNoneMatch: '*' }, signal);
    if (refusedCreate.status !== 412) return false;
    const refusedReplace = await request('PUT', name, { body: badBody, ifMatch: `"${randomId()}"` }, signal);
    if (refusedReplace.status !== 412) return false;
    const acceptedReplace = await request('PUT', name, { body: badBody, ifMatch: read.etag }, signal);
    if (![200, 201, 204].includes(acceptedReplace.status)) return false;
    const after = await request('GET', name, {}, signal);
    return after.status === 200 && STRONG_ETAG.test(after.etag || '') && read.etag !== after.etag && after.body === badBody;
  } finally {
    if (mayExist) {
      await request('DELETE', name, {}).catch(() => {});
    }
  }
}

export async function readReplica(request, known, signal) {
  active(signal);
  const response = await request('GET', MANIFEST, {}, signal);
  if (response.status === 404) {
    if (known) throw new SyncError('REMOTE_MISSING');
    return { manifest: null, etag: null, ops: [], writable: true };
  }
  ensure(response.status, 200);
  const manifest = json(response, 'MANIFEST');
  if (!LIBRARY.test(manifest.libraryId) || !Array.isArray(manifest.blocks) ||
      manifest.blocks.length > MAX_BLOCKS || manifest.blocks.length !== new Set(manifest.blocks).size ||
      !manifest.blocks.every((name) => typeof name === 'string' && BLOCK.test(name))) {
    throw new SyncError('INVALID_MANIFEST');
  }
  if (known && (known.libraryId !== manifest.libraryId || known.blocks.some((name, i) => manifest.blocks[i] !== name))) {
    throw new SyncError('REMOTE_CHANGED');
  }
  const logs = [];
  const identifiers = new Set();
  for (const name of manifest.blocks) {
    active(signal);
    const blockResponse = await request('GET', name, {}, signal);
    ensure(blockResponse.status, 200);
    const block = json(blockResponse, 'BLOCK');
    if (!Array.isArray(block.ops) || !block.ops.length || block.ops.length > OPS_PER_BLOCK) throw new SyncError('INVALID_BLOCK');
    for (const op of block.ops) {
      identifiers.add(op?.opId);
      if (identifiers.size > 100000) throw new SyncError('JOURNAL_TOO_LARGE');
    }
    logs.push(block.ops);
  }
  return { manifest, etag: response.etag, ops: mergeOperations(...logs).ops, writable: STRONG_ETAG.test(response.etag || '') };
}

/**
 * Push only durable operations. A losing writer reloads the manifest instead of replacing it.
 * The caller controls the local commit and may cancel before reaching it.
 */
export async function syncReplica(request, { readLocal, acceptRemote, canWrite, expected, signal, categories }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    active(signal);
    const local = await readLocal();
    const remote = await readReplica(request, local.remote, signal);
    if (attempt === 0 && expected && (remote.etag !== expected.etag ||
      (remote.manifest?.libraryId ?? null) !== expected.libraryId)) throw new SyncError('PREVIEW_CHANGED');
    const merged = mergeOperations(local.ops, remote.ops).ops;
    const seen = new Set(remote.ops.map((op) => op.opId));
    const outgoing = merged.filter((op) => !seen.has(op.opId) &&
      (!categories || categories.includes(JSON.parse(op.entityId)[0])));
    if (!canWrite || !remote.writable || !outgoing.length) {
      active(signal);
      const readOnly = !canWrite || !remote.writable;
      const result = await acceptRemote(remote.ops, remote.manifest, readOnly);
      return { ...result, readOnly, uploaded: 0 };
    }
    const oldBlocks = remote.manifest?.blocks || [];
    if (oldBlocks.length + Math.ceil(outgoing.length / OPS_PER_BLOCK) > MAX_BLOCKS) throw new SyncError('JOURNAL_TOO_LARGE');
    const blocks = oldBlocks.slice();
    for (let i = 0; i < outgoing.length; i += OPS_PER_BLOCK) {
      active(signal);
      const name = `b-${randomId()}.json`;
      const body = JSON.stringify({ schema: SCHEMA, ops: outgoing.slice(i, i + OPS_PER_BLOCK) });
      ensure((await request('PUT', name, { body, ifNoneMatch: '*' }, signal)).status, 200, 201, 204);
      blocks.push(name);
    }
    const manifest = { schema: SCHEMA, libraryId: remote.manifest?.libraryId || randomId(), blocks };
    const condition = remote.manifest ? { ifMatch: remote.etag } : { ifNoneMatch: '*' };
    active(signal);
    const response = await request('PUT', MANIFEST, { ...condition, body: JSON.stringify(manifest) }, signal);
    if (response.status === 412) {
      if (expected) throw new SyncError('PREVIEW_CHANGED');
      continue;
    }
    ensure(response.status, 200, 201, 204);
    // A successful remote commit may be discovered again after cancellation or process exit.
    active(signal);
    const result = await acceptRemote(merged, manifest, false);
    return { ...result, readOnly: false, uploaded: outgoing.length };
  }
  throw new SyncError('RETRY_CONFLICT');
}
