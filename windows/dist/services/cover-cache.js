"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CoverCache = void 0;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const node_crypto_1 = require("node:crypto");
const atomic_file_1 = require("./atomic-file");
const diskLimit = 64 * 1024 * 1024;
const ramLimit = 4 * 1024 * 1024;
const ttl = 24 * 3600 * 1000;
const keyPattern = /^[0-9a-f]{64}\.png$/;
class CoverCache {
    directory;
    memory = new Map();
    memoryBytes = 0;
    generation = 0;
    constructor(dataDir) {
        this.directory = node_path_1.default.join(dataDir, 'cover-cache-v1');
    }
    key(url, referer, size) {
        return (0, node_crypto_1.createHash)('sha256').update(JSON.stringify([url, referer, size])).digest('hex') + '.png';
    }
    remember(key, bytes, expires) {
        this.forget(key);
        this.memory.set(key, { bytes, expires });
        this.memoryBytes += bytes.length;
        while (this.memoryBytes > ramLimit)
            this.forget(this.memory.keys().next().value);
    }
    forget(key) {
        const old = this.memory.get(key);
        if (old)
            this.memoryBytes -= old.bytes.length;
        this.memory.delete(key);
    }
    get(key) {
        if (!keyPattern.test(key))
            return null;
        const hit = this.memory.get(key);
        if (hit && hit.expires > Date.now()) {
            this.remember(key, hit.bytes, hit.expires);
            return hit.bytes;
        }
        this.forget(key);
        const file = node_path_1.default.join(this.directory, key);
        try {
            const stat = node_fs_1.default.lstatSync(file);
            const expires = stat.mtimeMs + ttl;
            if (!stat.isFile() || stat.size > ramLimit || expires <= Date.now())
                return null;
            const bytes = node_fs_1.default.readFileSync(file);
            try {
                node_fs_1.default.utimesSync(file, new Date(), stat.mtime);
            }
            catch { /* Access tracking is optional. */ }
            this.remember(key, bytes, expires);
            return bytes;
        }
        catch {
            return null;
        }
    }
    put(key, bytes, generation) {
        if (!keyPattern.test(key) || generation !== this.generation || bytes.length > ramLimit)
            return;
        this.remember(key, bytes, Date.now() + ttl);
        try {
            (0, atomic_file_1.atomicWriteVerified)(node_path_1.default.join(this.directory, key), bytes, (read) => {
                if (!read.equals(bytes))
                    throw new Error('CACHE_WRITE');
            });
            let remaining = diskLimit;
            for (const entry of this.entries().sort((a, b) => b.stat.atimeMs - a.stat.atimeMs)) {
                if (entry.stat.mtimeMs + ttl <= Date.now() || entry.stat.size > remaining)
                    node_fs_1.default.unlinkSync(entry.file);
                else
                    remaining -= entry.stat.size;
            }
        }
        catch { /* The memory copy remains available when disk caching fails. */ }
    }
    entries() {
        if (!node_fs_1.default.existsSync(this.directory))
            return [];
        return node_fs_1.default.readdirSync(this.directory, { withFileTypes: true })
            .filter((entry) => entry.isFile() && keyPattern.test(entry.name))
            .map(({ name }) => {
            const file = node_path_1.default.join(this.directory, name);
            return { file, stat: node_fs_1.default.lstatSync(file) };
        });
    }
    usage() {
        return { bytes: this.entries().reduce((sum, entry) => sum + entry.stat.size, 0), limit: diskLimit };
    }
    clear() {
        this.generation++;
        this.memory.clear();
        this.memoryBytes = 0;
        for (const entry of this.entries())
            node_fs_1.default.unlinkSync(entry.file);
    }
}
exports.CoverCache = CoverCache;
