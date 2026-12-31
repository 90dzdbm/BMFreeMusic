import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { link, mkdtemp, unlink, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const REMOTE_FILE_LIMIT = 1024 * 1024 * 1024;

interface FileReceipt {
  bytes: number;
  sha256: string;
}

/** Destination must have been explicitly selected by the receiver. */
export async function receiveRemoteFile(
  source: Readable,
  destination: string,
  expected: FileReceipt,
  signal: AbortSignal,
  progress: (bytes: number) => void,
): Promise<FileReceipt> {
  if (!Number.isSafeInteger(expected.bytes) || expected.bytes < 1 || expected.bytes > REMOTE_FILE_LIMIT
      || !/^[a-f0-9]{64}$/.test(expected.sha256)) {
    throw new Error('INVALID_FILE_RECEIPT');
  }
  const parent = path.dirname(destination);
  signal.throwIfAborted();
  const directory = await mkdtemp(path.join(parent, '.bmfm-receive-'));
  const staged = path.join(directory, 'incoming');
  try {
    let bytes = 0;
    const hash = createHash('sha256');
    const verify = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        if (bytes > expected.bytes) return done(new Error('FILE_SIZE_MISMATCH'));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    const writer = createWriteStream(staged, { flags: 'wx', mode: 0o600 });
    writer.on('drain', () => progress(writer.bytesWritten));
    await pipeline(source, verify, writer, { signal });
    if (bytes !== expected.bytes) throw new Error('FILE_SIZE_MISMATCH');
    const sha256 = hash.digest('hex');
    if (sha256 !== expected.sha256) throw new Error('FILE_CHECKSUM_MISMATCH');
    signal.throwIfAborted();
    // An atomic link publishes the verified file and fails if the destination exists.
    await link(staged, destination);
    progress(bytes);
    return { bytes, sha256 };
  } finally {
    await unlink(staged).catch(() => {});
    await rmdir(directory).catch(() => {});
  }
}

type IncomingFile = FileReceipt & {
  id: string;
  deviceId: string;
  deviceName: string;
  name: string;
  expiresAt: number;
  phase: 'pending' | 'ready' | 'receiving' | 'saved' | 'cancelled' | 'failed';
  destination?: string;
  controller: AbortController;
  received: number;
};

export class RemoteFileInbox {
  private file: IncomingFile | undefined;

  offer(deviceId: string, deviceName: string, metadata: Record<string, unknown>) {
    const { id, name, bytes, sha256 } = metadata;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)
        || typeof name !== 'string' || !name.trim() || name.length > 180
        || /[\\/:*?"<>|\x00-\x1f]/.test(name) || name === '.' || name === '..'
        || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > REMOTE_FILE_LIMIT
        || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) return null;
    const existing = this.current();
    if (existing?.id === id && existing.deviceId === deviceId) return this.status(deviceId, id);
    if (existing && ['pending', 'ready', 'receiving'].includes(existing.phase)) return null;
    this.file = { id, name, deviceId, deviceName, bytes, sha256, received: 0,
      phase: 'pending', expiresAt: Date.now() + 120000, controller: new AbortController() };
    return this.status(deviceId, id);
  }

  summary() {
    const file = this.current();
    return file ? { ...this.status(file.deviceId, file.id), name: file.name, deviceName: file.deviceName } : null;
  }

  status(deviceId: string, id: unknown) {
    const file = this.current();
    if (!file || file.id !== id || file.deviceId !== deviceId) return null;
    const { phase, received, bytes } = file;
    return { id: file.id, phase, received, bytes };
  }

  accept(id: string, destination: string) {
    const file = this.current();
    if (file?.id !== id || file.phase !== 'pending' || !path.isAbsolute(destination)) return false;
    file.destination = destination;
    file.phase = 'ready';
    return true;
  }

  cancel(id?: string, deviceId?: string) {
    const file = this.file;
    if (!file || (id !== undefined && file.id !== id) || (deviceId !== undefined && file.deviceId !== deviceId)
        || !['pending', 'ready', 'receiving'].includes(file.phase)) return false;
    file.phase = 'cancelled';
    file.controller.abort();
    return true;
  }

  async upload(deviceId: string, id: string, stream: Readable, length: number) {
    const file = this.current();
    if (!file || file.id !== id || file.deviceId !== deviceId || file.phase !== 'ready'
        || !file.destination || length !== file.bytes) return null;
    file.phase = 'receiving';
    try {
      await receiveRemoteFile(stream, file.destination, file, file.controller.signal,
        bytes => { file.received = bytes; });
      file.phase = 'saved';
    } catch {
      file.phase = file.controller.signal.aborted ? 'cancelled' : 'failed';
    }
    return this.status(deviceId, id);
  }

  private current() {
    const file = this.file;
    if (file && file.expiresAt <= Date.now() && (file.phase === 'pending' || file.phase === 'ready')) {
      this.cancel(file.id);
    }
    return file;
  }
}
