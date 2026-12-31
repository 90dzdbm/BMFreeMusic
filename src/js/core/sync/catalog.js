const TRACK_FIELDS = ['songmid', 'hash', 'rid', 'contentId', 'copyrightId', 'bvid'];
const PREF_FIELDS = ['theme', 'accent', 'playerStyle', 'showLyrics'];
export const SYNC_CATEGORIES = ['liked', 'playlists', 'recent', 'preferences'];
const text = (value, max = 256) => typeof value === 'string' ? value.slice(0, max) : '';
const ID = /^[a-zA-Z0-9_.:+@=~-]{1,192}$/;
const PROVIDER = /^[a-zA-Z0-9_-]{1,48}$/;
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

export function portableTrack(track) {
  const source = track?.source;
  const id = String(track?.id ?? '');
  if (!PROVIDER.test(source || '') || source === 'local' || !ID.test(id)) return null;
  const variant = ID.test(track.variant || '') ? track.variant : '';
  const extra = {};
  for (const field of TRACK_FIELDS) {
    const value = String(track.extra?.[field] ?? '');
    if (ID.test(value)) extra[field] = value;
  }
  return {
    id,
    source,
    key: source + ':' + id,
    variant,
    name: text(track.name),
    artist: text(track.artist),
    album: text(track.album),
    duration: Math.max(0, Math.min(86400000, Number(track.duration) || 0)),
    extra,
  };
}

const trackId = (track) => JSON.stringify([track.source, track.id, track.variant || '']);
const entityId = (...parts) => JSON.stringify(parts);

function playlistMembers(playlist) {
  const counts = new Map();
  const members = new Map();
  for (const original of playlist.tracks || []) {
    const track = portableTrack(original);
    if (!track) continue;
    const key = trackId(track);
    const occurrence = (counts.get(key) || 0) + 1;
    counts.set(key, occurrence);
    let id = memberId(original.syncMemberId) ? original.syncMemberId : entityId(key, occurrence);
    if (members.has(id)) id = entityId(key, occurrence);
    members.set(id, { original, track });
  }
  return members;
}

export function projectLibrary(state, categories) {
  const result = new Map();
  if (categories.includes('liked')) {
    for (const item of state.liked || []) {
      const track = portableTrack(item);
      if (track) result.set(entityId('liked', trackId(track)), track);
    }
  }
  if (categories.includes('playlists')) {
    for (const playlist of state.playlists || []) {
      if (typeof playlist.id !== 'string' || !ID.test(playlist.id)) continue;
      const members = playlistMembers(playlist);
      result.set(entityId('playlists', playlist.id, 'name'), {
        name: text(playlist.name), desc: text(playlist.desc, 2048),
      });
      result.set(entityId('playlists', playlist.id, 'order'), [...members.keys()]);
      for (const [memberId, { track }] of members) {
        result.set(entityId('playlists', playlist.id, 'member', memberId), track);
      }
    }
  }
  if (categories.includes('recent')) {
    for (const item of state.recent || []) {
      const track = portableTrack(item);
      if (!track) continue;
      const playedAt = Number.isSafeInteger(item.playedAt) ? Math.max(0, item.playedAt) : 0;
      const event = ID.test(item.playEventId || '') ? item.playEventId : entityId(trackId(track), playedAt);
      result.set(entityId('recent', event), { ...track, playedAt, playEventId: event });
    }
  }
  if (categories.includes('preferences')) {
    for (const field of PREF_FIELDS) {
      const value = state.settings?.[field];
      if (PREF_VALUES[field].includes(value)) result.set(entityId('preferences', field), value);
    }
  }
  return result;
}

function memberId(value) {
  if (typeof value !== 'string' || !value || value.length > 900) return false;
  if (ID.test(value)) return true;
  try {
    const parts = JSON.parse(value);
    const ref = JSON.parse(parts[0]);
    return parts.length === 2 && ref.length === 3 && PROVIDER.test(ref[0]) &&
      ID.test(ref[1]) && (ref[2] === '' || ID.test(ref[2])) &&
      Number.isSafeInteger(parts[1]) && parts[1] >= 0;
  } catch { return false; }
}

const PREF_VALUES = {
  theme: ['system', 'light', 'dark'],
  accent: ['blue', 'red', 'green', 'purple', 'orange', 'teal', 'pink'],
  playerStyle: ['classic', 'flow', 'vinyl', 'minimal', 'lyrics', 'cassette', 'landscape'],
  showLyrics: [true, false],
};

/** Validate remote changes and rebuild values using only portable fields. */
export function readEntity(id, value, deleted) {
  const parts = JSON.parse(id);
  if (!Array.isArray(parts) || !parts.every((part) => typeof part === 'string')) throw new Error('INVALID_ENTITY');
  const [category, key, field, member] = parts;
  const track = deleted ? null : portableTrack(value);
  const invalid = () => { throw new Error('INVALID_ENTITY'); };
  if (category === 'liked' && parts.length === 2 && memberId(entityId(key, 0))) {
    if (!deleted && (!track || trackId(track) !== key)) invalid();
    return track;
  }
  if (category === 'recent' && parts.length === 2 && memberId(key)) {
    if (deleted) return null;
    if (!track || !Number.isSafeInteger(value.playedAt) || value.playedAt < 0 || value.playEventId !== key) invalid();
    return { ...track, playedAt: value.playedAt, playEventId: key };
  }
  if (category === 'playlists' && ID.test(key || '')) {
    if (field === 'name' && parts.length === 3) {
      if (!deleted && (!value || typeof value.name !== 'string')) invalid();
      return deleted ? null : { name: text(value.name), desc: text(value.desc, 2048) };
    }
    if (field === 'order' && parts.length === 3) {
      if (!deleted && (!Array.isArray(value) || value.length > 20000 || !value.every(memberId) ||
        value.length !== new Set(value).size)) invalid();
      return deleted ? null : value.slice();
    }
    if (field === 'member' && parts.length === 4 && memberId(member)) {
      if (!deleted && !track) invalid();
      return track;
    }
  }
  if (category === 'preferences' && parts.length === 2 && own(PREF_VALUES, key)) {
    if (!deleted && !PREF_VALUES[key].includes(value)) invalid();
    return deleted ? null : value;
  }
  return invalid();
}

function enrichTrack(portable, original) {
  if (!original) return portable;
  return { ...original, ...portable, extra: { ...original.extra, ...portable.extra } };
}

/** Unmanaged local items keep their relative placement next to the managed items. */
function mergeOrder(previous, replacement) {
  const output = [];
  let index = 0;
  for (const original of previous) {
    if (!portableTrack(original)) output.push(original);
    else if (index < replacement.length) output.push(replacement[index++]);
  }
  return output.concat(replacement.slice(index));
}

export function materializeLibrary(state, entities, categories) {
  const result = { ...state, settings: { ...state.settings } };
  const byType = new Map(SYNC_CATEGORIES.map((category) => [category, []]));
  for (const [id, value] of entities) {
    const parts = JSON.parse(id);
    byType.get(parts[0]).push({ parts, value });
  }
  if (categories.includes('liked')) {
    const records = new Map(byType.get('liked').map(({ parts, value }) => [parts[1], value]));
    const liked = [];
    for (const original of state.liked || []) {
      const portable = portableTrack(original);
      if (!portable) liked.push(original);
      else {
        const id = trackId(portable);
        if (records.has(id)) liked.push(enrichTrack(records.get(id), original));
        records.delete(id);
      }
    }
    result.liked = liked.concat([...records.values()]);
  }
  if (categories.includes('playlists')) {
    const remote = new Map();
    for (const { parts: [, id, field, member], value } of byType.get('playlists')) {
      if (!remote.has(id)) remote.set(id, { members: new Map() });
      const playlist = remote.get(id);
      if (field === 'member') playlist.members.set(member, value);
      else playlist[field] = value;
    }
    const previous = new Map((state.playlists || []).map((playlist) => [playlist.id, playlist]));
    const orderedIds = new Set([...previous.keys(), ...remote.keys()]);
    result.playlists = [];
    for (const id of orderedIds) {
      const original = previous.get(id);
      const entry = remote.get(id);
      if (!entry?.name) {
        const localTracks = original?.tracks?.filter((track) => !portableTrack(track));
        const managedId = typeof id === 'string' && ID.test(id);
        if (original && (!managedId || localTracks?.length)) {
          result.playlists.push({ ...original, tracks: managedId ? localTracks : original.tracks });
        }
        continue;
      }
      const originalMembers = original ? playlistMembers(original) : new Map();
      const order = new Set([...(entry.order || []), ...entry.members.keys()]);
      const tracks = [...order].filter((key) => entry.members.has(key))
        .map((key) => ({ ...enrichTrack(entry.members.get(key), originalMembers.get(key)?.original), syncMemberId: key }));
      result.playlists.push({ ...original, id, ...entry.name, tracks: mergeOrder(original?.tracks || [], tracks) });
    }
  }
  if (categories.includes('recent')) {
    const history = byType.get('recent').map(({ value }) => value);
    const portableHistory = history.sort((a, b) => b.playedAt - a.playedAt || a.playEventId.localeCompare(b.playEventId));
    result.recent = mergeOrder(state.recent || [], portableHistory).slice(0, 100);
  }
  if (categories.includes('preferences')) {
    for (const { parts, value } of byType.get('preferences')) result.settings[parts[1]] = value;
  }
  return result;
}
