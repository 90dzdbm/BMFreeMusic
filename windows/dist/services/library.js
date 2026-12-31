"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LibraryService = exports.AUDIO_EXTS = exports.DOWNLOAD_TEMP_FILE_LIMIT = void 0;
exports.sanitizeAudioFilename = sanitizeAudioFilename;
exports.isPureAudioFilename = isPureAudioFilename;
exports.fileIdForResolvedPath = fileIdForResolvedPath;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const node_os_1 = __importDefault(require("node:os"));
const node_stream_1 = require("node:stream");
const state_1 = require("./state");
exports.DOWNLOAD_TEMP_FILE_LIMIT = 1024 * 1024 * 1024;
exports.AUDIO_EXTS = new Set(['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.oga', '.opus', '.ape', '.wma']);
function sanitizeAudioFilename(raw) {
    let name = String(raw || 'audio')
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^\.+/, '')
        .slice(0, 120)
        .trim();
    if (!name)
        name = 'audio';
    if (!node_path_1.default.extname(name))
        name += '.mp3';
    if (!exports.AUDIO_EXTS.has(node_path_1.default.extname(name).toLowerCase()))
        name += '.mp3';
    return name;
}
function isPureAudioFilename(f) {
    if (typeof f !== 'string' || !f || f.length > 255)
        return false;
    if (/[\u0000-\u001f/\\]/.test(f) || f.includes('..'))
        return false;
    if (f !== node_path_1.default.basename(f))
        return false;
    return exports.AUDIO_EXTS.has(node_path_1.default.extname(f).toLowerCase());
}
function fileIdForResolvedPath(realPath) {
    const norm = process.platform === 'win32' ? node_path_1.default.resolve(realPath).toLowerCase() : node_path_1.default.resolve(realPath);
    return 'f_' + node_crypto_1.default.createHash('sha256').update(norm).digest('hex').slice(0, 24);
}
function writeStreamChunk(stream, chunk) {
    return new Promise((resolve, reject) => {
        const onError = (err) => {
            cleanup();
            reject(err);
        };
        const onDrain = () => {
            cleanup();
            resolve();
        };
        const onFinishError = (err) => {
            cleanup();
            reject(err);
        };
        const cleanup = () => {
            stream.off('error', onError);
            stream.off('drain', onDrain);
            stream.off('error', onFinishError);
        };
        stream.on('error', onError);
        if (stream.write(chunk)) {
            cleanup();
            stream.off('error', onError);
            resolve();
        }
        else {
            stream.once('drain', onDrain);
        }
    });
}
class LibraryService {
    dataDir;
    filesPath;
    prefsPath;
    downloadsRegistryPath;
    files = new Map();
    prefs = {};
    downloadsRegistry = [];
    active = new Map();
    taskHistory = new Map();
    reservedPaths = new Set();
    streamFetch;
    onStatusChange;
    defaultMusicDir;
    constructor(userDataDir, options = {}) {
        this.dataDir = node_path_1.default.join(userDataDir, 'data');
        this.filesPath = node_path_1.default.join(this.dataDir, 'files.json');
        this.prefsPath = node_path_1.default.join(this.dataDir, 'preferences.json');
        this.downloadsRegistryPath = node_path_1.default.join(this.dataDir, 'downloads.json');
        this.defaultMusicDir =
            options.defaultMusicDir || node_path_1.default.join(node_os_1.default.homedir(), 'Music', 'BMFreeMusic');
        this.streamFetch = options.streamFetch;
        this.onStatusChange = options.onStatusChange;
        node_fs_1.default.mkdirSync(this.dataDir, { recursive: true });
        this.loadJsonFiles();
    }
    setStreamFetch(fn) {
        this.streamFetch = fn;
    }
    setOnStatusChange(fn) {
        this.onStatusChange = fn;
    }
    readJson(filePath, fallback) {
        try {
            if (!node_fs_1.default.existsSync(filePath))
                return fallback;
            return JSON.parse(node_fs_1.default.readFileSync(filePath, 'utf8'));
        }
        catch {
            return fallback;
        }
    }
    loadJsonFiles() {
        const rawFiles = this.readJson(this.filesPath, { files: {} });
        if (rawFiles && typeof rawFiles === 'object' && rawFiles.files && typeof rawFiles.files === 'object') {
            for (const [k, rec] of Object.entries(rawFiles.files)) {
                if (rec && typeof rec.path === 'string' && typeof rec.fileId === 'string') {
                    this.files.set(k, rec);
                }
            }
        }
        const rawPrefs = this.readJson(this.prefsPath, {});
        if (rawPrefs && typeof rawPrefs === 'object' && !Array.isArray(rawPrefs)) {
            this.prefs = {
                musicDir: typeof rawPrefs.musicDir === 'string' ? rawPrefs.musicDir : undefined,
                closeBehavior: ['ask', 'tray', 'exit'].includes(String(rawPrefs.closeBehavior))
                    ? rawPrefs.closeBehavior
                    : undefined,
                closePromptShown: Boolean(rawPrefs.closePromptShown),
            };
        }
        const rawDl = this.readJson(this.downloadsRegistryPath, { items: [] });
        if (rawDl && Array.isArray(rawDl.items)) {
            this.downloadsRegistry = rawDl.items.filter((d) => d && typeof d.fileId === 'string' && typeof d.path === 'string');
        }
    }
    saveFiles() {
        const obj = {};
        for (const [k, v] of this.files)
            obj[k] = v;
        (0, state_1.atomicWriteFileSync)(this.filesPath, JSON.stringify({ version: 1, files: obj }));
    }
    getPreferences() {
        return { ...this.prefs };
    }
    setPreferences(patch) {
        this.prefs = { ...this.prefs, ...patch };
        (0, state_1.atomicWriteFileSync)(this.prefsPath, JSON.stringify(this.prefs, null, 2));
        return this.getPreferences();
    }
    getMusicDir() {
        const candidate = this.prefs.musicDir || this.defaultMusicDir;
        try {
            node_fs_1.default.mkdirSync(candidate, { recursive: true });
            return candidate;
        }
        catch {
            const fallback = node_path_1.default.join(this.dataDir, '..', 'Downloads');
            node_fs_1.default.mkdirSync(fallback, { recursive: true });
            return node_path_1.default.resolve(fallback);
        }
    }
    setMusicDir(dir) {
        if (typeof dir !== 'string' || !node_path_1.default.isAbsolute(dir) || dir.includes('\u0000')) {
            throw new Error('下载目录必须是有效的绝对路径');
        }
        const resolved = node_path_1.default.resolve(dir);
        node_fs_1.default.mkdirSync(resolved, { recursive: true });
        if (!node_fs_1.default.statSync(resolved).isDirectory())
            throw new Error('所选路径不是文件夹');
        this.setPreferences({ musicDir: resolved });
        return resolved;
    }
    /** 注册本地音频绝对路径 → 稳定 fileId（同名不同目录各自独立，绝不串歌） */
    registerPaths(paths) {
        if (!Array.isArray(paths))
            return [];
        const out = [];
        let changed = false;
        for (const item of paths.slice(0, 200)) {
            if (typeof item !== 'string' || !item || item.includes('\u0000') || !node_path_1.default.isAbsolute(item))
                continue;
            const abs = node_path_1.default.resolve(item);
            const ext = node_path_1.default.extname(abs).toLowerCase();
            if (!exports.AUDIO_EXTS.has(ext))
                continue;
            try {
                const real = node_fs_1.default.realpathSync(abs);
                const st = node_fs_1.default.statSync(real);
                if (!st.isFile() || st.size <= 0)
                    continue;
                const fileId = fileIdForResolvedPath(real);
                const existing = this.files.get(fileId);
                const rec = {
                    fileId,
                    path: real,
                    name: node_path_1.default.basename(real),
                    size: st.size,
                    mtimeMs: st.mtimeMs,
                    addedAt: existing?.addedAt || Date.now(),
                };
                this.files.set(fileId, rec);
                changed = true;
                out.push({ fileId, name: rec.name, size: rec.size });
            }
            catch {
                // 文件不存在/无权限/非音频：跳过，不报错中断整批
            }
        }
        if (changed)
            this.saveFiles();
        return out;
    }
    /** 重新定位：保持原 fileId 不变，只更新磁盘路径映射，歌单/喜欢里的引用无需改动 */
    relocateFile(fileId, newPath) {
        const rec = this.files.get(String(fileId));
        if (!rec)
            return { ok: false, reason: '未找到该文件记录' };
        if (typeof newPath !== 'string' || !node_path_1.default.isAbsolute(newPath) || newPath.includes('\u0000')) {
            return { ok: false, reason: '无效的文件路径' };
        }
        const abs = node_path_1.default.resolve(newPath);
        if (!exports.AUDIO_EXTS.has(node_path_1.default.extname(abs).toLowerCase())) {
            return { ok: false, reason: '请选择音频文件（mp3 / flac / wav / m4a 等）' };
        }
        try {
            const real = node_fs_1.default.realpathSync(abs);
            const st = node_fs_1.default.statSync(real);
            if (!st.isFile() || st.size <= 0)
                return { ok: false, reason: '文件为空或不可读取' };
            // 如果新路径已被另一个 fileId 登记，先移除旧映射防止两份 id 指向同一文件
            const existingId = fileIdForResolvedPath(real);
            if (existingId !== fileId && this.files.has(existingId)) {
                this.files.delete(existingId);
            }
            this.files.set(fileId, {
                ...rec,
                path: real,
                name: node_path_1.default.basename(real),
                size: st.size,
                mtimeMs: st.mtimeMs,
            });
            // 同步下载登记表中的路径（若属于已下载曲目）
            let dlChanged = false;
            for (const item of this.downloadsRegistry) {
                if (item.fileId === fileId) {
                    item.path = real;
                    item.file = node_path_1.default.basename(real);
                    item.size = st.size;
                    dlChanged = true;
                }
            }
            this.saveFiles();
            if (dlChanged)
                (0, state_1.atomicWriteFileSync)(this.downloadsRegistryPath, JSON.stringify({ version: 1, items: this.downloadsRegistry }));
            return { ok: true, file: { fileId, name: rec.name === node_path_1.default.basename(real) ? node_path_1.default.basename(real) : node_path_1.default.basename(real), size: st.size } };
        }
        catch {
            return { ok: false, reason: '新位置的文件不存在或不可读取' };
        }
    }
    validateFileIds(ids) {
        const list = Array.isArray(ids) ? ids.map(String).slice(0, 10000) : [];
        const existing = {};
        const files = [];
        for (const id of list) {
            const rec = this.files.get(id);
            let ok = false;
            if (rec) {
                try {
                    const st = node_fs_1.default.statSync(rec.path);
                    ok = st.isFile() && st.size > 0;
                    if (ok && st.size !== rec.size) {
                        rec.size = st.size;
                    }
                }
                catch {
                    ok = false;
                }
            }
            existing[id] = ok;
            if (rec && ok)
                files.push({ fileId: id, name: rec.name, size: rec.size });
        }
        return { existing, files };
    }
    async localContentId(fileId) {
        const initial = this.describeLocalFile(fileId, null);
        if (!initial.ok)
            return null;
        try {
            const hash = node_crypto_1.default.createHash('sha256');
            for await (const chunk of node_fs_1.default.createReadStream(initial.filePath))
                hash.update(chunk);
            const current = this.describeLocalFile(fileId, null);
            if (!current.ok || current.filePath !== initial.filePath || current.size !== initial.size
                || current.mtimeMs !== initial.mtimeMs)
                return null;
            return `sha256:${hash.digest('hex')}`;
        }
        catch {
            return null;
        }
    }
    getFilePathById(id) {
        const rec = this.files.get(id);
        return rec ? rec.path : null;
    }
    describeLocalFile(id, f) {
        if (id) {
            const idStr = String(id).slice(0, 128);
            const regItem = !this.files.has(idStr) ? this.downloadsRegistry.find((d) => d.downloadId === idStr) : undefined;
            const fileId = regItem ? regItem.fileId : idStr;
            const rec = this.files.get(fileId);
            const filePath = rec?.path || regItem?.path;
            if (!filePath)
                return { ok: false, status: 404, code: 'not-registered', message: '未登记的本地文件 ID' };
            try {
                const st = node_fs_1.default.statSync(filePath);
                if (!st.isFile() || st.size <= 0) {
                    return { ok: false, status: 410, code: 'file-empty', message: '本地文件为空或不可读取' };
                }
                return { ok: true, filePath, size: st.size, mtimeMs: st.mtimeMs, fileId };
            }
            catch {
                return { ok: false, status: 410, code: 'file-missing', message: '本地文件已被移动或删除，请使用「重新定位」选择新位置' };
            }
        }
        if (f != null) {
            if (!isPureAudioFilename(f)) {
                return { ok: false, status: 400, code: 'bad-filename', message: '只接受不含路径分隔符或 .. 的纯音频文件名' };
            }
            const musicDir = this.getMusicDir();
            const candidate = node_path_1.default.resolve(musicDir, f);
            // 防符号链接逃逸出音乐目录
            try {
                const realDir = node_fs_1.default.realpathSync(musicDir);
                const realFile = node_fs_1.default.realpathSync(candidate);
                const rel = node_path_1.default.relative(realDir, realFile);
                if (rel.startsWith('..') || node_path_1.default.isAbsolute(rel) || rel.includes(node_path_1.default.sep)) {
                    return { ok: false, status: 400, code: 'outside-music-dir', message: '文件不在音乐目录内' };
                }
                const st = node_fs_1.default.statSync(realFile);
                if (!st.isFile())
                    return { ok: false, status: 404, code: 'not-found', message: '文件不存在' };
                return { ok: true, filePath: realFile, size: st.size, mtimeMs: st.mtimeMs };
            }
            catch {
                return { ok: false, status: 404, code: 'not-found', message: '音乐目录中未找到该文件' };
            }
        }
        return { ok: false, status: 400, code: 'missing-param', message: '缺少 id 或 f 参数' };
    }
    /** 核对设置里的 downloads 索引：清理已被删除的文件，并为旧记录补上 fileId */
    reconcileDownloads(records) {
        const valid = [];
        const missing = [];
        const list = Array.isArray(records) ? records : [];
        for (const raw of list) {
            if (!raw || typeof raw !== 'object')
                continue;
            const d = raw;
            let fileId = typeof d.fileId === 'string' ? d.fileId : '';
            let fullPath = fileId ? this.getFilePathById(fileId) : null;
            if (!fullPath && typeof d.file === 'string' && isPureAudioFilename(d.file)) {
                fullPath = node_path_1.default.join(this.getMusicDir(), d.file);
                if (node_fs_1.default.existsSync(fullPath)) {
                    const reg = this.registerPaths([fullPath]);
                    if (reg[0])
                        fileId = reg[0].fileId;
                }
            }
            let ok = false;
            if (fullPath) {
                try {
                    const st = node_fs_1.default.statSync(fullPath);
                    ok = st.isFile() && st.size > 0;
                }
                catch {
                    ok = false;
                }
            }
            if (ok)
                valid.push({ ...d, fileId: fileId || undefined });
            else
                missing.push(d);
        }
        return { valid, missing };
    }
    uniqueDestination(dir, filename) {
        const ext = node_path_1.default.extname(filename);
        const stem = filename.slice(0, filename.length - ext.length);
        let candidate = node_path_1.default.join(dir, filename);
        let n = 1;
        while (this.reservedPaths.has(candidate.toLowerCase()) || node_fs_1.default.existsSync(candidate)) {
            candidate = node_path_1.default.join(dir, `${stem} (${n})${ext}`);
            n++;
            if (n > 999) {
                candidate = node_path_1.default.join(dir, `${stem} ${Date.now()}${ext}`);
                break;
            }
        }
        return candidate;
    }
    notify(info) {
        this.taskHistory.set(info.taskId, { ...info });
        try {
            this.onStatusChange?.({ ...info });
        }
        catch {
            /* noop */
        }
    }
    /** 立即返回 taskId，后台流式下载，状态可随时查询/取消 */
    startDownload(req) {
        const taskId = 'dl_' + Date.now().toString(36) + '_' + node_crypto_1.default.randomBytes(5).toString('hex');
        const dir = this.getMusicDir();
        const filename = sanitizeAudioFilename(req.filename || `${req.meta?.artist || ''} - ${req.meta?.name || 'audio'}.mp3`);
        const destPath = this.uniqueDestination(dir, filename);
        const staging = node_path_1.default.join(dir, '.bmfm-downloads');
        node_fs_1.default.mkdirSync(staging, { recursive: true });
        if (!node_fs_1.default.lstatSync(staging).isDirectory())
            throw new Error('下载临时目录无效');
        const partPath = node_path_1.default.join(staging, `${taskId}.part`);
        this.reservedPaths.add(destPath.toLowerCase());
        const info = {
            id: taskId,
            taskId,
            status: 'submitted',
            received: 0,
            total: 0,
            file: node_path_1.default.basename(destPath),
            startedAt: Date.now(),
            meta: req.meta && typeof req.meta === 'object' ? { ...req.meta } : undefined,
        };
        const controller = new AbortController();
        const ctx = {
            controller,
            cancelRequested: false,
            destPath,
            partPath,
            promise: Promise.resolve(),
            info,
        };
        this.active.set(taskId, ctx);
        this.notify(info);
        ctx.promise = this.runDownload(ctx, req)
            .catch(() => undefined)
            .finally(() => {
            this.reservedPaths.delete(destPath.toLowerCase());
            this.pruneHistory();
        });
        return { taskId };
    }
    pruneHistory() {
        const finished = Array.from(this.taskHistory.values()).filter((t) => t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled');
        if (finished.length <= 200)
            return;
        finished
            .sort((a, b) => (a.finishedAt || a.startedAt) - (b.finishedAt || b.startedAt))
            .slice(0, finished.length - 200)
            .forEach((t) => this.taskHistory.delete(t.taskId));
    }
    async runDownload(ctx, req) {
        const { info, partPath, destPath, controller } = ctx;
        const failOrCancel = async (err) => {
            try {
                if (node_fs_1.default.existsSync(partPath))
                    node_fs_1.default.unlinkSync(partPath);
            }
            catch {
                /* 残留 .part 在下次启动也可清理，不影响曲库 */
            }
            info.status = ctx.cancelRequested || controller.signal.aborted ? 'cancelled' : 'failed';
            info.error =
                info.status === 'cancelled'
                    ? undefined
                    : err?.message || String(err || '下载失败');
            info.finishedAt = Date.now();
            this.notify(info);
        };
        let writer = null;
        try {
            if (!this.streamFetch)
                throw new Error('下载通道未初始化');
            info.status = 'running';
            this.notify(info);
            const headers = {};
            if (req.referer)
                headers.Referer = req.referer;
            if (req.cookie)
                headers.Cookie = req.cookie;
            const res = await this.streamFetch(req.url, { headers, signal: controller.signal });
            if (!res.ok) {
                try {
                    await res.body?.cancel();
                }
                catch {
                    /* noop */
                }
                throw new Error(`上游返回 HTTP ${res.status}`);
            }
            if (!res.body)
                throw new Error('上游没有返回音频流');
            const ct = String(res.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('text/html')) {
                try {
                    await res.body.cancel();
                }
                catch {
                    /* noop */
                }
                throw new Error('上游返回了网页而非音频内容');
            }
            const total = Number(res.headers.get('content-length') || 0);
            info.total = Number.isFinite(total) && total > 0 ? total : 0;
            if (info.total > exports.DOWNLOAD_TEMP_FILE_LIMIT) {
                await res.body.cancel().catch(() => { });
                throw new Error('单个下载超过 1 GiB 临时文件上限');
            }
            // 若旧 .part 意外残留先清掉（本任务路径已预留，不可能是别的任务在用）
            if (node_fs_1.default.existsSync(partPath))
                node_fs_1.default.unlinkSync(partPath);
            writer = node_fs_1.default.createWriteStream(partPath, { flags: 'wx' });
            const writerErrors = [];
            writer.on('error', (e) => {
                writerErrors.push(e);
                controller.abort(e);
            });
            const nodeBody = node_stream_1.Readable.fromWeb(res.body);
            let received = 0;
            let lastNotify = 0;
            for await (const chunk of nodeBody) {
                if (ctx.cancelRequested || controller.signal.aborted) {
                    throw new Error('cancelled');
                }
                if (writerErrors.length)
                    throw writerErrors[0];
                const buf = chunk;
                received += buf.byteLength;
                if (received > exports.DOWNLOAD_TEMP_FILE_LIMIT) {
                    throw new Error('单个下载超过 1 GiB 临时文件上限');
                }
                await writeStreamChunk(writer, buf);
                info.received = received;
                const now = Date.now();
                if (now - lastNotify >= 350) {
                    lastNotify = now;
                    this.notify(info);
                }
            }
            await new Promise((resolve, reject) => {
                writer.end((err) => {
                    if (err)
                        reject(err);
                    else
                        resolve();
                });
                writer.once('error', reject);
            });
            writer = null;
            if (received <= 0)
                throw new Error('下载内容为空（0 字节），已丢弃');
            if (info.total > 0 && received !== info.total) {
                throw new Error(`下载不完整（收到 ${received} / 预期 ${info.total} 字节）`);
            }
            const st = node_fs_1.default.statSync(partPath);
            if (st.size <= 0 || st.size !== received) {
                throw new Error('临时文件大小校验未通过，已丢弃');
            }
            // 若目标在下载期间被外部创建，再换一个不冲突的名字
            let finalDest = destPath;
            if (node_fs_1.default.existsSync(finalDest)) {
                finalDest = this.uniqueDestination(node_path_1.default.dirname(destPath), node_path_1.default.basename(destPath));
            }
            node_fs_1.default.renameSync(partPath, finalDest);
            const reg = this.registerPaths([finalDest]);
            const fileId = reg[0]?.fileId || fileIdForResolvedPath(finalDest);
            // 写入主进程下载登记表（独立于界面 settings.downloads，供 /api/local 与文件核对使用）
            const dlItem = {
                downloadId: fileId,
                fileId,
                file: node_path_1.default.basename(finalDest),
                path: finalDest,
                savedAt: Date.now(),
                size: st.size,
                key: info.meta?.key,
                name: info.meta?.name || node_path_1.default.basename(finalDest),
                artist: info.meta?.artist,
                album: info.meta?.album,
                duration: info.meta?.duration,
                cover: info.meta?.cover,
            };
            this.downloadsRegistry = this.downloadsRegistry.filter((d) => d.fileId !== fileId);
            this.downloadsRegistry.push(dlItem);
            (0, state_1.atomicWriteFileSync)(this.downloadsRegistryPath, JSON.stringify({ version: 1, items: this.downloadsRegistry }));
            info.status = 'completed';
            info.file = node_path_1.default.basename(finalDest);
            info.fileId = fileId;
            info.received = received;
            info.total = received;
            info.finishedAt = Date.now();
            this.active.delete(info.taskId);
            this.notify(info);
        }
        catch (err) {
            if (writer && !writer.closed) {
                const closingWriter = writer;
                await new Promise((resolve) => {
                    closingWriter.once('close', resolve);
                    closingWriter.destroy();
                });
            }
            await failOrCancel(err);
            this.active.delete(info.taskId);
        }
    }
    getDownloadStatus(taskId) {
        const active = this.active.get(taskId);
        if (active)
            return { ...active.info };
        const hist = this.taskHistory.get(taskId);
        return hist ? { ...hist } : null;
    }
    cancelDownload(taskId) {
        const ctx = this.active.get(String(taskId));
        if (!ctx) {
            const info = this.getDownloadStatus(String(taskId));
            if (!info)
                return { ok: false, reason: '任务不存在或已结束' };
            return { ok: true, status: info.status };
        }
        ctx.cancelRequested = true;
        ctx.controller.abort(new Error('用户取消下载'));
        return { ok: true, status: 'cancelled' };
    }
    /** 退出前取消所有进行中的下载并等待 .part 清理完毕 */
    async shutdown() {
        const pending = [];
        for (const ctx of this.active.values()) {
            ctx.cancelRequested = true;
            ctx.controller.abort(new Error('应用退出'));
            pending.push(ctx.promise);
        }
        await Promise.all(pending);
    }
    inactiveDownloadParts() {
        const directory = node_path_1.default.join(this.getMusicDir(), '.bmfm-downloads');
        if (!node_fs_1.default.existsSync(directory) || !node_fs_1.default.lstatSync(directory).isDirectory())
            return [];
        const active = new Set([...this.active.values()].map((download) => download.partPath.toLowerCase()));
        const entries = [];
        for (const entry of node_fs_1.default.readdirSync(directory, { withFileTypes: true })) {
            if (!entry.isFile() || !/^dl_[a-z0-9]+_[a-f0-9]{10}\.part$/.test(entry.name))
                continue;
            const file = node_path_1.default.join(directory, entry.name);
            if (active.has(file.toLowerCase()))
                continue;
            const stat = node_fs_1.default.lstatSync(file);
            if (stat.isFile())
                entries.push({ file, bytes: stat.size });
        }
        return entries;
    }
    downloadTempUsage() {
        return this.inactiveDownloadParts().reduce((sum, entry) => sum + entry.bytes, 0);
    }
    clearDownloadTemp() {
        for (const { file } of this.inactiveDownloadParts())
            node_fs_1.default.unlinkSync(file);
        return this.downloadTempUsage();
    }
}
exports.LibraryService = LibraryService;
