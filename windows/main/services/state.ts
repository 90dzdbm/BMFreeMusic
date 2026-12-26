import fs from 'node:fs';
import path from 'node:path';
import type { StateFileDocument, StateSnapshot } from '../types';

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

  private revision = 0;
  private readonly clientSeq = new Map<string, number>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(userDataDir: string) {
    this.dataDir = path.join(userDataDir, 'data');
    this.statePath = path.join(this.dataDir, 'state.json');
    this.lastGoodPath = path.join(this.dataDir, 'state.last-good.json');
    this.accountsPath = path.join(this.dataDir, 'accounts.json');
    this.rollbackDir = path.join(this.dataDir, 'rollback');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.loadState();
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
    const primary = this.readJsonSafe(this.statePath);
    if (this.isValidStateDoc(primary)) {
      this.revision = Math.max(this.revision, Number(primary.revision) || 0);
      return {
        state: primary.state as Record<string, unknown>,
        accounts: this.readAccounts(),
        revision: this.revision,
        seq: Number(primary.seq ?? 0),
        savedAt: Number(primary.savedAt) || 0,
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
      };
    }

    return { state: null, accounts: {}, revision: this.revision, seq: 0, savedAt: 0 };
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

    // 写入前把上一份已验证良好的 state.json 存为 state.last-good.json
    const prevPrimary = this.readJsonSafe(this.statePath);
    if (this.isValidStateDoc(prevPrimary)) {
      try {
        atomicWriteFileSync(this.lastGoodPath, JSON.stringify(prevPrimary));
      } catch {
        /* 快照失败不阻断主写入 */
      }
    }

    const nextRev = this.revision + 1;
    const savedAt = Date.now();
    const doc: StateFileDocument = {
      schema: 1,
      revision: nextRev,
      seq,
      clientId: cid,
      savedAt,
      state: restState,
    };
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
    const record = { id, reason, createdAt, snapshot: snap };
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
    const merged = { ...snap.state, accounts: isPlainObject(snap.accounts) ? snap.accounts : {} };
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
