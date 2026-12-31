"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PrivateLibraryService = void 0;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const node_crypto_1 = require("node:crypto");
const electron_1 = require("electron");
const atomic_file_1 = require("./atomic-file");
const private_library_http_1 = require("./private-library-http");
const maxServers = 24;
const maxConfigBytes = 512 * 1024;
class PrivateLibraryService {
    file;
    requests = new Map();
    grants = new Map();
    constructor(dataDir) {
        this.file = node_path_1.default.join(dataDir, 'private-libraries.bin');
    }
    read() {
        if (!node_fs_1.default.existsSync(this.file))
            return [];
        if (!electron_1.safeStorage.isEncryptionAvailable() || node_fs_1.default.statSync(this.file).size > maxConfigBytes) {
            throw new Error('SECURE_STORAGE');
        }
        let value;
        try {
            value = JSON.parse(electron_1.safeStorage.decryptString(node_fs_1.default.readFileSync(this.file)));
        }
        catch {
            throw new Error('SECURE_STORAGE');
        }
        if (value?.schema !== 1 || !Array.isArray(value.servers) || value.servers.length > maxServers) {
            throw new Error('SECURE_STORAGE');
        }
        return value.servers;
    }
    write(servers) {
        if (!electron_1.safeStorage.isEncryptionAvailable())
            throw new Error('SECURE_STORAGE');
        const encrypted = electron_1.safeStorage.encryptString(JSON.stringify({ schema: 1, servers }));
        (0, atomic_file_1.atomicWriteVerified)(this.file, encrypted, (bytes) => {
            if (!bytes.equals(encrypted))
                throw new Error('SECURE_STORAGE');
        });
    }
    list() {
        return this.read().map(({ id, name, type, endpoint, account }) => ({ id, name, type, endpoint, account }));
    }
    async connect(value) {
        if (!value || typeof value !== 'object')
            throw new Error('INVALID_REQUEST');
        const form = value;
        const endpoint = (0, private_library_http_1.libraryEndpoint)(form.endpoint);
        const { type, secret } = form;
        if (type !== 'subsonic' && type !== 'jellyfin')
            throw new Error('INVALID_SERVER');
        if (typeof secret !== 'string' || !secret.length || secret.length > 4096)
            throw new Error('AUTH');
        const name = typeof form.name === 'string' && form.name.trim() ? form.name.trim().slice(0, 100) : new URL(endpoint).hostname;
        const account = type === 'subsonic' && typeof form.account === 'string' ? form.account.trim().slice(0, 256) : undefined;
        const old = typeof form.id === 'string' ? this.read().find((entry) => entry.id === form.id) : undefined;
        if (form.id && (!old || old.type !== type || old.endpoint !== endpoint))
            throw new Error('WRONG_SERVER');
        const id = old?.id || (0, node_crypto_1.randomBytes)(16).toString('hex');
        const profile = { id, type, endpoint, secret, account, name };
        if (type === 'jellyfin') {
            const user = await (0, private_library_http_1.libraryMetadata)(profile, 'currentUser', {});
            if (typeof user?.Id !== 'string' || !user.Id)
                throw new Error('INVALID_RESPONSE');
            if (old?.userId && old.userId !== user.Id)
                throw new Error('WRONG_SERVER');
            profile.userId = user.Id;
        }
        else {
            const response = (await (0, private_library_http_1.libraryMetadata)(profile, 'ping', {}))?.['subsonic-response'];
            if (response?.status !== 'ok')
                throw new Error(response ? 'AUTH' : 'INVALID_RESPONSE');
            if (old && old.account !== account)
                throw new Error('WRONG_SERVER');
        }
        const servers = this.read();
        if (old && !servers.some((record) => record.id === old.id))
            throw new Error('MISSING');
        if (!old && servers.length >= maxServers)
            throw new Error('TOO_MANY_SERVERS');
        this.write([...servers.filter((record) => record.id !== id), profile]);
        this.cancelServer(id);
        return { id, name, type, endpoint };
    }
    remove(serverId) {
        const servers = this.read();
        const remaining = servers.filter((record) => record.id !== serverId);
        if (remaining.length === servers.length)
            return;
        this.write(remaining);
        if (typeof serverId === 'string')
            this.cancelServer(serverId);
    }
    cancelServer(serverId) {
        for (const request of this.requests.values())
            if (request.serverId === serverId)
                request.abort.abort();
        for (const [key, grant] of this.grants)
            if (grant.serverId === serverId)
                this.grants.delete(key);
    }
    cancel(requestId) {
        if (typeof requestId === 'string')
            this.requests.get(requestId)?.abort.abort();
    }
    async metadata(requestId, serverId, operation, params) {
        if (typeof requestId !== 'string' || !/^[a-f0-9]{32}$/.test(requestId) || this.requests.has(requestId) ||
            this.requests.size >= 12 || typeof operation !== 'string' || !params || typeof params !== 'object') {
            throw new Error('INVALID_REQUEST');
        }
        const profile = this.read().find((entry) => entry.id === serverId);
        if (!profile)
            throw new Error('MISSING');
        const abort = new AbortController();
        this.requests.set(requestId, { serverId: profile.id, abort });
        try {
            return await (0, private_library_http_1.libraryMetadata)(profile, operation, params, abort.signal);
        }
        finally {
            this.requests.delete(requestId);
        }
    }
    resource(serverId, kind, id) {
        const profile = this.read().find((entry) => entry.id === serverId);
        if (!profile)
            throw new Error('MISSING');
        if ((kind !== 'audio' && kind !== 'artwork') || typeof id !== 'string')
            throw new Error('INVALID_REQUEST');
        (0, private_library_http_1.libraryRequest)(profile, '', { id }, kind);
        const token = (0, node_crypto_1.randomBytes)(24).toString('hex');
        this.grants.set(token, { serverId: profile.id, kind, id, expiresAt: Date.now() + 3600000 });
        if (this.grants.size > 512) {
            const first = this.grants.keys().next().value;
            if (first)
                this.grants.delete(first);
        }
        return { url: '/api/private-media/' + token };
    }
    async serve(request) {
        if (request.method !== 'GET' && request.method !== 'HEAD')
            return new Response(null, { status: 405 });
        const token = new URL(request.url).pathname.slice('/api/private-media/'.length);
        const grant = this.grants.get(token);
        if (!grant || grant.expiresAt <= Date.now()) {
            if (grant)
                this.grants.delete(token);
            return new Response(null, { status: 404 });
        }
        const profile = this.read().find((entry) => entry.id === grant.serverId);
        if (!profile)
            return new Response(null, { status: 404 });
        const range = request.headers.get('range');
        if (range && (range.length > 80 || !/^bytes=(?:\d+-\d*|-\d+)$/.test(range))) {
            return new Response(null, { status: 416 });
        }
        const { url, headers } = (0, private_library_http_1.libraryRequest)(profile, '', { id: grant.id }, grant.kind);
        if (range && grant.kind === 'audio')
            headers.set('Range', range);
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), 15000);
        const signal = AbortSignal.any([request.signal, abort.signal]);
        const id = (0, node_crypto_1.randomBytes)(16).toString('hex');
        this.requests.set(id, { serverId: profile.id, abort });
        const cleanup = () => {
            this.requests.delete(id);
            clearTimeout(timer);
        };
        try {
            const upstream = await fetch(url, { method: request.method, headers, signal, redirect: 'manual' });
            clearTimeout(timer);
            if (upstream.status !== 200 && upstream.status !== 206) {
                await upstream.body?.cancel();
                cleanup();
                const status = [401, 403, 404, 416].includes(upstream.status) ? upstream.status : 502;
                return new Response(null, { status });
            }
            const mime = upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
            const allowed = grant.kind === 'audio' ? /^(audio\/[a-z0-9.+-]+|application\/octet-stream|video\/mp4)$/.test(mime)
                : /^image\/(jpeg|png|webp|gif|avif)$/.test(mime);
            if (!allowed) {
                await upstream.body?.cancel();
                cleanup();
                return new Response(null, { status: 415 });
            }
            grant.expiresAt = Date.now() + 3600000;
            const outgoing = new Headers({ 'Content-Type': mime, 'Cache-Control': 'no-store' });
            for (const key of ['content-range', 'accept-ranges']) {
                const value = upstream.headers.get(key);
                if (value)
                    outgoing.set(key, value);
            }
            if (!upstream.body || request.method === 'HEAD') {
                const size = upstream.headers.get('content-length');
                if (size)
                    outgoing.set('Content-Length', size);
                cleanup();
                return new Response(null, { status: upstream.status, headers: outgoing });
            }
            const reader = upstream.body.getReader();
            let bytes = 0;
            const body = new ReadableStream({
                async pull(controller) {
                    try {
                        const { value, done } = await reader.read();
                        if (done) {
                            cleanup();
                            controller.close();
                            return;
                        }
                        bytes += value.byteLength;
                        if (grant.kind === 'artwork' && bytes > 8 * 1024 * 1024)
                            throw new Error('ARTWORK_TOO_LARGE');
                        controller.enqueue(value);
                    }
                    catch {
                        abort.abort();
                        cleanup();
                        controller.error(new Error('MEDIA_UNAVAILABLE'));
                    }
                },
                cancel() {
                    abort.abort();
                    cleanup();
                    return reader.cancel().catch(() => { });
                },
            });
            return new Response(body, { status: upstream.status, headers: outgoing });
        }
        catch {
            cleanup();
            return new Response(null, { status: 502 });
        }
    }
}
exports.PrivateLibraryService = PrivateLibraryService;
