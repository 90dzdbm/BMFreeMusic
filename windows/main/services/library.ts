import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { Readable } from 'node:stream';
import type {
  DownloadRegistryItem,
  DownloadRequest,
  DownloadTaskInfo,
  FileRecord,
  Preferences,
  PublicFileInfo,
} from '../types';
import { atomicWriteFileSync } from './state';

export const DOWNLOAD_TEMP_FILE_LIMIT = 1024 * 1024 * 1024;

export const AUDIO_EXTS = new Set(['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.oga', '.opus', '.ape', '.wma']);

export interface LocalDescribeOk {
  ok: true;
  filePath: string;
  size: number;
  mtimeMs: number;
  fileId?: string;
}

export interface LocalDescribeFail {
  ok: false;
  status: 400 | 404 | 410;
  code: string;
  message: string;
}

export type LocalDescribeResult = LocalDescribeOk | LocalDescribeFail;

export type StreamFetchFn = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<Response>;

export interface LibraryOptions {
  defaultMusicDir?: string;
  streamFetch?: StreamFetchFn;
  onStatusChange?: (info: DownloadTaskInfo) => void;
}

interface ActiveDownload {
  controller: AbortController;
  cancelRequested: boolean;
  destPath: string;
  partPath: string;
  promise: Promise<void>;
  info: DownloadTaskInfo;
}

export function sanitizeAudioFilename(raw: string): string {
  let name = String(raw || 'audio')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 120)
    .trim();
  if (!name) name = 'audio';
  if (!path.extname(name)) name += '.mp3';
  if (!AUDIO_EXTS.has(path.extname(name).toLowerCase())) name += '.mp3';
  return name;
}

export function isPureAudioFilename(f: unknown): f is string {
  if (typeof f !== 'string' || !f || f.length > 255) return false;
  if (/[\u0000-\u001f/\\]/.test(f) || f.includes('..')) return false;
  if (f !== path.basename(f)) return false;
  return AUDIO_EXTS.has(path.extname(f).toLowerCase());
}

export function fileIdForResolvedPath(realPath: string): string {
  const norm = process.platform === 'win32' ? path.resolve(realPath).toLowerCase() : path.resolve(realPath);
  return 'f_' + crypto.createHash('sha256').update(norm).digest('hex').slice(0, 24);
}

function writeStreamChunk(stream: fs.WriteStream, chunk: Uint8Array): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onFinishError = (err: Error) => {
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
    } else {
      stream.once('drain', onDrain);
    }
  });
}

export class LibraryService {
  readonly dataDir: string;
  readonly filesPath: string;
  readonly prefsPath: string;
  readonly downloadsRegistryPath: string;

  private files = new Map<string, FileRecord>();
  private prefs: Preferences = {};
  private downloadsRegistry: DownloadRegistryItem[] = [];
  private active = new Map<string, ActiveDownload>();
  private taskHistory = new Map<string, DownloadTaskInfo>();
  private reservedPaths = new Set<string>();
  private streamFetch?: StreamFetchFn;
  private onStatusChange?: (info: DownloadTaskInfo) => void;
  private defaultMusicDir: string;

  constructor(userDataDir: string, options: LibraryOptions = {}) {
    this.dataDir = path.join(userDataDir, 'data');
    this.filesPath = path.join(this.dataDir, 'files.json');
    this.prefsPath = path.join(this.dataDir, 'preferences.json');
    this.downloadsRegistryPath = path.join(this.dataDir, 'downloads.json');
    this.defaultMusicDir =
      options.defaultMusicDir || path.join(os.homedir(), 'Music', 'BMFreeMusic');
    this.streamFetch = options.streamFetch;
    this.onStatusChange = options.onStatusChange;
    fs.mkdirSync(this.dataDir, { recursive: true });

    this.loadJsonFiles();
  }

  setStreamFetch(fn: StreamFetchFn): void {
    this.streamFetch = fn;
  }

  setOnStatusChange(fn: ((info: DownloadTaskInfo) => void) | undefined): void {
    this.onStatusChange = fn;
  }

  private readJson(filePath: string, fallback: unknown): unknown {
    try {
      if (!fs.existsSync(filePath)) return fallback;
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return fallback;
    }
  }

  private loadJsonFiles(): void {
    const rawFiles = this.readJson(this.filesPath, { files: {} }) as { files?: Record<string, FileRecord> };
    if (rawFiles && typeof rawFiles === 'object' && rawFiles.files && typeof rawFiles.files === 'object') {
      for (const [k, rec] of Object.entries(rawFiles.files)) {
        if (rec && typeof rec.path === 'string' && typeof rec.fileId === 'string') {
          this.files.set(k, rec);
        }
      }
    }
    const rawPrefs = this.readJson(this.prefsPath, {}) as Preferences;
    if (rawPrefs && typeof rawPrefs === 'object' && !Array.isArray(rawPrefs)) {
      this.prefs = {
        musicDir: typeof rawPrefs.musicDir === 'string' ? rawPrefs.musicDir : undefined,
        closeBehavior: ['ask', 'tray', 'exit'].includes(String(rawPrefs.closeBehavior))
          ? (rawPrefs.closeBehavior as Preferences['closeBehavior'])
          : undefined,
        closePromptShown: Boolean(rawPrefs.closePromptShown),
      };
    }
    const rawDl = this.readJson(this.downloadsRegistryPath, { items: [] }) as { items?: DownloadRegistryItem[] };
    if (rawDl && Array.isArray(rawDl.items)) {
      this.downloadsRegistry = rawDl.items.filter((d) => d && typeof d.fileId === 'string' && typeof d.path === 'string');
    }
  }

  private saveFiles(): void {
    const obj: Record<string, FileRecord> = {};
    for (const [k, v] of this.files) obj[k] = v;
    atomicWriteFileSync(this.filesPath, JSON.stringify({ version: 1, files: obj }));
  }

  getPreferences(): Preferences {
    return { ...this.prefs };
  }

  setPreferences(patch: Partial<Preferences>): Preferences {
    this.prefs = { ...this.prefs, ...patch };
    atomicWriteFileSync(this.prefsPath, JSON.stringify(this.prefs, null, 2));
    return this.getPreferences();
  }

  getMusicDir(): string {
    const candidate = this.prefs.musicDir || this.defaultMusicDir;
    try {
      fs.mkdirSync(candidate, { recursive: true });
      return candidate;
    } catch {
      const fallback = path.join(this.dataDir, '..', 'Downloads');
      fs.mkdirSync(fallback, { recursive: true });
      return path.resolve(fallback);
    }
  }

  setMusicDir(dir: string): string {
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || dir.includes('\u0000')) {
      throw new Error('下载目录必须是有效的绝对路径');
    }
    const resolved = path.resolve(dir);
    fs.mkdirSync(resolved, { recursive: true });
    if (!fs.statSync(resolved).isDirectory()) throw new Error('所选路径不是文件夹');
    this.setPreferences({ musicDir: resolved });
    return resolved;
  }

  /** 注册本地音频绝对路径 → 稳定 fileId（同名不同目录各自独立，绝不串歌） */
  registerPaths(paths: unknown): PublicFileInfo[] {
    if (!Array.isArray(paths)) return [];
    const out: PublicFileInfo[] = [];
    let changed = false;
    for (const item of paths.slice(0, 200)) {
      if (typeof item !== 'string' || !item || item.includes('\u0000') || !path.isAbsolute(item)) continue;
      const abs = path.resolve(item);
      const ext = path.extname(abs).toLowerCase();
      if (!AUDIO_EXTS.has(ext)) continue;
      try {
        const real = fs.realpathSync(abs);
        const st = fs.statSync(real);
        if (!st.isFile() || st.size <= 0) continue;
        const fileId = fileIdForResolvedPath(real);
        const existing = this.files.get(fileId);
        const rec: FileRecord = {
          fileId,
          path: real,
          name: path.basename(real),
          size: st.size,
          mtimeMs: st.mtimeMs,
          addedAt: existing?.addedAt || Date.now(),
        };
        this.files.set(fileId, rec);
        changed = true;
        out.push({ fileId, name: rec.name, size: rec.size });
      } catch {
        // 文件不存在/无权限/非音频：跳过，不报错中断整批
      }
    }
    if (changed) this.saveFiles();
    return out;
  }

  /** 重新定位：保持原 fileId 不变，只更新磁盘路径映射，歌单/喜欢里的引用无需改动 */
  relocateFile(fileId: string, newPath: unknown): { ok: boolean; file?: PublicFileInfo; reason?: string } {
    const rec = this.files.get(String(fileId));
    if (!rec) return { ok: false, reason: '未找到该文件记录' };
    if (typeof newPath !== 'string' || !path.isAbsolute(newPath) || newPath.includes('\u0000')) {
      return { ok: false, reason: '无效的文件路径' };
    }
    const abs = path.resolve(newPath);
    if (!AUDIO_EXTS.has(path.extname(abs).toLowerCase())) {
      return { ok: false, reason: '请选择音频文件（mp3 / flac / wav / m4a 等）' };
    }
    try {
      const real = fs.realpathSync(abs);
      const st = fs.statSync(real);
      if (!st.isFile() || st.size <= 0) return { ok: false, reason: '文件为空或不可读取' };

      // 如果新路径已被另一个 fileId 登记，先移除旧映射防止两份 id 指向同一文件
      const existingId = fileIdForResolvedPath(real);
      if (existingId !== fileId && this.files.has(existingId)) {
        this.files.delete(existingId);
      }

      this.files.set(fileId, {
        ...rec,
        path: real,
        name: path.basename(real),
        size: st.size,
        mtimeMs: st.mtimeMs,
      });
      // 同步下载登记表中的路径（若属于已下载曲目）
      let dlChanged = false;
      for (const item of this.downloadsRegistry) {
        if (item.fileId === fileId) {
          item.path = real;
          item.file = path.basename(real);
          item.size = st.size;
          dlChanged = true;
        }
      }
      this.saveFiles();
      if (dlChanged) atomicWriteFileSync(this.downloadsRegistryPath, JSON.stringify({ version: 1, items: this.downloadsRegistry }));

      return { ok: true, file: { fileId, name: rec.name === path.basename(real) ? path.basename(real) : path.basename(real), size: st.size } };
    } catch {
      return { ok: false, reason: '新位置的文件不存在或不可读取' };
    }
  }

  validateFileIds(ids: unknown): { existing: Record<string, boolean>; files: PublicFileInfo[] } {
    const list = Array.isArray(ids) ? ids.map(String).slice(0, 10000) : [];
    const existing: Record<string, boolean> = {};
    const files: PublicFileInfo[] = [];
    for (const id of list) {
      const rec = this.files.get(id);
      let ok = false;
      if (rec) {
        try {
          const st = fs.statSync(rec.path);
          ok = st.isFile() && st.size > 0;
          if (ok && st.size !== rec.size) {
            rec.size = st.size;
          }
        } catch {
          ok = false;
        }
      }
      existing[id] = ok;
      if (rec && ok) files.push({ fileId: id, name: rec.name, size: rec.size });
    }
    return { existing, files };
  }

  async localContentId(fileId: string): Promise<string | null> {
    const initial = this.describeLocalFile(fileId, null);
    if (!initial.ok) return null;
    try {
      const hash = crypto.createHash('sha256');
      for await (const chunk of fs.createReadStream(initial.filePath)) hash.update(chunk);
      const current = this.describeLocalFile(fileId, null);
      if (!current.ok || current.filePath !== initial.filePath || current.size !== initial.size
          || current.mtimeMs !== initial.mtimeMs) return null;
      return `sha256:${hash.digest('hex')}`;
    } catch { return null; }
  }

  getFilePathById(id: string): string | null {
    const rec = this.files.get(id);
    return rec ? rec.path : null;
  }

  describeLocalFile(id: string | null, f: string | null): LocalDescribeResult {
    if (id) {
      const idStr = String(id).slice(0, 128);
      const regItem = !this.files.has(idStr) ? this.downloadsRegistry.find((d) => d.downloadId === idStr) : undefined;
      const fileId = regItem ? regItem.fileId : idStr;
      const rec = this.files.get(fileId);
      const filePath = rec?.path || regItem?.path;
      if (!filePath) return { ok: false, status: 404, code: 'not-registered', message: '未登记的本地文件 ID' };
      try {
        const st = fs.statSync(filePath);
        if (!st.isFile() || st.size <= 0) {
          return { ok: false, status: 410, code: 'file-empty', message: '本地文件为空或不可读取' };
        }
        return { ok: true, filePath, size: st.size, mtimeMs: st.mtimeMs, fileId };
      } catch {
        return { ok: false, status: 410, code: 'file-missing', message: '本地文件已被移动或删除，请使用「重新定位」选择新位置' };
      }
    }

    if (f != null) {
      if (!isPureAudioFilename(f)) {
        return { ok: false, status: 400, code: 'bad-filename', message: '只接受不含路径分隔符或 .. 的纯音频文件名' };
      }
      const musicDir = this.getMusicDir();
      const candidate = path.resolve(musicDir, f);
      // 防符号链接逃逸出音乐目录
      try {
        const realDir = fs.realpathSync(musicDir);
        const realFile = fs.realpathSync(candidate);
        const rel = path.relative(realDir, realFile);
        if (rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
          return { ok: false, status: 400, code: 'outside-music-dir', message: '文件不在音乐目录内' };
        }
        const st = fs.statSync(realFile);
        if (!st.isFile()) return { ok: false, status: 404, code: 'not-found', message: '文件不存在' };
        return { ok: true, filePath: realFile, size: st.size, mtimeMs: st.mtimeMs };
      } catch {
        return { ok: false, status: 404, code: 'not-found', message: '音乐目录中未找到该文件' };
      }
    }

    return { ok: false, status: 400, code: 'missing-param', message: '缺少 id 或 f 参数' };
  }

  /** 核对设置里的 downloads 索引：清理已被删除的文件，并为旧记录补上 fileId */
  reconcileDownloads(records: unknown): { valid: Array<Record<string, unknown>>; missing: Array<Record<string, unknown>> } {
    const valid: Array<Record<string, unknown>> = [];
    const missing: Array<Record<string, unknown>> = [];
    const list = Array.isArray(records) ? records : [];
    for (const raw of list) {
      if (!raw || typeof raw !== 'object') continue;
      const d = raw as Record<string, unknown>;
      let fileId = typeof d.fileId === 'string' ? d.fileId : '';
      let fullPath = fileId ? this.getFilePathById(fileId) : null;
      if (!fullPath && typeof d.file === 'string' && isPureAudioFilename(d.file)) {
        fullPath = path.join(this.getMusicDir(), d.file);
        if (fs.existsSync(fullPath)) {
          const reg = this.registerPaths([fullPath]);
          if (reg[0]) fileId = reg[0].fileId;
        }
      }
      let ok = false;
      if (fullPath) {
        try {
          const st = fs.statSync(fullPath);
          ok = st.isFile() && st.size > 0;
        } catch {
          ok = false;
        }
      }
      if (ok) valid.push({ ...d, fileId: fileId || undefined });
      else missing.push(d);
    }
    return { valid, missing };
  }

  private uniqueDestination(dir: string, filename: string): string {
    const ext = path.extname(filename);
    const stem = filename.slice(0, filename.length - ext.length);
    let candidate = path.join(dir, filename);
    let n = 1;
    while (this.reservedPaths.has(candidate.toLowerCase()) || fs.existsSync(candidate)) {
      candidate = path.join(dir, `${stem} (${n})${ext}`);
      n++;
      if (n > 999) {
        candidate = path.join(dir, `${stem} ${Date.now()}${ext}`);
        break;
      }
    }
    return candidate;
  }

  private notify(info: DownloadTaskInfo): void {
    this.taskHistory.set(info.taskId, { ...info });
    try {
      this.onStatusChange?.({ ...info });
    } catch {
      /* noop */
    }
  }

  /** 立即返回 taskId，后台流式下载，状态可随时查询/取消 */
  startDownload(req: DownloadRequest): { taskId: string } {
    const taskId =
      'dl_' + Date.now().toString(36) + '_' + crypto.randomBytes(5).toString('hex');
    const dir = this.getMusicDir();
    const filename = sanitizeAudioFilename(req.filename || `${req.meta?.artist || ''} - ${req.meta?.name || 'audio'}.mp3`);
    const destPath = this.uniqueDestination(dir, filename);
    const staging = path.join(dir, '.bmfm-downloads');
    fs.mkdirSync(staging, { recursive: true });
    if (!fs.lstatSync(staging).isDirectory()) throw new Error('下载临时目录无效');
    const partPath = path.join(staging, `${taskId}.part`);
    this.reservedPaths.add(destPath.toLowerCase());

    const info: DownloadTaskInfo = {
      id: taskId,
      taskId,
      status: 'submitted',
      received: 0,
      total: 0,
      file: path.basename(destPath),
      startedAt: Date.now(),
      meta: req.meta && typeof req.meta === 'object' ? { ...req.meta } : undefined,
    };
    const controller = new AbortController();
    const ctx: ActiveDownload = {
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

  private pruneHistory(): void {
    const finished = Array.from(this.taskHistory.values()).filter((t) => t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled');
    if (finished.length <= 200) return;
    finished
      .sort((a, b) => (a.finishedAt || a.startedAt) - (b.finishedAt || b.startedAt))
      .slice(0, finished.length - 200)
      .forEach((t) => this.taskHistory.delete(t.taskId));
  }

  private async runDownload(ctx: ActiveDownload, req: DownloadRequest): Promise<void> {
    const { info, partPath, destPath, controller } = ctx;
    const failOrCancel = async (err: unknown) => {
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {
        /* 残留 .part 在下次启动也可清理，不影响曲库 */
      }
      info.status = ctx.cancelRequested || controller.signal.aborted ? 'cancelled' : 'failed';
      info.error =
        info.status === 'cancelled'
          ? undefined
          : (err as Error)?.message || String(err || '下载失败');
      info.finishedAt = Date.now();
      this.notify(info);
    };

    let writer: fs.WriteStream | null = null;
    try {
      if (!this.streamFetch) throw new Error('下载通道未初始化');
      info.status = 'running';
      this.notify(info);

      const headers: Record<string, string> = {};
      if (req.referer) headers.Referer = req.referer;
      if (req.cookie) headers.Cookie = req.cookie;

      const res = await this.streamFetch(req.url, { headers, signal: controller.signal });
      if (!res.ok) {
        try {
          await res.body?.cancel();
        } catch {
          /* noop */
        }
        throw new Error(`上游返回 HTTP ${res.status}`);
      }
      if (!res.body) throw new Error('上游没有返回音频流');

      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html')) {
        try {
          await res.body.cancel();
        } catch {
          /* noop */
        }
        throw new Error('上游返回了网页而非音频内容');
      }

      const total = Number(res.headers.get('content-length') || 0);
      info.total = Number.isFinite(total) && total > 0 ? total : 0;
      if (info.total > DOWNLOAD_TEMP_FILE_LIMIT) {
        await res.body.cancel().catch(() => {});
        throw new Error('单个下载超过 1 GiB 临时文件上限');
      }
      // 若旧 .part 意外残留先清掉（本任务路径已预留，不可能是别的任务在用）
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      writer = fs.createWriteStream(partPath, { flags: 'wx' });
      const writerErrors: Error[] = [];
      writer.on('error', (e) => {
        writerErrors.push(e);
        controller.abort(e);
      });

      const nodeBody = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
      let received = 0;
      let lastNotify = 0;
      for await (const chunk of nodeBody) {
        if (ctx.cancelRequested || controller.signal.aborted) {
          throw new Error('cancelled');
        }
        if (writerErrors.length) throw writerErrors[0];
        const buf = chunk as Uint8Array;
        received += buf.byteLength;
        if (received > DOWNLOAD_TEMP_FILE_LIMIT) {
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

      await new Promise<void>((resolve, reject) => {
        writer!.end((err?: Error | null) => {
          if (err) reject(err);
          else resolve();
        });
        writer!.once('error', reject);
      });
      writer = null;

      if (received <= 0) throw new Error('下载内容为空（0 字节），已丢弃');
      if (info.total > 0 && received !== info.total) {
        throw new Error(`下载不完整（收到 ${received} / 预期 ${info.total} 字节）`);
      }
      const st = fs.statSync(partPath);
      if (st.size <= 0 || st.size !== received) {
        throw new Error('临时文件大小校验未通过，已丢弃');
      }

      // 若目标在下载期间被外部创建，再换一个不冲突的名字
      let finalDest = destPath;
      if (fs.existsSync(finalDest)) {
        finalDest = this.uniqueDestination(path.dirname(destPath), path.basename(destPath));
      }
      fs.renameSync(partPath, finalDest);

      const reg = this.registerPaths([finalDest]);
      const fileId = reg[0]?.fileId || fileIdForResolvedPath(finalDest);

      // 写入主进程下载登记表（独立于界面 settings.downloads，供 /api/local 与文件核对使用）
      const dlItem: DownloadRegistryItem = {
        downloadId: fileId,
        fileId,
        file: path.basename(finalDest),
        path: finalDest,
        savedAt: Date.now(),
        size: st.size,
        key: info.meta?.key,
        name: info.meta?.name || path.basename(finalDest),
        artist: info.meta?.artist,
        album: info.meta?.album,
        duration: info.meta?.duration,
        cover: info.meta?.cover,
      };
      this.downloadsRegistry = this.downloadsRegistry.filter((d) => d.fileId !== fileId);
      this.downloadsRegistry.push(dlItem);
      atomicWriteFileSync(this.downloadsRegistryPath, JSON.stringify({ version: 1, items: this.downloadsRegistry }));

      info.status = 'completed';
      info.file = path.basename(finalDest);
      info.fileId = fileId;
      info.received = received;
      info.total = received;
      info.finishedAt = Date.now();
      this.active.delete(info.taskId);
      this.notify(info);
    } catch (err) {
      if (writer && !writer.closed) {
        const closingWriter = writer;
        await new Promise<void>((resolve) => {
          closingWriter.once('close', resolve);
          closingWriter.destroy();
        });
      }
      await failOrCancel(err);
      this.active.delete(info.taskId);
    }
  }

  getDownloadStatus(taskId: string): DownloadTaskInfo | null {
    const active = this.active.get(taskId);
    if (active) return { ...active.info };
    const hist = this.taskHistory.get(taskId);
    return hist ? { ...hist } : null;
  }

  cancelDownload(taskId: string): { ok: boolean; status?: string; reason?: string } {
    const ctx = this.active.get(String(taskId));
    if (!ctx) {
      const info = this.getDownloadStatus(String(taskId));
      if (!info) return { ok: false, reason: '任务不存在或已结束' };
      return { ok: true, status: info.status };
    }
    ctx.cancelRequested = true;
    ctx.controller.abort(new Error('用户取消下载'));
    return { ok: true, status: 'cancelled' };
  }

  /** 退出前取消所有进行中的下载并等待 .part 清理完毕 */
  async shutdown(): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const ctx of this.active.values()) {
      ctx.cancelRequested = true;
      ctx.controller.abort(new Error('应用退出'));
      pending.push(ctx.promise);
    }
    await Promise.all(pending);
  }

  private inactiveDownloadParts(): { file: string; bytes: number }[] {
    const directory = path.join(this.getMusicDir(), '.bmfm-downloads');
    if (!fs.existsSync(directory) || !fs.lstatSync(directory).isDirectory()) return [];
    const active = new Set([...this.active.values()].map((download) => download.partPath.toLowerCase()));
    const entries: { file: string; bytes: number }[] = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !/^dl_[a-z0-9]+_[a-f0-9]{10}\.part$/.test(entry.name)) continue;
      const file = path.join(directory, entry.name);
      if (active.has(file.toLowerCase())) continue;
      const stat = fs.lstatSync(file);
      if (stat.isFile()) entries.push({ file, bytes: stat.size });
    }
    return entries;
  }

  downloadTempUsage(): number {
    return this.inactiveDownloadParts().reduce((sum, entry) => sum + entry.bytes, 0);
  }

  clearDownloadTemp(): number {
    for (const { file } of this.inactiveDownloadParts()) fs.unlinkSync(file);
    return this.downloadTempUsage();
  }
}
