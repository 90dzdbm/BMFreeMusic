"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LibraryBackups = void 0;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const node_crypto_1 = require("node:crypto");
const state_1 = require("./state");
const maxBytes = 32 * 1024 * 1024;
const backupId = /^(?:daily-\d{4}-\d{2}-\d{2}|(?:manual|restore)-\d+-[a-f0-9-]{36})\.json$/;
const privateField = /^(accounts?|cookies?|auth(orization)?|password|credentials|secret|(?:access|refresh)?token|pairing|preresolved|bloburl|downloadtasks|_sync)$/i;
function clean(value) {
    if (Array.isArray(value))
        return value.map(clean);
    if (value !== null && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).filter(([key]) => !privateField.test(key))
            .map(([key, nested]) => [key, clean(nested)]));
    }
    return value;
}
class LibraryBackups {
    directory;
    stateService;
    version;
    constructor(stateService, version) {
        this.stateService = stateService;
        this.version = version;
        this.directory = node_path_1.default.join(stateService.dataDir, 'library-backups');
    }
    async create(kind) {
        if (kind !== 'daily' && kind !== 'manual' && kind !== 'restore') {
            throw new Error('未知备份类型。');
        }
        await this.stateService.flush();
        const now = new Date();
        const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
        const id = kind === 'daily' ? `daily-${day}.json` : `${kind}-${now.getTime()}-${(0, node_crypto_1.randomUUID)()}.json`;
        if (kind === 'daily') {
            const previous = this.readRaw(id);
            if (previous && previous.backupSchemaVersion !== undefined && previous.backupSchemaVersion !== 1) {
                throw new Error('当天的备份使用了当前应用不支持的格式。');
            }
            if (this.validDocument(previous))
                return id;
        }
        const { state } = this.stateService.loadState();
        if (!state)
            throw new Error('当前曲库尚未保存。');
        const document = {
            backupSchemaVersion: 1, appVersion: this.version, createdAt: now.getTime(),
            state: clean(state),
        };
        const json = JSON.stringify(document);
        if (Buffer.byteLength(json) > maxBytes)
            throw new Error('备份文件超过大小上限。');
        (0, state_1.atomicWriteFileSync)(node_path_1.default.join(this.directory, id), json);
        const limit = kind === 'daily' ? 7 : kind === 'restore' ? 5 : null;
        if (limit) {
            for (const entry of this.list().filter((backup) => backup.kind === kind).slice(limit)) {
                try {
                    node_fs_1.default.unlinkSync(node_path_1.default.join(this.directory, entry.id));
                }
                catch { /* retained for the next rotation */ }
            }
        }
        return id;
    }
    read(id) {
        const doc = this.readRaw(id);
        return this.validDocument(doc) ? doc : null;
    }
    validDocument(doc) {
        return doc?.backupSchemaVersion === 1 && Number.isFinite(doc.createdAt)
            && !!doc.state && typeof doc.state === 'object' && !Array.isArray(doc.state);
    }
    readRaw(id) {
        if (typeof id !== 'string' || !backupId.test(id))
            return null;
        try {
            const filename = node_path_1.default.join(this.directory, id);
            const stat = node_fs_1.default.lstatSync(filename);
            if (!stat.isFile() || stat.size > maxBytes)
                return null;
            return JSON.parse(node_fs_1.default.readFileSync(filename, 'utf8'));
        }
        catch {
            return null;
        }
    }
    list() {
        if (!node_fs_1.default.existsSync(this.directory))
            return [];
        return node_fs_1.default.readdirSync(this.directory).flatMap((id) => {
            const doc = this.read(id);
            return doc ? [{
                    id, createdAt: doc.createdAt, version: doc.appVersion,
                    size: Buffer.byteLength(JSON.stringify(doc)), kind: id.slice(0, id.indexOf('-')),
                }] : [];
        }).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
    }
}
exports.LibraryBackups = LibraryBackups;
