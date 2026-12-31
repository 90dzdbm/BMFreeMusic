"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.Gateway = exports.UpstreamTimeoutError = exports.BlockedTargetError = exports.CHROME_UA = void 0;
exports.isPrivateIp = isPrivateIp;
exports.isSafeTargetLiteral = isSafeTargetLiteral;
exports.isSafeTarget = isSafeTarget;
exports.assertSafeTarget = assertSafeTarget;
exports.safeFetchRaw = safeFetchRaw;
exports.libraryMime = libraryMime;
exports.parseByteRange = parseByteRange;
const promises_1 = __importDefault(require("node:dns/promises"));
const node_net_1 = __importDefault(require("node:net"));
const node_fs_1 = __importDefault(require("node:fs"));
const node_stream_1 = require("node:stream");
const types_1 = require("../types");
exports.CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
class BlockedTargetError extends Error {
    status = 403;
    constructor(message = '目标地址不被允许（仅允许公网 http/https 音源）') {
        super(message);
        this.name = 'BlockedTargetError';
    }
}
exports.BlockedTargetError = BlockedTargetError;
class UpstreamTimeoutError extends Error {
    constructor(message = '上游请求超时') {
        super(message);
        this.name = 'UpstreamTimeoutError';
    }
}
exports.UpstreamTimeoutError = UpstreamTimeoutError;
function ipv4ToInt(ip) {
    const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
    return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}
function inV4Cidr(ipInt, cidrBase, bits) {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (ipInt & mask) === (ipv4ToInt(cidrBase) & mask);
}
function isPrivateIp(rawIp) {
    let ip = String(rawIp || '').trim().toLowerCase();
    if (!ip)
        return true;
    if (ip.startsWith('::ffff:') && node_net_1.default.isIP(ip.slice(7)) === 4)
        ip = ip.slice(7);
    if (ip.startsWith('[') && ip.endsWith(']'))
        ip = ip.slice(1, -1);
    if (node_net_1.default.isIP(ip) === 4) {
        const v = ipv4ToInt(ip);
        const blocked = [
            ['0.0.0.0', 8],
            ['10.0.0.0', 8],
            ['100.64.0.0', 10],
            ['127.0.0.0', 8],
            ['169.254.0.0', 16],
            ['172.16.0.0', 12],
            ['192.0.0.0', 24],
            ['192.168.0.0', 16],
            ['198.18.0.0', 15],
            ['224.0.0.0', 4],
            ['240.0.0.0', 4],
        ];
        return blocked.some(([b, bits]) => inV4Cidr(v, b, bits));
    }
    if (node_net_1.default.isIP(ip) === 6) {
        if (ip === '::' || ip === '::1')
            return true;
        if (ip.startsWith('fc') || ip.startsWith('fd'))
            return true; // fc00::/7
        if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb'))
            return true; // fe80::/10
        if (ip.startsWith('ff'))
            return true; // multicast
        if (ip.startsWith('2001:db8'))
            return true; // documentation range (avoid accidental test hang to dummy IPs in prod)
        return false;
    }
    return true;
}
function isSafeTargetLiteral(raw) {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 8192)
        return false;
    if (/[\u0000-\u001f\s]/.test(raw))
        return false;
    let u;
    try {
        u = new URL(raw);
    }
    catch {
        return false;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:')
        return false;
    if (u.username || u.password)
        return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))
        return false;
    if (host.includes(':'))
        return isPrivateIp(host) === false; // IPv6 literal
    if (node_net_1.default.isIP(host) === 4)
        return !isPrivateIp(host);
    // numeric / hex / octal IP tricks like 2130706433 or 0x7f000001 → URL() normalizes them to dotted IPv4;
    // reject bare decimal or hex-looking numeric hosts if not valid dotted hostnames
    if (/^\d+$/.test(host) || /^0x/i.test(host))
        return false;
    return true;
}
function isSafeTarget(raw) {
    return isSafeTargetLiteral(raw);
}
const defaultLookup = async (host) => {
    const rows = await promises_1.default.lookup(host, { all: true, verbatim: true });
    return rows.map((r) => r.address);
};
async function assertSafeTarget(raw, lookup = defaultLookup) {
    if (!isSafeTargetLiteral(raw))
        throw new BlockedTargetError();
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (node_net_1.default.isIP(host) !== 0) {
        if (isPrivateIp(host))
            throw new BlockedTargetError();
        return u;
    }
    let addresses;
    try {
        addresses = await lookup(host);
    }
    catch {
        throw new UpstreamTimeoutError(`域名解析失败：${host}`);
    }
    if (!Array.isArray(addresses) || addresses.length === 0) {
        throw new BlockedTargetError('域名无可用解析地址');
    }
    for (const addr of addresses) {
        if (isPrivateIp(addr))
            throw new BlockedTargetError('目标域名解析到内网地址，已拒绝');
    }
    return u;
}
const BLOCKED_REQ_HEADERS = new Set([
    'host',
    'content-length',
    'connection',
    'accept-encoding',
    'origin',
    'keep-alive',
    'proxy-authorization',
    'proxy-connection',
    'upgrade',
]);
function cleanHeaderName(name) {
    const n = String(name || '').toLowerCase();
    if (BLOCKED_REQ_HEADERS.has(n))
        return false;
    if (n.startsWith('sec-') || n.startsWith('proxy-'))
        return false;
    return /^[a-z0-9-]+$/.test(n);
}
/**
 * 手动跟随重定向的受限 fetch：
 * - 每一跳都做公网 IP/协议校验（防 302 跳内网）
 * - 跨源跳转剥离 Cookie 防凭证泄漏
 * - 头响应 15s 超时；headers 到达后清理定时器（长音频流不受 30s 总时长限制）
 */
async function safeFetchRaw(rawUrl, opts = {}) {
    const method = String(opts.method || 'GET').toUpperCase();
    if (!/^[A-Z]+$/.test(method))
        throw new Error('非法请求方法');
    const maxRedirects = Math.min(Math.max(opts.maxRedirects ?? 5, 0), 10);
    const headerTimeoutMs = opts.headerTimeoutMs ?? 15000;
    const lookup = opts.lookup || defaultLookup;
    const baseHeaders = {
        'User-Agent': exports.CHROME_UA,
        Accept: '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    };
    if (opts.referer && isSafeReferer(opts.referer))
        baseHeaders.Referer = opts.referer;
    if (opts.cookie && typeof opts.cookie === 'string' && opts.cookie.length <= 32768 && !/[\r\n]/.test(opts.cookie)) {
        baseHeaders.Cookie = opts.cookie;
    }
    if (opts.headers && typeof opts.headers === 'object') {
        for (const [k, v] of Object.entries(opts.headers)) {
            if (cleanHeaderName(k) && typeof v === 'string' && v.length <= 32768 && !/[\r\n]/.test(v)) {
                baseHeaders[k] = v;
            }
        }
    }
    if (opts.range && /^bytes=\d*-\d*$/.test(opts.range)) {
        delete baseHeaders.Range;
        baseHeaders.Range = opts.range;
    }
    if ((method === 'POST' || method === 'PUT' || method === 'PATCH') && opts.body != null) {
        const hasCt = Object.keys(baseHeaders).some((k) => k.toLowerCase() === 'content-type');
        if (!hasCt)
            baseHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
    }
    let currentUrl = rawUrl;
    let currentMethod = method;
    let currentBody = opts.body;
    for (let hop = 0;; hop++) {
        const target = await assertSafeTarget(currentUrl, lookup);
        const hopHeaders = { ...baseHeaders };
        const ctrl = new AbortController();
        let outerAborted = false;
        const onOuterAbort = () => {
            outerAborted = true;
            ctrl.abort(opts.signal?.reason || new Error('请求已取消'));
        };
        if (opts.signal) {
            if (opts.signal.aborted)
                onOuterAbort();
            else
                opts.signal.addEventListener('abort', onOuterAbort, { once: true });
        }
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            ctrl.abort(new Error('header timeout'));
        }, headerTimeoutMs);
        let res;
        try {
            res = await fetch(target.href, {
                method: currentMethod,
                headers: hopHeaders,
                body: currentMethod === 'GET' || currentMethod === 'HEAD' ? undefined : currentBody,
                redirect: 'manual',
                signal: ctrl.signal,
            });
        }
        catch (err) {
            clearTimeout(timer);
            opts.signal?.removeEventListener('abort', onOuterAbort);
            if (timedOut)
                throw new UpstreamTimeoutError('上游响应头超时');
            if (outerAborted || opts.signal?.aborted)
                throw new Error('上游请求已取消');
            throw new Error(`上游连接失败：${err?.message || String(err)}`);
        }
        clearTimeout(timer);
        const status = res.status;
        if ([301, 302, 303, 307, 308].includes(status)) {
            const loc = res.headers.get('location');
            try {
                await res.body?.cancel();
            }
            catch {
                /* noop */
            }
            opts.signal?.removeEventListener('abort', onOuterAbort);
            if (!loc || hop >= maxRedirects) {
                // 没有 Location 或重定向超限：把当前响应交回上层（与浏览器一致返回 3xx）
                const cleanup = () => {
                    clearTimeout(timer);
                    opts.signal?.removeEventListener('abort', onOuterAbort);
                };
                return { response: res, finalUrl: currentUrl, abortController: ctrl, cleanup };
            }
            let nextHref;
            try {
                nextHref = new URL(loc, currentUrl).href;
            }
            catch {
                throw new BlockedTargetError('重定向地址无效');
            }
            const nextUrl = new URL(nextHref);
            if (nextUrl.origin !== target.origin) {
                // 跨源跳转剥离凭证
                delete baseHeaders.Cookie;
                delete baseHeaders.cookie;
                if (nextUrl.protocol === 'http:' && opts.cookie) {
                    // 跨域 https->http 也不允许带 Cookie（已在上面删除）
                }
            }
            if (status === 303 || ((status === 301 || status === 302) && currentMethod === 'POST')) {
                currentMethod = 'GET';
                currentBody = undefined;
                for (const k of Object.keys(baseHeaders)) {
                    if (k.toLowerCase() === 'content-type' || k.toLowerCase() === 'content-length')
                        delete baseHeaders[k];
                }
            }
            currentUrl = nextHref;
            continue;
        }
        const cleanup = () => {
            clearTimeout(timer);
            opts.signal?.removeEventListener('abort', onOuterAbort);
        };
        return { response: res, finalUrl: target.href, abortController: ctrl, cleanup };
    }
}
function isSafeReferer(ref) {
    if (typeof ref !== 'string' || ref.length > 4096 || /[\r\n]/.test(ref))
        return false;
    try {
        const u = new URL(ref);
        return u.protocol === 'http:' || u.protocol === 'https:';
    }
    catch {
        return false;
    }
}
function corsHeaders(extra = {}) {
    return {
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        ...extra,
    };
}
function jsonResponse(status, data, extra = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: corsHeaders({
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...extra,
        }),
    });
}
/** 读取响应体但限制最大字节数（配合 Content-Length 与流式累计双重检查） */
async function readBodyLimited(res, maxBytes, timeoutMs, ctrl) {
    const lenHeader = Number(res.headers.get('content-length') || 0);
    if (lenHeader > maxBytes) {
        try {
            await res.body?.cancel();
        }
        catch {
            /* noop */
        }
        const err = new Error('上游响应过大');
        err.status = 413;
        throw err;
    }
    const timer = setTimeout(() => ctrl.abort(new Error('body timeout')), timeoutMs);
    try {
        const reader = res.body?.getReader();
        if (!reader)
            return new Uint8Array(0);
        const chunks = [];
        let total = 0;
        for (;;) {
            const { value, done } = await reader.read();
            if (done)
                break;
            if (value) {
                total += value.byteLength;
                if (total > maxBytes) {
                    await reader.cancel().catch(() => undefined);
                    const err = new Error('上游响应过大');
                    err.status = 413;
                    throw err;
                }
                chunks.push(value);
            }
        }
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
            out.set(c, offset);
            offset += c.byteLength;
        }
        return out;
    }
    finally {
        clearTimeout(timer);
    }
}
/** 给音频流加空闲超时与客户端取消联动，防止半开连接永久泄漏 */
function wrapStreamWithCancel(source, onCancel, idleTimeoutMs = 60000) {
    const reader = source.getReader();
    let idleTimer = null;
    const resetIdle = (ctrl) => {
        if (idleTimer)
            clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
            try {
                reader.cancel('stream idle timeout').catch(() => undefined);
            }
            catch {
                /* noop */
            }
            onCancel();
        }, idleTimeoutMs);
        idleTimer.unref?.();
        void ctrl;
    };
    return new ReadableStream({
        start(controller) {
            resetIdle(controller);
            this._ctrl = controller;
        },
        async pull(controller) {
            try {
                const { value, done } = await reader.read();
                resetIdle(controller);
                if (done) {
                    if (idleTimer)
                        clearTimeout(idleTimer);
                    controller.close();
                    return;
                }
                if (value)
                    controller.enqueue(value);
            }
            catch (err) {
                if (idleTimer)
                    clearTimeout(idleTimer);
                try {
                    controller.error(err);
                }
                catch {
                    /* noop */
                }
            }
        },
        cancel(reason) {
            if (idleTimer)
                clearTimeout(idleTimer);
            onCancel();
            return reader.cancel(reason).catch(() => undefined);
        },
    });
}
class Gateway {
    library;
    options;
    constructor(library, options = {}) {
        this.library = library;
        this.options = options;
    }
    get lookup() {
        return this.options.lookup;
    }
    async handle(req) {
        const u = new URL(req.url);
        const path = u.pathname;
        try {
            if (path === '/api/health') {
                return jsonResponse(200, {
                    ok: true,
                    app: 'BM Free Music',
                    version: types_1.WINDOWS_VERSION,
                    platform: 'windows',
                    electron: typeof process !== 'undefined' ? process.versions?.electron : undefined,
                    capabilities: types_1.DESKTOP_CAPABILITIES,
                });
            }
            if (path === '/api/raw')
                return await this.handleRaw(req);
            if (path === '/api/stream')
                return await this.handleStream(req, u);
            if (path === '/api/img')
                return await this.handleImage(req, u);
            if (path === '/api/local')
                return await this.handleLocal(req, u);
            if (path.startsWith('/api/aggr/') || path === '/api/media') {
                return jsonResponse(501, {
                    ok: false,
                    code: 'unsupported',
                    error: `Windows ${types_1.WINDOWS_VERSION} 暂未接入聚合站与在线媒体库接口`,
                });
            }
            return jsonResponse(404, { ok: false, error: '未知接口' });
        }
        catch (err) {
            const e = err;
            if (err instanceof BlockedTargetError)
                return jsonResponse(e.status || 403, { ok: false, code: 'blocked', error: e.message });
            if (err instanceof UpstreamTimeoutError)
                return jsonResponse(504, { ok: false, code: 'timeout', error: e.message });
            return jsonResponse(Number(e.status) || 502, { ok: false, error: e.message || '网关错误' });
        }
    }
    async handleRaw(req) {
        if (req.method !== 'POST')
            return jsonResponse(405, { ok: false, error: 'Method Not Allowed' });
        const cl = Number(req.headers.get('content-length') || 0);
        if (cl > 2 * 1024 * 1024)
            return jsonResponse(413, { ok: false, error: '请求体过大' });
        const rawText = await req.text();
        if (Buffer.byteLength(rawText, 'utf8') > 2 * 1024 * 1024)
            return jsonResponse(413, { ok: false, error: '请求体过大' });
        let body;
        try {
            body = JSON.parse(rawText || '{}');
        }
        catch {
            return jsonResponse(400, { ok: false, error: '请求体不是有效 JSON' });
        }
        if (!body || typeof body !== 'object' || typeof body.url !== 'string') {
            return jsonResponse(400, { ok: false, error: '缺少 url 参数' });
        }
        const method = typeof body.method === 'string' ? body.method.toUpperCase() : 'GET';
        if (!['GET', 'POST', 'HEAD', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
            return jsonResponse(400, { ok: false, error: '不支持的上游请求方法' });
        }
        const upstream = await safeFetchRaw(body.url, {
            method,
            referer: typeof body.referer === 'string' ? body.referer : undefined,
            cookie: typeof body.cookie === 'string' ? body.cookie : undefined,
            body: typeof body.body === 'string' ? body.body : undefined,
            headers: body.headers && typeof body.headers === 'object' ? body.headers : undefined,
            signal: req.signal,
            lookup: this.lookup,
            headerTimeoutMs: 15000,
        });
        try {
            const buf = await readBodyLimited(upstream.response, 8 * 1024 * 1024, 30000, upstream.abortController);
            const ct = upstream.response.headers.get('content-type') || 'text/plain; charset=utf-8';
            return new Response(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), {
                status: upstream.response.status,
                headers: corsHeaders({
                    'Content-Type': ct,
                    'Cache-Control': 'no-store',
                    'x-upstream-status': String(upstream.response.status),
                }),
            });
        }
        finally {
            upstream.cleanup();
        }
    }
    async handleStream(req, u) {
        if (req.method !== 'GET' && req.method !== 'HEAD')
            return jsonResponse(405, { ok: false, error: 'Method Not Allowed' });
        const target = u.searchParams.get('u') || '';
        const ref = u.searchParams.get('ref') || '';
        if (!target)
            return jsonResponse(400, { ok: false, error: '缺少 u 参数' });
        const rangeHeader = req.headers.get('range');
        const upstream = await safeFetchRaw(target, {
            method: req.method,
            referer: ref || undefined,
            range: rangeHeader || undefined,
            signal: req.signal,
            lookup: this.lookup,
            headerTimeoutMs: 15000,
        });
        const r = upstream.response;
        // 透传上游真实状态码（200 就是 200，不伪装成 206）
        const status = r.status;
        const headers = {
            'Content-Type': r.headers.get('content-type') || 'audio/mpeg',
            'Accept-Ranges': r.headers.get('accept-ranges') || 'bytes',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
            'Cross-Origin-Resource-Policy': 'cross-origin',
            'X-Content-Type-Options': 'nosniff',
        };
        for (const h of ['content-range', 'content-length', 'content-disposition', 'last-modified', 'etag', 'accept-ranges']) {
            const v = r.headers.get(h);
            if (v)
                headers[h.replace(/(^|-)([a-z])/g, (_, p, c) => p + c.toUpperCase())] = v;
        }
        if (status === 416) {
            try {
                await r.body?.cancel();
            }
            catch {
                /* noop */
            }
            upstream.cleanup();
            return new Response(JSON.stringify({ ok: false, error: 'Range 越界' }), { status: 416, headers });
        }
        if (!r.body || req.method === 'HEAD') {
            try {
                await r.body?.cancel();
            }
            catch {
                /* noop */
            }
            upstream.cleanup();
            return new Response(null, { status, headers });
        }
        const body = wrapStreamWithCancel(r.body, () => {
            upstream.abortController.abort();
            upstream.cleanup();
        }, 60000);
        req.signal.addEventListener('abort', () => upstream.abortController.abort(), { once: true });
        return new Response(body, { status, headers });
    }
    async handleImage(req, u) {
        if (req.method !== 'GET')
            return jsonResponse(405, { ok: false, error: 'Method Not Allowed' });
        const target = u.searchParams.get('u') || '';
        const ref = u.searchParams.get('ref') || '';
        if (!target || target.startsWith('data:'))
            return new Response(null, { status: 400 });
        const requestedSize = Number(u.searchParams.get('size'));
        const size = Number.isInteger(requestedSize) && requestedSize > 0
            ? Math.min(requestedSize, 1024) : 0;
        const { coverCache, resizeCover } = this.options;
        const key = size && coverCache && resizeCover ? coverCache.key(target, ref, size) : null;
        const generation = coverCache?.generation ?? 0;
        const imageResponse = (bytes, status, type, cacheControl) => new Response(Uint8Array.from(bytes), {
            status,
            headers: corsHeaders({
                'Content-Type': type,
                'Cache-Control': cacheControl,
                'X-Content-Type-Options': 'nosniff',
            }),
        });
        const cached = key && coverCache?.get(key);
        if (cached)
            return imageResponse(cached, 200, 'image/png', 'no-store');
        const upstream = await safeFetchRaw(target, {
            method: 'GET',
            referer: ref || undefined,
            signal: req.signal,
            lookup: this.lookup,
            headerTimeoutMs: 15000,
        });
        try {
            const buf = await readBodyLimited(upstream.response, 8 * 1024 * 1024, 20000, upstream.abortController);
            const ct = upstream.response.headers.get('content-type') || 'image/jpeg';
            if (key && upstream.response.ok && ct.startsWith('image/')) {
                let thumbnail = null;
                try {
                    thumbnail = resizeCover(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), size);
                }
                catch { /* Keep the original image. */ }
                if (thumbnail?.length) {
                    coverCache.put(key, thumbnail, generation);
                    return imageResponse(thumbnail, 200, 'image/png', 'no-store');
                }
            }
            return imageResponse(buf, upstream.response.status, ct, upstream.response.ok && !key ? 'public, max-age=3600' : 'no-store');
        }
        finally {
            upstream.cleanup();
        }
    }
    async handleLocal(req, u) {
        if (req.method !== 'GET' && req.method !== 'HEAD')
            return jsonResponse(405, { ok: false, error: 'Method Not Allowed' });
        const id = u.searchParams.get('id');
        const f = u.searchParams.get('f');
        const desc = this.library.describeLocalFile(id, f);
        if (!desc.ok) {
            return jsonResponse(desc.status, { ok: false, code: desc.code, error: desc.message });
        }
        const filePath = desc.filePath;
        const total = desc.size;
        const etag = `"${total}-${Math.round(desc.mtimeMs)}"`;
        const mime = libraryMime(filePath);
        if (req.headers.get('if-none-match') === etag) {
            return new Response(null, { status: 304, headers: corsHeaders({ ETag: etag }) });
        }
        const baseH = corsHeaders({
            'Content-Type': mime,
            'Accept-Ranges': 'bytes',
            'ETag': etag,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
        });
        let start = 0;
        let end = Math.max(0, total - 1);
        let status = 200;
        const rangeHeader = req.headers.get('range');
        if (rangeHeader) {
            const parsed = parseByteRange(rangeHeader, total);
            if (!parsed) {
                return new Response(JSON.stringify({ ok: false, error: '非法或越界的 Range' }), {
                    status: 416,
                    headers: corsHeaders({
                        'Content-Type': 'application/json; charset=utf-8',
                        'Content-Range': `bytes */${total}`,
                        'Accept-Ranges': 'bytes',
                    }),
                });
            }
            // If-Range：若 ETag 不一致忽略 Range 发全量
            const ifRange = req.headers.get('if-range');
            if (!ifRange || ifRange.trim() === etag) {
                start = parsed.start;
                end = parsed.end;
                status = 206;
            }
        }
        const contentLength = total === 0 ? 0 : end - start + 1;
        baseH['Content-Length'] = String(contentLength);
        if (status === 206)
            baseH['Content-Range'] = `bytes ${start}-${end}/${total}`;
        if (req.method === 'HEAD')
            return new Response(null, { status, headers: baseH });
        if (total === 0 || contentLength === 0) {
            return new Response(new Uint8Array(0), { status, headers: baseH });
        }
        const nodeStream = node_fs_1.default.createReadStream(filePath, { start, end });
        const webStream = node_stream_1.Readable.toWeb(nodeStream);
        const onAbort = () => {
            try {
                nodeStream.destroy();
            }
            catch {
                /* noop */
            }
        };
        if (req.signal) {
            if (req.signal.aborted)
                onAbort();
            else
                req.signal.addEventListener('abort', onAbort, { once: true });
        }
        nodeStream.on('close', () => {
            if (req.signal)
                req.signal.removeEventListener('abort', onAbort);
        });
        return new Response(webStream, { status, headers: baseH });
    }
}
exports.Gateway = Gateway;
function libraryMime(filePath) {
    const ext = filePath.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
    const map = {
        mp3: 'audio/mpeg',
        flac: 'audio/flac',
        m4a: 'audio/mp4',
        aac: 'audio/aac',
        wav: 'audio/wav',
        ogg: 'audio/ogg',
        oga: 'audio/ogg',
        opus: 'audio/ogg',
        ape: 'audio/x-ape',
        wma: 'audio/x-ms-wma',
        webm: 'audio/webm',
    };
    return map[ext] || 'audio/mpeg';
}
/** 严格解析 RFC 7233 单段字节范围；多段、语法错误、越界一律返回 null（上层回 416） */
function parseByteRange(header, size) {
    if (!Number.isFinite(size) || size < 0)
        return null;
    if (typeof header !== 'string' || header.includes(',') || header.length > 64)
        return null;
    const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!m)
        return null;
    const [, startStr, endStr] = m;
    if (startStr === '' && endStr === '')
        return null;
    if (size === 0)
        return null;
    if (startStr === '') {
        // bytes=-N 后缀
        const suffix = Number(endStr);
        if (!Number.isSafeInteger(suffix) || suffix <= 0)
            return null;
        const start = Math.max(0, size - suffix);
        return { start, end: size - 1 };
    }
    const start = Number(startStr);
    if (!Number.isSafeInteger(start) || start < 0 || start >= size)
        return null;
    if (endStr === '')
        return { start, end: size - 1 };
    const endRaw = Number(endStr);
    if (!Number.isSafeInteger(endRaw) || endRaw < start)
        return null;
    const end = Math.min(endRaw, size - 1);
    return { start, end };
}
