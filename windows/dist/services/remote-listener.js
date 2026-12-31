"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RemoteListener = void 0;
exports.remoteInterfaces = remoteInterfaces;
const node_https_1 = require("node:https");
const node_os_1 = require("node:os");
const remote_file_1 = require("./remote-file");
const remote_pairing_1 = require("./remote-pairing");
class RequestError extends Error {
    status;
    constructor(status) {
        super('Invalid remote request');
        this.status = status;
    }
}
function remoteInterfaces() {
    return [...new Set(Object.values((0, node_os_1.networkInterfaces)()).flatMap((addresses) => (addresses || []).filter(({ address, family, internal }) => family === 'IPv4' && !internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)).map(({ address }) => address)))];
}
async function readPayload(request) {
    if (request.headers['content-type'] !== 'application/json')
        throw new RequestError(415);
    const chunks = [];
    let length = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        length += chunk.length;
        if (length > 8192)
            throw new RequestError(413);
        chunks.push(chunk);
    }
    try {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!payload || typeof payload !== 'object' || Array.isArray(payload))
            throw new Error();
        return payload;
    }
    catch {
        throw new RequestError(400);
    }
}
class RemoteListener {
    playback;
    pairing = new remote_pairing_1.RemotePairing();
    files = new remote_file_1.RemoteFileInbox();
    server = null;
    lifetime = null;
    get listening() { return this.server?.listening === true; }
    sockets = new Set();
    constructor(playback) {
        this.playback = playback;
    }
    async start(host, tls, port = 0) {
        if (this.server)
            throw new Error('Remote listener already started');
        if (!remoteInterfaces().includes(host) && host !== '127.0.0.1') {
            throw new Error('Select an assigned private IPv4 address');
        }
        if (!tls.pfx && (!tls.key || !tls.cert))
            throw new Error('TLS identity required');
        const server = (0, node_https_1.createServer)({
            ...tls, minVersion: 'TLSv1.2', maxHeaderSize: 8192,
        }, (request, response) => void this.handle(request, response));
        this.server = server;
        const lifetime = new AbortController();
        this.lifetime = lifetime;
        server.maxConnections = 20;
        server.headersTimeout = 5000;
        server.requestTimeout = 10000;
        server.keepAliveTimeout = 1000;
        server.setTimeout(10000);
        server.on('connection', (socket) => {
            this.sockets.add(socket);
            socket.once('close', () => this.sockets.delete(socket));
        });
        try {
            await new Promise((resolve, reject) => {
                const cancelled = () => reject(new Error('Remote listener was closed'));
                lifetime.signal.addEventListener('abort', cancelled, { once: true });
                server.once('error', reject);
                server.listen({ host, port, signal: lifetime.signal }, () => {
                    lifetime.signal.removeEventListener('abort', cancelled);
                    server.removeListener('error', reject);
                    resolve();
                });
            });
        }
        catch (error) {
            if (this.server === server)
                this.close();
            throw error;
        }
        const address = server.address();
        if (!address || typeof address === 'string')
            throw new Error('Remote listener has no address');
        server.on('error', () => this.close());
        return { host, port: address.port };
    }
    close() {
        const server = this.server;
        this.server = null;
        this.pairing.close();
        this.files.cancel();
        this.lifetime?.abort();
        this.lifetime = null;
        if (server?.listening)
            server.close();
        for (const socket of this.sockets)
            socket.destroy();
        this.sockets.clear();
    }
    async handle(request, response) {
        const send = (status, value) => {
            response.writeHead(status, {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
                'Connection': 'close',
            });
            response.end(JSON.stringify(value ?? null));
        };
        try {
            const url = new URL(request.url || '/', 'https://localhost');
            if (!request.url?.startsWith('/') || url.origin !== 'https://localhost')
                throw new RequestError(400);
            if (request.method === 'POST' && url.pathname === '/pair/claim') {
                const { code, name } = await readPayload(request);
                if (typeof code !== 'string' || typeof name !== 'string')
                    throw new RequestError(400);
                const result = this.pairing.claim(code, name);
                return result ? send(200, result) : send(403, { error: 'PAIR_UNAVAILABLE' });
            }
            if (request.method === 'POST' && url.pathname === '/pair/finish') {
                const { id, claim } = await readPayload(request);
                if (typeof id !== 'string' || typeof claim !== 'string')
                    throw new RequestError(400);
                const result = this.pairing.finish(id, claim);
                return result ? send(200, result) : send(403, { error: 'PAIR_UNAVAILABLE' });
            }
            const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization || '')?.[1];
            const device = token && this.pairing.authorize(token);
            if (!device)
                throw new RequestError(401);
            if (request.method === 'POST' && ['/files/offer', '/files/status', '/files/cancel'].includes(url.pathname)) {
                const payload = await readPayload(request);
                if (!this.pairing.authorize(token))
                    throw new RequestError(401);
                if (url.pathname === '/files/offer')
                    return send(200, this.files.offer(device.id, device.name, payload));
                if (url.pathname === '/files/status')
                    return send(200, this.files.status(device.id, payload.id));
                const cancelled = typeof payload.id === 'string' && this.files.cancel(payload.id, device.id);
                return send(200, { cancelled });
            }
            const uploadId = /^\/files\/upload\/([a-zA-Z0-9_-]{1,80})$/.exec(url.pathname)?.[1];
            if (request.method === 'PUT' && uploadId) {
                if (request.headers['content-type'] !== 'application/octet-stream')
                    throw new RequestError(415);
                const length = Number(request.headers['content-length']);
                const result = await this.files.upload(device.id, uploadId, request, length);
                return result ? send(200, result) : send(409, { error: 'FILE_NOT_READY' });
            }
            if (request.method === 'GET' && url.pathname === '/playback') {
                const offset = Number(url.searchParams.get('offset') ?? 0);
                if (!Number.isSafeInteger(offset) || offset < 0)
                    throw new RequestError(400);
                return send(200, await this.playback.snapshot(offset));
            }
            if (request.method === 'POST' && url.pathname === '/playback/command') {
                const command = await readPayload(request);
                if (!this.pairing.authorize(token))
                    throw new RequestError(401);
                return send(200, await this.playback.command(command, device.id));
            }
            if (request.method === 'POST' && this.playback.handoff) {
                const match = /^\/handoff\/(offer|ready|finish|cancel|push|status|commit|withdraw)$/.exec(url.pathname);
                if (match) {
                    const payload = await readPayload(request);
                    if (!this.pairing.authorize(token))
                        throw new RequestError(401);
                    return send(200, await this.playback.handoff(match[1], payload, device.id));
                }
            }
            throw new RequestError(404);
        }
        catch (error) {
            const status = error instanceof RequestError ? error.status : 500;
            if (!response.destroyed)
                send(status, { error: status === 500 ? 'REMOTE_FAILURE' : 'REQUEST_REJECTED' });
        }
    }
}
exports.RemoteListener = RemoteListener;
