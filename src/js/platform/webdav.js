import { randomId, SyncError } from '../core/sync/webdav.js';

function unwrap(result) {
  if (result?.error) throw new SyncError(result.error);
  if (!result || !('value' in result)) throw new SyncError('SECURE_STORAGE');
  return result.value;
}

export function webDavAvailable() {
  return typeof globalThis.window?.bmfmDesktop?.webDavRequest === 'function' ||
    globalThis.window?.BMFMAndroid?.webDavAvailable?.() === true;
}

export function webDavTransport() {
  const desktop = globalThis.window?.bmfmDesktop;
  if (typeof desktop?.webDavRequest === 'function') {
    return {
      status: async () => unwrap(await desktop.webDavStatus()),
      configure: async (value) => unwrap(await desktop.configureWebDav(value)),
      disconnect: async () => unwrap(await desktop.disconnectWebDav()),
      async request(method, name, options, signal) {
        if (signal?.aborted) throw new SyncError('CANCELLED');
        const id = randomId();
        const cancel = () => { void desktop.cancelWebDavRequest(id).catch(() => {}); };
        signal?.addEventListener('abort', cancel, { once: true });
        try { return unwrap(await desktop.webDavRequest(id, method, name, options)); }
        finally { signal?.removeEventListener('abort', cancel); }
      },
    };
  }
  const android = globalThis.window?.BMFMAndroid;
  if (android?.webDavAvailable?.()) {
    const requests = new Map();
    globalThis.window.__bmfmWebDavResult = (id, raw) => requests.get(id)?.(raw);
    const decode = (raw) => unwrap(JSON.parse(raw));
    return {
      status: async () => decode(android.webDavStatus()),
      configure: async (value) => decode(android.configureWebDav(JSON.stringify(value))),
      disconnect: async () => decode(android.disconnectWebDav()),
      async request(method, name, options, signal) {
        if (signal?.aborted) throw new SyncError('CANCELLED');
        const id = randomId();
        let cancel;
        let timer;
        try {
          const result = await new Promise((resolve, reject) => {
            requests.set(id, resolve);
            cancel = () => {
              android.cancelWebDavRequest(id);
              reject(new SyncError('CANCELLED'));
            };
            signal?.addEventListener('abort', cancel, { once: true });
            timer = setTimeout(cancel, 22000);
            android.startWebDavRequest(id, method, name, JSON.stringify(options || {}));
          });
          return decode(result);
        } finally {
          clearTimeout(timer);
          requests.delete(id);
          if (cancel) signal?.removeEventListener('abort', cancel);
        }
      },
    };
  }
  return null;
}
