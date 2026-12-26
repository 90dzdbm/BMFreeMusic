"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DESKTOP_CAPABILITIES = exports.STORAGE_HOOK_MARKER = exports.DESKTOP_ENTRY_URL = exports.APP_ORIGIN = exports.WINDOWS_SCHEME = exports.WINDOWS_PACKAGE_VERSION = exports.WINDOWS_VERSION = void 0;
exports.WINDOWS_VERSION = '2.1.2';
exports.WINDOWS_PACKAGE_VERSION = exports.WINDOWS_VERSION;
exports.WINDOWS_SCHEME = 'bmfm';
exports.APP_ORIGIN = 'bmfm://app';
exports.DESKTOP_ENTRY_URL = 'bmfm://app/index.html';
exports.STORAGE_HOOK_MARKER = 'desktop';
exports.DESKTOP_CAPABILITIES = {
    platform: 'windows',
    version: exports.WINDOWS_VERSION,
    deskLyrics: false,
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
