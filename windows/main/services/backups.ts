import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteFileSync, StateService } from './state';

const maxBytes = 32 * 1024 * 1024;
const backupId = /^(?:daily-\d{4}-\d{2}-\d{2}|(?:manual|restore)-\d+-[a-f0-9-]{36})\.json$/;
const privateField = /^(accounts?|cookies?|auth(orization)?|password|credentials|secret|(?:access|refresh)?token|pairing|preresolved|bloburl|downloadtasks|_sync)$/i;
type BackupKind = 'daily' | 'manual' | 'restore';

interface BackupDocument {
  backupSchemaVersion: 1;
  createdAt: number;
  appVersion: string;
  state: Record<string, unknown>;
}

function clean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clean);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !privateField.test(key))
      .map(([key, nested]) => [key, clean(nested)]));
  }
  return value;
}

export class LibraryBackups {
  private readonly directory: string;
  private readonly stateService: StateService;
  private readonly version: string;

  constructor(stateService: StateService, version: string) {
    this.stateService = stateService;
    this.version = version;
    this.directory = path.join(stateService.dataDir, 'library-backups');
  }

  async create(kind: unknown): Promise<string> {
    if (kind !== 'daily' && kind !== 'manual' && kind !== 'restore') {
      throw new Error('未知备份类型。');
    }
    await this.stateService.flush();
    const now = new Date();
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
    const id = kind === 'daily' ? `daily-${day}.json` : `${kind}-${now.getTime()}-${randomUUID()}.json`;
    if (kind === 'daily') {
      const previous = this.readRaw(id);
      if (previous && previous.backupSchemaVersion !== undefined && previous.backupSchemaVersion !== 1) {
        throw new Error('当天的备份使用了当前应用不支持的格式。');
      }
      if (this.validDocument(previous)) return id;
    }
    const { state } = this.stateService.loadState();
    if (!state) throw new Error('当前曲库尚未保存。');
    const document: BackupDocument = {
      backupSchemaVersion: 1, appVersion: this.version, createdAt: now.getTime(),
      state: clean(state) as Record<string, unknown>,
    };
    const json = JSON.stringify(document);
    if (Buffer.byteLength(json) > maxBytes) throw new Error('备份文件超过大小上限。');
    atomicWriteFileSync(path.join(this.directory, id), json);
    const limit = kind === 'daily' ? 7 : kind === 'restore' ? 5 : null;
    if (limit) {
      for (const entry of this.list().filter((backup) => backup.kind === kind).slice(limit)) {
        try { fs.unlinkSync(path.join(this.directory, entry.id)); } catch { /* retained for the next rotation */ }
      }
    }
    return id;
  }

  read(id: unknown): BackupDocument | null {
    const doc = this.readRaw(id);
    return this.validDocument(doc) ? doc : null;
  }

  private validDocument(doc: Partial<BackupDocument> | null): doc is BackupDocument {
    return doc?.backupSchemaVersion === 1 && Number.isFinite(doc.createdAt)
      && !!doc.state && typeof doc.state === 'object' && !Array.isArray(doc.state);
  }

  private readRaw(id: unknown): Partial<BackupDocument> | null {
    if (typeof id !== 'string' || !backupId.test(id)) return null;
    try {
      const filename = path.join(this.directory, id);
      const stat = fs.lstatSync(filename);
      if (!stat.isFile() || stat.size > maxBytes) return null;
      return JSON.parse(fs.readFileSync(filename, 'utf8')) as Partial<BackupDocument> | null;
    } catch {
      return null;
    }
  }

  list() {
    if (!fs.existsSync(this.directory)) return [];
    return fs.readdirSync(this.directory).flatMap((id) => {
      const doc = this.read(id);
      return doc ? [{
        id, createdAt: doc.createdAt, version: doc.appVersion,
        size: Buffer.byteLength(JSON.stringify(doc)), kind: id.slice(0, id.indexOf('-')) as BackupKind,
      }] : [];
    }).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
  }
}
