import { uid } from '../core/util.js';

const pending = new Map();
let pairing = null;
let device = null;
let restored = false;

function getDevice() {
  if (!restored) {
    restored = true;
    try {
      const stored = JSON.parse(window.BMFMAndroid?.loadRemoteDevice?.() || 'null');
      if (stored?.expiresAt > Date.now()) device = stored;
    } catch { /* An unavailable secure store leaves the device disconnected. */ }
  }
  if (device && device.expiresAt <= Date.now()) device = null;
  return device;
}

function request(address, action, payload, token, offset) {
  window.__bmfmRemoteResponse = (id, raw) => pending.get(id)?.(JSON.parse(raw));
  return new Promise((resolve) => {
    const id = uid('remote');
    const finish = (result) => {
      clearTimeout(timer);
      pending.delete(id);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ status: 0 }), 12000);
    pending.set(id, finish);
    if (!window.BMFMAndroid.remoteRequest(id, JSON.stringify({ ...address, action, payload, token, offset }))) {
      finish({ status: 0 });
    }
  });
}

export const remoteClient = {
  get device() { return getDevice(); },
  get pairing() { return pairing; },

  async claim(raw, name) {
    const invite = JSON.parse(raw);
    if (!invite?.address || typeof invite.code !== 'string' || invite.expiresAt <= Date.now()) {
      return { status: 400 };
    }
    const { address } = invite;
    const result = await request(address, 'claim', { code: invite.code, name });
    if (result.status === 200) pairing = { address, name: invite.name, ...result.data };
    return result;
  },

  async finish() {
    if (!pairing || pairing.expiresAt <= Date.now()) return { status: 400 };
    const { address, name, id, claim } = pairing;
    const result = await request(address, 'finish', { id, claim });
    if (result.status === 200) {
      const { token, expiresAt } = result.data;
      device = { address, name, token, expiresAt };
      restored = true;
      window.BMFMAndroid.saveRemoteDevice?.(JSON.stringify(device));
      pairing = null;
    }
    return result;
  },

  snapshot(offset = 0) {
    const device = getDevice();
    return device ? request(device.address, 'snapshot', undefined, device.token, offset) : Promise.resolve({ status: 401 });
  },

  command(snapshot, type, options) {
    const device = getDevice();
    if (!device || !snapshot) return Promise.resolve({ status: 401 });
    return request(device.address, 'command', {
      ...options, type, commandId: uid('remote-command'), sessionId: snapshot.sessionId,
      entryId: snapshot.entryId, expectedRevision: snapshot.revision,
    }, device.token);
  },

  handoff(action, payload) {
    const device = getDevice();
    return device ? request(device.address, `handoff-${action}`, payload, device.token)
      : Promise.resolve({ status: 401 });
  },

  file(action, payload) {
    const device = getDevice();
    return device ? request(device.address, `file-${action}`, payload, device.token)
      : Promise.resolve({ status: 401 });
  },

  uploadFile(payload) {
    const device = getDevice();
    return !!device && window.BMFMAndroid.uploadRemoteFile(JSON.stringify({
      ...device.address, token: device.token, action: 'file-upload', payload,
    }));
  },

  disconnect() {
    pairing = null;
    device = null;
    restored = true;
    window.BMFMAndroid.saveRemoteDevice?.(null);
  },
};
