import { readLocalState } from './legacy.js';

export function openAndroidLibrary(bridge) {
  let revision = 0;
  return {
    read() {
      const response = JSON.parse(bridge.loadLibrary());
      revision = Number(response.state?._savedAt) || 0;
      return response.state;
    },
    legacyCopies() {
      const copies = JSON.parse(bridge.loadLegacyLibraryCopies());
      const local = readLocalState();
      if (local) copies.push({ id: 'webview', savedAt: Number(local._savedAt) || 0, state: local });
      return copies.sort((a, b) => Number(b.savedAt) - Number(a.savedAt));
    },
    migrate(state, copies) {
      return bridge.migrateLibrary(JSON.stringify(state), JSON.stringify(copies));
    },
    save(state) {
      const saved = bridge.saveLibrary(JSON.stringify(state), String(revision));
      if (!saved) throw new Error('SQLite save was rejected');
      revision = state._savedAt;
    },
    protectionCopies() {
      return JSON.parse(bridge.migratedLibraryCopies());
    },
    createBackup(reason) {
      const id = bridge.createLibraryBackup(reason);
      if (!id) throw new Error('备份写入失败，请检查可用空间。');
      return id;
    },
    listBackups() {
      return JSON.parse(bridge.listLibraryBackups());
    },
    readBackup(id) {
      const raw = bridge.readLibraryBackup(id);
      if (!raw) throw new Error('找不到可读取的备份。');
      return JSON.parse(raw);
    },
    async readCheckpoint() {
      const raw = bridge.readLibraryCheckpoint();
      return raw ? JSON.parse(raw) : undefined;
    },
    async saveCheckpoint(value) {
      if (!bridge.writeLibraryCheckpoint(JSON.stringify(value))) throw new Error('SQLite checkpoint save was rejected');
    },
  };
}
