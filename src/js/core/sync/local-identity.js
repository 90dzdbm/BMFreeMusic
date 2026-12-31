import { uid } from '../util.js';

const requests = new Map();

export async function identifyLocalTrack(track) {
  if (track?.source !== 'local') return null;
  const extra = track.extra || {};
  if (extra.localFileId && globalThis.window?.bmfmDesktop?.localContentId) {
    return window.bmfmDesktop.localContentId(extra.localFileId);
  }
  if (extra.androidUri && globalThis.window?.BMFMAndroid?.localContentId) {
    window.__bmfmLocalContentId = (id, result) => requests.get(id)?.(result);
    return new Promise((resolve) => {
      const id = uid('local-content');
      const finish = (result) => {
        clearTimeout(timer);
        requests.delete(id);
        resolve(result);
      };
      const timer = setTimeout(() => finish(null), 12_000);
      requests.set(id, finish);
      if (!window.BMFMAndroid.localContentId(id, extra.androidUri)) finish(null);
    });
  }
  return null;
}

function identityFor(track) {
  return track?.source === 'local' ? track.extra?.localFileId || track.extra?.androidUri : null;
}

function memoizedIdentification() {
  const identities = new Map();
  return (track) => {
    const identity = identityFor(track);
    if (!identity) return Promise.resolve(null);
    if (!identities.has(identity)) {
      identities.set(identity, identifyLocalTrack(track).catch(() => null));
    }
    return identities.get(identity);
  };
}

export async function identifyHandoffQueue(queue, index) {
  const identify = memoizedIdentification();
  const identified = queue.slice();
  const order = [...queue.keys()].filter((position) => position !== index);
  if (index >= 0 && index < queue.length) order.unshift(index);
  for (const position of order) {
    const track = queue[position];
    if (track?.source !== 'local') continue;
    const contentId = await identify(track);
    identified[position] = { ...track, extra: { ...track.extra, contentId } };
  }
  return identified;
}

export async function matchLocalReferences(entries, known, index, signal) {
  const identify = memoizedIdentification();
  const candidates = known.filter(identityFor);
  const matched = new Map();
  const order = [...entries.keys()].filter((position) => position !== index);
  order.unshift(index);
  for (const position of order) {
    if (signal?.aborted) break;
    const ref = entries[position]?.track;
    if (ref?.source !== 'local' || !/^sha256:[a-f0-9]{64}$/.test(ref.contentId || '')) continue;
    for (const track of candidates) {
      if (signal?.aborted) break;
      if (ref.size && track.extra?.size && track.extra.size !== ref.size) continue;
      if (await identify(track) === ref.contentId) {
        matched.set(position, track);
        break;
      }
    }
    if (position === index && !matched.has(index)) break;
  }
  return matched;
}
