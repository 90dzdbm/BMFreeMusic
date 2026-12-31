"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WebDavService = void 0;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const electron_1 = require("electron");
const atomic_file_1 = require("./atomic-file");
const MAX_BYTES = 8 * 1024 * 1024;
const DIRECTORY = 'BMFreeMusic-sync-v1/';
const FILE = /^(?:manifest\.json|(?:b|probe)-[a-f0-9]{32}\.json)$/;
const ID = /^[a-f0-9]{32}$/;
const ETAG = /^"[\x21\x23-\x7e\x80-\xff]*"$/;
function endpoint(value) {
    if (typeof value !== 'string' || value.length > 2048)
        throw new Error('BAD_ENDPOINT');
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash) {
        throw new Error('BAD_ENDPOINT');
    }
    if (!url.pathname.endsWith('/'))
        url.pathname += '/';
    return url.href;
}
function parseCredentials(value) {
    if (!value || typeof value !== 'object')
        throw new Error('BAD_CREDENTIALS');
    const input = value;
    const account = input.account;
    const password = input.password;
    if (typeof account !== 'string' || !account.trim() || account.length > 256 || /[:\x00-\x1f\x7f]/.test(account) ||
        typeof password !== 'string' || !password.length || password.length > 4096)
        throw new Error('BAD_CREDENTIALS');
    return { endpoint: endpoint(input.endpoint), account, password };
}
async function readBody(response, abort) {
    if (Number(response.headers.get('content-length') || '0') > MAX_BYTES) {
        abort.abort();
        throw new Error('RESPONSE_TOO_LARGE');
    }
    const reader = response.body?.getReader();
    if (!reader)
        return '';
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done)
                break;
            total += value.byteLength;
            if (total > MAX_BYTES) {
                abort.abort();
                throw new Error('RESPONSE_TOO_LARGE');
            }
            chunks.push(value);
        }
    }
    finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks, total).toString('utf8');
}
class WebDavService {
    file;
    requests = new Map();
    constructor(dataDir) {
        this.file = node_path_1.default.join(dataDir, 'sync-credentials.bin');
    }
    read() {
        if (!node_fs_1.default.existsSync(this.file))
            return null;
        if (!electron_1.safeStorage.isEncryptionAvailable())
            throw new Error('SECURE_STORAGE');
        return parseCredentials(JSON.parse(electron_1.safeStorage.decryptString(node_fs_1.default.readFileSync(this.file))));
    }
    status() {
        const config = this.read();
        return { configured: !!config, endpoint: config?.endpoint || '' };
    }
    configure(value) {
        const config = parseCredentials(value);
        if (!electron_1.safeStorage.isEncryptionAvailable())
            throw new Error('SECURE_STORAGE');
        const encrypted = electron_1.safeStorage.encryptString(JSON.stringify(config));
        (0, atomic_file_1.atomicWriteVerified)(this.file, encrypted, (bytes) => {
            if (!bytes.equals(encrypted))
                throw new Error('SECURE_STORAGE');
        });
        this.abortAll();
        return { configured: true, endpoint: config.endpoint };
    }
    abortAll() {
        for (const controller of this.requests.values())
            controller.abort();
    }
    disconnect() {
        node_fs_1.default.rmSync(this.file, { force: true });
        this.abortAll();
        return { configured: false, endpoint: '' };
    }
    cancel(id) {
        if (typeof id === 'string')
            this.requests.get(id)?.abort();
    }
    async request(id, method, name, opts = {}) {
        if (typeof id !== 'string' || !ID.test(id) || this.requests.has(id) || this.requests.size >= 8 ||
            typeof name !== 'string' || typeof method !== 'string' || !opts ||
            !(method === 'MKCOL' ? name === '' : FILE.test(name) &&
                (method === 'GET' || method === 'PUT' || (method === 'DELETE' && name.startsWith('probe-'))))) {
            throw new Error('BAD_REQUEST');
        }
        const config = this.read();
        if (!config)
            throw new Error('NOT_CONFIGURED');
        const headers = new Headers({
            Authorization: 'Basic ' + Buffer.from(config.account + ':' + config.password, 'utf8').toString('base64'),
            Accept: 'application/json',
            'Cache-Control': 'no-store',
        });
        let body;
        if (method === 'PUT') {
            if (typeof opts.body !== 'string' || Buffer.byteLength(opts.body) > MAX_BYTES)
                throw new Error('BAD_REQUEST');
            body = opts.body;
            headers.set('Content-Type', 'application/json');
            if (opts.ifNoneMatch === '*' && opts.ifMatch === undefined)
                headers.set('If-None-Match', '*');
            else if (name === 'manifest.json' || name.startsWith('probe-')) {
                if (typeof opts.ifMatch !== 'string' || opts.ifMatch.length > 1024 || !ETAG.test(opts.ifMatch) ||
                    opts.ifNoneMatch !== undefined)
                    throw new Error('BAD_CONDITION');
                headers.set('If-Match', opts.ifMatch);
            }
            else
                throw new Error('BAD_CONDITION');
        }
        const controller = new AbortController();
        this.requests.set(id, controller);
        const timeout = setTimeout(() => controller.abort(), 20000);
        try {
            const url = new URL(DIRECTORY + name, config.endpoint);
            const response = await fetch(url, { method, headers, body, redirect: 'manual', signal: controller.signal });
            if (method !== 'GET' || response.status !== 200) {
                await response.body?.cancel();
                return { status: response.status, etag: '', body: '' };
            }
            const content = await readBody(response, controller);
            const tag = response.headers.get('etag') || '';
            return { status: response.status, etag: tag.length <= 1024 ? tag : '', body: content };
        }
        catch (error) {
            if (error instanceof Error && error.message === 'RESPONSE_TOO_LARGE')
                throw error;
            throw new Error(controller.signal.aborted ? 'CANCELLED' : 'NETWORK');
        }
        finally {
            clearTimeout(timeout);
            this.requests.delete(id);
        }
    }
}
exports.WebDavService = WebDavService;
