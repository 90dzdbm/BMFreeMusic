export const WINDOWS_VERSION = '3.0.0';
export const WINDOWS_PACKAGE_VERSION = WINDOWS_VERSION;
export const WINDOWS_SCHEME = 'bmfm';
export const APP_ORIGIN = 'bmfm://app';
export const DESKTOP_ENTRY_URL = 'bmfm://app/index.html';
export const STORAGE_HOOK_MARKER = 'desktop';

export interface DesktopCapabilities {
  platform: 'windows';
  version: string;
  deskLyrics: true;
  aggregator: false;
  nativeLogin: false;
  nativeApkUpdate: false;
  windowsUpdateManual: true;
  localFileIds: true;
  desktopDownloads: true;
  tray: true;
  mediaSession: true;
  backupRollback: true;
}

export const DESKTOP_CAPABILITIES: DesktopCapabilities = {
  platform: 'windows',
  version: WINDOWS_VERSION,
  deskLyrics: true,
  aggregator: false,
  nativeLogin: false,
  nativeApkUpdate: false,
  windowsUpdateManual: true,
  localFileIds: true,
  desktopDownloads: true,
  tray: true,
  mediaSession: true,
  backupRollback: true,
};

export interface FileRecord {
  fileId: string;
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  addedAt: number;
}

export interface PublicFileInfo {
  fileId: string;
  name: string;
  size: number;
  missing?: boolean;
}

export type DownloadStatusValue = 'submitted' | 'running' | 'completed' | 'cancelled' | 'failed';

export interface DownloadMeta {
  key?: string;
  id?: string | number;
  source?: string;
  name?: string;
  artist?: string;
  album?: string;
  duration?: number;
  cover?: string;
  [key: string]: unknown;
}

export interface DownloadRequest {
  url: string;
  referer?: string;
  cookie?: string;
  filename: string;
  meta?: DownloadMeta;
}

export interface DownloadTaskInfo {
  id: string;
  taskId: string;
  status: DownloadStatusValue;
  received: number;
  total: number;
  file: string;
  fileId?: string;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  meta?: DownloadMeta;
}

export interface DownloadRegistryItem {
  downloadId: string;
  fileId: string;
  file: string;
  path: string;
  savedAt: number;
  size: number;
  key?: string;
  name?: string;
  artist?: string;
  album?: string;
  duration?: number;
  cover?: string;
}

export interface Preferences {
  musicDir?: string;
  closeBehavior?: 'ask' | 'tray' | 'exit';
  closePromptShown?: boolean;
}

export interface SaveStatePayload {
  schema: 1;
  revision: number;
  seq: number;
  clientId: string;
  state: Record<string, unknown>;
}

export interface StateFileDocument {
  schema: 1;
  revision: number;
  seq: number;
  clientId: string;
  savedAt: number;
  state: Record<string, unknown>;
}

export interface StateSnapshot {
  state: Record<string, unknown> | null;
  accounts: Record<string, unknown>;
  revision: number;
  seq: number;
  savedAt: number;
  recoveredFrom?: string;
  storage?: 'sqlite' | 'read-only';
}
