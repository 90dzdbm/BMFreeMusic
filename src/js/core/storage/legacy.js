const key = 'bmfm:state:v1';

export function desktopStorage() {
  return globalThis.window?.__BMFM_WINDOWS_STORE__ ?? null;
}

export function androidStorage() {
  const bridge = globalThis.window?.BMFMAndroid;
  return typeof bridge?.loadStore === 'function' ? bridge : null;
}

export function readLocalState() {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export async function persistSnapshot(json) {
  const desktop = desktopStorage();
  if (desktop) {
    desktop.save(JSON.parse(json));
    const result = await desktop.flush();
    return { status: result.ok ? 'saved' : 'failed', backend: 'desktop' };
  }

  const android = androidStorage();
  let localSaved = false;
  let nativeSaved = false;
  try {
    localStorage.setItem(key, json);
    localSaved = true;
  } catch { /* result is reported below */ }
  if (android) {
    try {
      nativeSaved = android.saveStore(json) === true;
    } catch { /* result is reported below */ }
    return {
      status: nativeSaved ? 'saved' : (localSaved ? 'degraded' : 'failed'),
      backend: 'android',
    };
  }
  return { status: localSaved ? 'saved' : 'failed', backend: 'browser' };
}
