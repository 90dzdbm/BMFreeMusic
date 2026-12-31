import fs from 'node:fs';
import path from 'node:path';
import type { StateFileDocument, StateSnapshot } from '../types';
import { SQLiteLibrary, initSQLiteRuntime, withoutPrivateFields } from './sqlite-library';

const MAX_STATE_BYTES = 32 * 1024 * 1024;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function atomicWriteFileSync(filePath: string, data: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.tmp-${path.basename(filePath)}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  );
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'w', 0o600);
    fs.writeSync(fd, data, 0, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch {
      /* 部分文件系统不支持 fsync，忽略 */
    }
    fs.closeSync(fd);
    fd = null;

    // 落盘前确认临时文件可完整解析，半写内容绝不替换正式文件
    JSON.parse(fs.readFileSync(tmpPath, 'utf8'));

    let renamed = false;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4 && !renamed; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        renamed = true;
      } catch (e) {
        lastErr = e;
        const end = Date.now() + (attempt + 1) * 20;
        while (Date.now() < end) {
          /* 极短的同步退避重试（Windows 杀软/索引短暂占用） */
        }
      }
    }
    if (!renamed) throw lastErr || new Error('原子替换文件失败');
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* noop */
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* noop */
    }
  }
}

export interface SaveStateInput {
  schema: 1;
  baseRevision: number;
  seq: number;
  clientId: string;
  state: Record<string, unknown>;
}

export interface SaveResult {
  ok: boolean;
  stale?: boolean;
  conflict?: boolean;
  revision: number;
  seq?: number;
  savedAt?: number;
  reason?: string;
}

export class StateService {
  readonly dataDir: string;
  readonly statePath: string;
  readonly lastGoodPath: string;
  readonly accountsPath: string;
  readonly rollbackDir: string;
  readonly libraryPath: string;

  private revision = 0;
  private readonly clientSeq = new Map<string, number>();
  private chain: Promise<unknown> = Promise.resolve();
  private database: SQLiteLibrary | null = null;
  private databaseUnavailable = false;
  private recoveredFrom: string | undefined;

  constructor(userDataDir: string, runtime?: Awaited<ReturnType<typeof initSQLiteRuntime>> | null) {
    this.dataDir = path.join(userDataDir, 'data');
    this.statePath = path.join(this.dataDir, 'state.json');
    this.lastGoodPath = path.join(this.dataDir, 'state.last-good.json');
    this.accountsPath = path.join(this.dataDir, 'accounts.json');
    this.rollbackDir = path.join(this.dataDir, 'rollback');
    this.libraryPath = path.join(this.dataDir, 'library.sqlite');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.databaseUnavailable = runtime === null;
    if (runtime) {
      try {
        const existed = fs.existsSync(this.libraryPath);
        const database = new SQLiteLibrary(runtime, this.libraryPath);
        const saved = database.read();
        if (existed && !saved) throw new Error('现有数据库缺少有效曲库记录');
        if (!saved) {
          const legacy = this.readLegacyCopies();
          if (legacy.length) {
            const primary = legacy[0];
            database.write(primary.document, { ...primary.inlineAccounts, ...this.readAccounts() }, legacy.map(({ id, document }) => ({
              id, savedAt: document.savedAt, state: document.state,
            })));
            if (primary.id === 'state.last-good.json') this.recoveredFrom = primary.id;
          } else if ([this.statePath, this.lastGoodPath, this.accountsPath].some((file) => fs.existsSync(file))) {
            throw new Error('旧曲库未找到可迁移的有效状态');
          }
        }
        this.database = database;
      } catch (error) {
        this.databaseUnavailable = true;
        console.warn('[state] Windows 曲库只读', error instanceof Error ? error.message : String(error));
      }
    }
    this.loadState();
  }

  get storagePath(): string {
    return this.database ? this.libraryPath : this.statePath;
  }

  migrationCopies() {
    return this.database?.recoveryCopies() ?? [];
  }

  private readLegacyCopies(): Array<{ id: string; document: StateFileDocument; inlineAccounts: Record<string, unknown> }> {
    return [this.statePath, this.lastGoodPath].flatMap((file) => {
      const document = this.readJsonSafe(file);
      return this.isValidStateDoc(document) ? [{
        id: path.basename(file),
        inlineAccounts: isPlainObject(document.state.accounts) ? document.state.accounts : {},
        document: {
          schema: 1, revision: Number(document.revision), seq: Number(document.seq) || 0,
          savedAt: Number(document.savedAt) || 0, clientId: String(document.clientId || 'legacy'),
          state: (() => {
            const { accounts: _ignored, ...state } = document.state;
            return state;
          })(),
        },
      }] : [];
    });
  }

  private readJsonSafe(filePath: string): Record<string, unknown> | null {
    try {
      if (!fs.existsSync(filePath)) return null;
      const text = fs.readFileSync(filePath, 'utf8');
      if (text.length > MAX_STATE_BYTES + 1024) return null;
      const obj = JSON.parse(text);
      return isPlainObject(obj) ? obj : null;
    } catch {
      return null;
    }
  }

  private isValidStateDoc(doc: Record<string, unknown> | null): doc is StateFileDocument & Record<string, unknown> {
    if (!doc) return false;
    if (!isPlainObject(doc.state)) return false;
    if (!Number.isFinite(Number(doc.revision)) || Number(doc.revision) < 0) return false;
    return true;
  }

  private readAccounts(): Record<string, unknown> {
    const doc = this.readJsonSafe(this.accountsPath);
    if (!doc) return {};
    if (isPlainObject(doc.accounts)) return doc.accounts as Record<string, unknown>;
    return doc;
  }

  loadState(): StateSnapshot {
    if (this.database) {
      const saved = this.database.read();
      if (saved) {
        const { document, accounts } = saved;
        this.revision = document.revision;
        return { state: document.state, accounts, revision: this.revision, seq: document.seq,
          savedAt: document.savedAt, recoveredFrom: this.recoveredFrom, storage: 'sqlite' };
      }
      return { state: null, accounts: {}, revision: 0, seq: 0, savedAt: 0, storage: 'sqlite' };
    }
    const storage = this.databaseUnavailable ? 'read-only' : undefined;
    const primary = this.readJsonSafe(this.statePath);
    if (this.isValidStateDoc(primary)) {
      this.revision = Math.max(this.revision, Number(primary.revision) || 0);
      return {
        state: primary.state as Record<string, unknown>,
        accounts: this.readAccounts(),
        revision: this.revision,
        seq: Number(primary.seq ?? 0),
        savedAt: Number(primary.savedAt) || 0,
        storage,
      };
    }

    const backup = this.readJsonSafe(this.lastGoodPath);
    if (this.isValidStateDoc(backup)) {
      this.revision = Math.max(this.revision, Number(backup.revision) || 0);
      return {
        state: backup.state as Record<string, unknown>,
        accounts: this.readAccounts(),
        revision: this.revision,
        seq: Number(backup.seq ?? 0),
        savedAt: Number(backup.savedAt) || 0,
        recoveredFrom: 'state.last-good.json',
        storage,
      };
    }

    return { state: null, accounts: {}, revision: this.revision, seq: 0, savedAt: 0, storage };
  }

  /** 串行排队写：严格按调用顺序执行，单次失败不阻断后续写入 */
  saveState(payload: SaveStateInput): Promise<SaveResult> {
    const task = this.chain
      .catch(() => undefined)
      .then(() => this.writeOnce(payload));
    this.chain = task.catch(() => undefined);
    return task;
  }

  private writeOnce(payload: SaveStateInput): SaveResult {
    if (this.databaseUnavailable) {
      return { ok: false, revision: this.revision, reason: '数据库未能打开，旧曲库已保留。请检查空间和数据目录后重启，或先导出备份。' };
    }
    if (!payload || payload.schema !== 1 || !isPlainObject(payload.state)) {
      return { ok: false, revision: this.revision, reason: '非法的保存负载' };
    }
    const seq = Number(payload.seq);
    const baseRevision = Number(payload.baseRevision);
    const cid = String(payload.clientId || 'default').slice(0, 64);
    if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isFinite(baseRevision) || baseRevision < 0) {
      return { ok: false, revision: this.revision, reason: '非法的版本号' };
    }

    const lastSeqForClient = this.clientSeq.get(cid) ?? -1;
    if (this.database && (baseRevision !== this.revision || seq <= lastSeqForClient)) {
      return { ok: false, stale: true, conflict: true, revision: this.revision, reason: '曲库在其他会话中已更新，请导出未保存的数据或重启后重新编辑。' };
    }
    if (seq <= lastSeqForClient) {
      return { ok: false, stale: true, revision: this.revision, reason: '拒绝过期写入（序号未递增）' };
    }
    // 新会话（如新打开的页面）必须从最新文件基线发起写入，防止旧页面覆盖新数据
    if (lastSeqForClient === -1 && baseRevision < this.revision) {
      return { ok: false, stale: true, revision: this.revision, reason: '拒绝旧会话覆盖新状态' };
    }

    const serialized = JSON.stringify(payload.state);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) {
      return { ok: false, revision: this.revision, reason: '状态数据过大' };
    }
    const stateObj = JSON.parse(serialized) as Record<string, unknown>;
    const { accounts, ...restState } = stateObj;
    const nextRev = this.revision + 1;
    const savedAt = Date.now();
    const doc: StateFileDocument = { schema: 1, revision: nextRev, seq, clientId: cid, savedAt, state: restState };

    if (this.database) {
      try {
        this.database.write(doc, isPlainObject(accounts) ? accounts : (this.database.read()?.accounts ?? {}));
      } catch (error) {
        console.warn('[state] Windows 曲库保存失败', error instanceof Error ? error.message : String(error));
        return { ok: false, revision: this.revision, reason: '数据库保存失败。原有曲库已保留，请检查可用空间后重试。' };
      }
      this.revision = nextRev;
      this.clientSeq.set(cid, seq);
      return { ok: true, revision: this.revision, seq, savedAt };
    }

    // 写入前把上一份已验证良好的 state.json 存为 state.last-good.json
    const prevPrimary = this.readJsonSafe(this.statePath);
    if (this.isValidStateDoc(prevPrimary)) {
      try {
        atomicWriteFileSync(this.lastGoodPath, JSON.stringify(prevPrimary));
      } catch {
        /* 快照失败不阻断主写入 */
      }
    }

    atomicWriteFileSync(this.statePath, JSON.stringify(doc));

    if (isPlainObject(accounts)) {
      atomicWriteFileSync(this.accountsPath, JSON.stringify({ version: 1, updatedAt: savedAt, accounts }));
    }

    this.revision = nextRev;
    this.clientSeq.set(cid, seq);
    return { ok: true, revision: this.revision, seq, savedAt };
  }

  flush(): Promise<unknown> {
    return this.chain.catch(() => undefined);
  }

  /** 导入前创建回滚快照（覆盖 latest-import-backup 并归档最近 5 份） */
  createRollbackSnapshot(reason = 'pre-import'): { ok: boolean; id: string; createdAt: number } {
    const snap = this.loadState();
    const createdAt = Date.now();
    const id = `rb_${createdAt.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const record = { id, reason, createdAt, snapshot: withoutPrivateFields(snap) };
    fs.mkdirSync(this.rollbackDir, { recursive: true });
    atomicWriteFileSync(path.join(this.rollbackDir, 'latest-import-backup.json'), JSON.stringify(record));
    atomicWriteFileSync(path.join(this.rollbackDir, `${id}.json`), JSON.stringify(record));

    try {
      const files = fs
        .readdirSync(this.rollbackDir)
        .filter((n) => n.startsWith('rb_') && n.endsWith('.json'))
        .sort()
        .reverse();
      for (const stale of files.slice(5)) {
        fs.unlinkSync(path.join(this.rollbackDir, stale));
      }
    } catch {
      /* noop */
    }
    return { ok: true, id, createdAt };
  }

  /** 回滚到最近一次导入前快照 */
  rollbackLastImport(): { ok: boolean; snapshot?: StateSnapshot; reason?: string } {
    const backupFile = path.join(this.rollbackDir, 'latest-import-backup.json');
    const rec = this.readJsonSafe(backupFile);
    const snap = rec && isPlainObject(rec.snapshot) ? (rec.snapshot as unknown as StateSnapshot) : null;
    if (!snap || !isPlainObject(snap.state)) {
      return { ok: false, reason: '还没有可回滚的导入快照' };
    }
    const merged = { ...snap.state, accounts: this.loadState().accounts };
    const res = this.writeOnce({
      schema: 1,
      baseRevision: this.revision,
      seq: Math.max(...Array.from(this.clientSeq.values()), 0) + 1,
      clientId: `rollback_${Date.now().toString(36)}`,
      state: merged,
    });
    if (!res.ok) return { ok: false, reason: res.reason || '回滚写入失败' };
    return { ok: true, snapshot: this.loadState() };
  }
}
