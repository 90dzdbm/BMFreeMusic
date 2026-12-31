const modes = ['off', 'smart', 'wifi', 'all'];

export function precheckMode(settings) {
  return modes.includes(settings.precheckMode)
    ? settings.precheckMode : (settings.precheckEnabled === false ? 'off' : 'smart');
}

export function precheckPolicy(settings, { manual = false, hidden = false, connection, wifi } = {}) {
  const mode = precheckMode(settings);
  const knownWifi = wifi === true || connection?.type === 'wifi' || connection?.type === 'ethernet';
  const enabled = !hidden && (manual || (
    mode !== 'off' && !connection?.saveData && !settings.precheckSaveData && (mode !== 'wifi' || knownWifi)
  ));
  return { enabled, all: manual || mode === 'all', concurrency: knownWifi ? 3 : 1 };
}

export function currentPrecheckPolicy(settings, manual) {
  let wifi;
  try { wifi = globalThis.window?.BMFMAndroid?.isOnWifi?.(); } catch { /* unknown network */ }
  return precheckPolicy(settings, {
    manual, wifi, hidden: globalThis.document?.hidden, connection: globalThis.navigator?.connection,
  });
}
