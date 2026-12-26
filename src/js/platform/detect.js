/**
 * detect.js — 轻量平台判定（零依赖，供 store / sources / settings / update 等共用）
 * Windows 桌面由 preload 注入 window.bmfmDesktop 且 HTML 带 data-platform="windows"。
 */
export const WINDOWS_VERSION_LABEL = '0.1.0-preview.3';

/** Windows 预览版未接入 /api/aggr/*，隐藏第三方聚合站（歌曲宝/下歌宝/歌曲海） */
export const WIN_UNSUPPORTED_SOURCE_KEYS = ['gequbao', 'xiagebao', 'gequhai'];

export function getPlatform() {
  try {
    if (document.documentElement?.dataset?.platform === 'windows' || window.bmfmDesktop) return 'windows';
  } catch { /* noop */ }
  try {
    if (window.BMFMAndroid) return 'android';
  } catch { /* noop */ }
  return 'web';
}

export function isWindowsDesktop() {
  return getPlatform() === 'windows';
}

export function isAndroid() {
  return getPlatform() === 'android';
}
