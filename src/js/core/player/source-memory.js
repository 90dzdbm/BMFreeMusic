const resolverFields = ['songmid', 'hash', 'rid', 'copyrightId', 'contentId', 'bvid', 'albumId'];

export function playbackSourceKey(track) {
  if (typeof track?.source !== 'string' || !track.source || track.id == null) return '';
  return JSON.stringify([track.source, String(track.id), track.variant || '']);
}

export function playbackSource(track, resolved) {
  if (!resolved || resolved.isLocal || resolved.trial || track.source === 'local') return null;
  if (resolved.playbackSource) return resolved.playbackSource;
  const lxId = resolved.lxId || '';
  const actual = lxId ? (resolved.lxTrack || track) : (resolved.matched || track);
  if (!playbackSourceKey(actual)) return null;
  const extra = {};
  for (const field of resolverFields) {
    const value = actual.extra?.[field];
    if (typeof value === 'string' || typeof value === 'number' && Number.isFinite(value)) extra[field] = value;
  }
  if (actual.extra?.artistUnknown) extra.artistUnknown = true;
  return { track: { source: actual.source, id: String(actual.id), variant: actual.variant || '', name: actual.name, artist: actual.artist, duration: actual.duration, extra }, lxId };
}

export function samePlaybackSource(first, second) {
  return !!first && !!second && first.lxId === second.lxId &&
    playbackSourceKey(first.track) === playbackSourceKey(second.track);
}
