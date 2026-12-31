"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.RemoteFileInbox = exports.REMOTE_FILE_LIMIT = void 0;
exports.receiveRemoteFile = receiveRemoteFile;
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const promises_1 = require("node:fs/promises");
const node_path_1 = __importDefault(require("node:path"));
const node_stream_1 = require("node:stream");
const promises_2 = require("node:stream/promises");
exports.REMOTE_FILE_LIMIT = 1024 * 1024 * 1024;
/** Destination must have been explicitly selected by the receiver. */
async function receiveRemoteFile(source, destination, expected, signal, progress) {
    if (!Number.isSafeInteger(expected.bytes) || expected.bytes < 1 || expected.bytes > exports.REMOTE_FILE_LIMIT
        || !/^[a-f0-9]{64}$/.test(expected.sha256)) {
        throw new Error('INVALID_FILE_RECEIPT');
    }
    const parent = node_path_1.default.dirname(destination);
    signal.throwIfAborted();
    const directory = await (0, promises_1.mkdtemp)(node_path_1.default.join(parent, '.bmfm-receive-'));
    const staged = node_path_1.default.join(directory, 'incoming');
    try {
        let bytes = 0;
        const hash = (0, node_crypto_1.createHash)('sha256');
        const verify = new node_stream_1.Transform({
            transform(chunk, _encoding, done) {
                bytes += chunk.length;
                if (bytes > expected.bytes)
                    return done(new Error('FILE_SIZE_MISMATCH'));
                hash.update(chunk);
                done(null, chunk);
            },
        });
        const writer = (0, node_fs_1.createWriteStream)(staged, { flags: 'wx', mode: 0o600 });
        writer.on('drain', () => progress(writer.bytesWritten));
        await (0, promises_2.pipeline)(source, verify, writer, { signal });
        if (bytes !== expected.bytes)
            throw new Error('FILE_SIZE_MISMATCH');
        const sha256 = hash.digest('hex');
        if (sha256 !== expected.sha256)
            throw new Error('FILE_CHECKSUM_MISMATCH');
        signal.throwIfAborted();
        // An atomic link publishes the verified file and fails if the destination exists.
        await (0, promises_1.link)(staged, destination);
        progress(bytes);
        return { bytes, sha256 };
    }
    finally {
        await (0, promises_1.unlink)(staged).catch(() => { });
        await (0, promises_1.rmdir)(directory).catch(() => { });
    }
}
class RemoteFileInbox {
    file;
    offer(deviceId, deviceName, metadata) {
        const { id, name, bytes, sha256 } = metadata;
        if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)
            || typeof name !== 'string' || !name.trim() || name.length > 180
            || /[\\/:*?"<>|\x00-\x1f]/.test(name) || name === '.' || name === '..'
            || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > exports.REMOTE_FILE_LIMIT
            || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))
            return null;
        const existing = this.current();
        if (existing?.id === id && existing.deviceId === deviceId)
            return this.status(deviceId, id);
        if (existing && ['pending', 'ready', 'receiving'].includes(existing.phase))
            return null;
        this.file = { id, name, deviceId, deviceName, bytes, sha256, received: 0,
            phase: 'pending', expiresAt: Date.now() + 120000, controller: new AbortController() };
        return this.status(deviceId, id);
    }
    summary() {
        const file = this.current();
        return file ? { ...this.status(file.deviceId, file.id), name: file.name, deviceName: file.deviceName } : null;
    }
    status(deviceId, id) {
        const file = this.current();
        if (!file || file.id !== id || file.deviceId !== deviceId)
            return null;
        const { phase, received, bytes } = file;
        return { id: file.id, phase, received, bytes };
    }
    accept(id, destination) {
        const file = this.current();
        if (file?.id !== id || file.phase !== 'pending' || !node_path_1.default.isAbsolute(destination))
            return false;
        file.destination = destination;
        file.phase = 'ready';
        return true;
    }
    cancel(id, deviceId) {
        const file = this.file;
        if (!file || (id !== undefined && file.id !== id) || (deviceId !== undefined && file.deviceId !== deviceId)
            || !['pending', 'ready', 'receiving'].includes(file.phase))
            return false;
        file.phase = 'cancelled';
        file.controller.abort();
        return true;
    }
    async upload(deviceId, id, stream, length) {
        const file = this.current();
        if (!file || file.id !== id || file.deviceId !== deviceId || file.phase !== 'ready'
            || !file.destination || length !== file.bytes)
            return null;
        file.phase = 'receiving';
        try {
            await receiveRemoteFile(stream, file.destination, file, file.controller.signal, bytes => { file.received = bytes; });
            file.phase = 'saved';
        }
        catch {
            file.phase = file.controller.signal.aborted ? 'cancelled' : 'failed';
        }
        return this.status(deviceId, id);
    }
    current() {
        const file = this.file;
        if (file && file.expiresAt <= Date.now() && (file.phase === 'pending' || file.phase === 'ready')) {
            this.cancel(file.id);
        }
        return file;
    }
}
exports.RemoteFileInbox = RemoteFileInbox;
