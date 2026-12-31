import { createPrivateLibraryAdapter, LibraryError } from '../core/library/private-adapters.js';
import { randomId } from '../core/sync/webdav.js';

export function isPrivateTrack(track) {
  return /^private-[a-zA-Z0-9_-]{8,40}$/.test(track?.source || '');
}

export function privateLibraryAvailable() {
  return typeof globalThis.window?.bmfmDesktop?.privateLibrary === 'function' ||
    globalThis.window?.BMFMAndroid?.privateLibraryAvailable?.() === true;
}

const androidRequests = new Map();

function androidInvoke(bridge, action, args, id = randomId()) {
  globalThis.window.__bmfmPrivateLibraryResult = (requestId, raw) => androidRequests.get(requestId)?.(raw);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      androidRequests.delete(id);
      bridge.privateLibrary(id, 'cancel', '[]');
      reject(new LibraryError('NETWORK'));
    }, 22000);
    androidRequests.set(id, (raw) => {
      clearTimeout(timer);
      androidRequests.delete(id);
      try { resolve(JSON.parse(raw)); }
      catch { reject(new LibraryError('INVALID_RESPONSE')); }
    });
    try { bridge.privateLibrary(id, action, JSON.stringify(args)); }
    catch (error) {
      clearTimeout(timer);
      androidRequests.delete(id);
      reject(error);
    }
  });
}

export function privateLibrary() {
  const desktop = globalThis.window?.bmfmDesktop;
  const android = globalThis.window?.BMFMAndroid;
  if (!privateLibraryAvailable()) return null;
  const invoke = async (action, args = [], id) => {
    const reply = desktop ? await desktop.privateLibrary(action, ...args) : await androidInvoke(android, action, args, id);
    if (reply?.error) throw new LibraryError(reply.error);
    if (!reply || !('value' in reply)) throw new LibraryError('INVALID_RESPONSE');
    return reply.value;
  };
  const transport = {
    async metadata(server, operation, params, signal) {
      if (signal?.aborted) throw new LibraryError('CANCELLED');
      const id = randomId();
      const cancel = () => {
        if (desktop) void invoke('cancel', [id]).catch(() => {});
        else android.privateLibrary(id, 'cancel', '[]');
      };
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        return desktop ? await invoke('metadata', [id, server, operation, params])
          : await invoke('metadata', [server, operation, params], id);
      }
      finally { signal?.removeEventListener('abort', cancel); }
    },
    resource(server, kind, id) { return invoke('resource', [server, kind, id]); },
  };
  return {
    list: () => invoke('list'),
    connect: (form) => invoke('connect', [form]),
    remove: (id) => invoke('remove', [id]),
    adapter: (server) => createPrivateLibraryAdapter(server, transport),
  };
}

export async function resolvePrivateTrack(track, options) {
  const service = privateLibrary();
  const server = service && (await service.list()).find(({ id }) => 'private-' + id === track.source);
  if (!server) throw new LibraryError('PRIVATE_SERVER_MISSING');
  return service.adapter(server).resolve(track, options);
}
