import { webDavTransport } from './webdav.js';
import { createSyncController } from '../core/sync/controller.js';
import { store } from '../core/store.js';

let controller;

function onWifi() {
  try {
    return globalThis.window?.BMFMAndroid?.isOnWifi?.() === true ||
      globalThis.navigator?.connection?.type === 'wifi';
  } catch { return false; }
}

export function syncService() {
  if (!controller) {
    const transport = webDavTransport();
    if (!transport) return null;
    controller = createSyncController(store, transport, { wifi: onWifi });
    globalThis.window.addEventListener('online', () => controller.schedule(2000));
    globalThis.document.addEventListener('visibilitychange', () => {
      if (!globalThis.document.hidden) controller.schedule(2000);
    });
    globalThis.navigator?.connection?.addEventListener?.('change', () => controller.schedule(2000));
    controller.schedule(4000);
  }
  return controller;
}
