const SERVER_ID = /^[a-zA-Z0-9_-]{8,40}$/;
const ITEM_ID = /^[a-zA-Z0-9_.:+@=~-]{1,192}$/;
const records = (value) => Array.isArray(value) ? value : [];
const label = (value) => typeof value === 'string' ? value.slice(0, 512) : '';

export class LibraryError extends Error {
  constructor(code) {
    super(code);
    this.name = 'LibraryError';
    this.code = code;
  }
}

function idOf(value) {
  const id = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof id !== 'string' || !ITEM_ID.test(id) || id === '.' || id === '..') {
    throw new LibraryError('INVALID_ITEM_ID');
  }
  return id;
}

function active(signal) {
  if (signal?.aborted) throw new LibraryError('CANCELLED');
}

function pageOptions({ offset = 0, limit = 50, signal } = {}) {
  active(signal);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new LibraryError('INVALID_PAGE');
  }
  return { offset, limit, signal };
}

function page(raw, { offset, limit }, map, total) {
  const entries = records(raw).slice(0, limit);
  const end = offset + entries.length;
  return {
    items: entries.map(map),
    nextOffset: entries.length === limit && (!Number.isSafeInteger(total) || end < total) ? end : null,
  };
}

function localPage(raw, opts, map) {
  const entries = records(raw);
  return page(entries.slice(opts.offset, opts.offset + opts.limit), opts, map, entries.length);
}

function normalizeTrack(server, id, title, artist, album, duration, artworkId) {
  const source = 'private-' + server.id;
  return {
    source,
    id,
    key: source + ':' + id,
    name: label(title) || '未知曲目',
    artist: label(artist),
    album: label(album),
    duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
    cover: '',
    extra: artworkId ? { artworkId } : {},
  };
}

const subError = { 10: 'INVALID_REQUEST', 20: 'UNSUPPORTED_SERVER', 30: 'UNSUPPORTED_SERVER',
  40: 'AUTH', 41: 'AUTH', 42: 'AUTH', 43: 'AUTH', 44: 'AUTH', 50: 'FORBIDDEN', 70: 'MISSING' };

function subsonicAdapter(server, call) {
  const request = async (operation, params, signal) => {
    const response = (await call(operation, params, signal))?.['subsonic-response'];
    if (!response) throw new LibraryError('INVALID_RESPONSE');
    if (response.status !== 'ok') throw new LibraryError(subError[response.error?.code] || 'SERVER_ERROR');
    return response;
  };
  const track = (row) => {
    const item = normalizeTrack(server, idOf(row.id), row.title, row.artist, row.album,
      Number(row.duration) * 1000, row.coverArt ? idOf(row.coverArt) : null);
    const { trackGain, trackPeak } = row.replayGain || {};
    if (Number.isFinite(trackGain) && Number.isFinite(trackPeak) && trackPeak > 0) {
      item.extra.replayGain = { trackGainDb: trackGain, trackPeak };
    }
    return item;
  };
  return {
    async test({ signal } = {}) { await request('ping', {}, signal); },
    async listLibraries({ signal } = {}) {
      const data = await request('getMusicFolders', {}, signal);
      return records(data.musicFolders?.musicFolder).map((row) => ({ id: idOf(row.id), name: label(row.name) }));
    },
    async listPlaylists(options) {
      const opts = pageOptions(options);
      const data = await request('getPlaylists', {}, opts.signal);
      return localPage(data.playlists?.playlist, opts, (row) => ({ id: idOf(row.id), name: label(row.name) }));
    },
    async listAlbums(options) {
      const opts = pageOptions(options);
      const data = await request('getAlbumList2', {
        type: 'alphabeticalByName', offset: opts.offset, size: opts.limit,
        musicFolderId: options?.libraryId ? idOf(options.libraryId) : undefined,
      }, opts.signal);
      return page(data.albumList2?.album, opts, (row) => ({
        id: idOf(row.id), name: label(row.name), artist: label(row.artist),
      }));
    },
    async listTracks(options) {
      const opts = pageOptions(options);
      const kind = options?.kind;
      if (kind !== 'playlist' && kind !== 'album') throw new LibraryError('INVALID_REQUEST');
      const data = await request(kind === 'playlist' ? 'getPlaylist' : 'getAlbum', { id: idOf(options.id) }, opts.signal);
      return localPage(kind === 'playlist' ? data.playlist?.entry : data.album?.song, opts, track);
    },
    async search(query, options) {
      const opts = pageOptions(options);
      if (!query.trim()) return { items: [], nextOffset: null };
      const data = await request('search3', {
        query: label(query.trim()), artistCount: 0, albumCount: 0, songCount: opts.limit, songOffset: opts.offset,
        musicFolderId: options?.libraryId ? idOf(options.libraryId) : undefined,
      }, opts.signal);
      return page(data.searchResult3?.song, opts, track);
    },
  };
}

function jellyfinAdapter(server, call) {
  const menu = (row) => ({ id: idOf(row.Id), name: label(row.Name) });
  const track = (row) => normalizeTrack(server, idOf(row.Id), row.Name, records(row.Artists).join(' / '),
    row.Album, Number(row.RunTimeTicks) / 10000, row.ImageTags?.Primary ? idOf(row.Id) :
      row.AlbumId ? idOf(row.AlbumId) : null);
  async function browse(operation, opts, params, map) {
    const data = await call(operation, { ...params, startIndex: opts.offset, limit: opts.limit }, opts.signal);
    if (!Array.isArray(data?.Items)) throw new LibraryError('INVALID_RESPONSE');
    return page(data.Items, opts, map, data.TotalRecordCount);
  }
  return {
    async test({ signal } = {}) {
      if (!(await call('currentUser', {}, signal))?.Id) throw new LibraryError('INVALID_RESPONSE');
    },
    async listLibraries({ signal } = {}) {
      const data = await call('views', {}, signal);
      if (!Array.isArray(data?.Items)) throw new LibraryError('INVALID_RESPONSE');
      return data.Items.filter((row) => row.CollectionType === 'music').map(menu);
    },
    listPlaylists(options) {
      return browse('items', pageOptions(options), { includeItemTypes: 'Playlist', recursive: true }, menu);
    },
    listAlbums(options) {
      return browse('items', pageOptions(options), {
        includeItemTypes: 'MusicAlbum', recursive: true,
        parentId: options?.libraryId ? idOf(options.libraryId) : undefined,
      }, (row) => ({ ...menu(row), artist: label(row.AlbumArtist) }));
    },
    listTracks(options) {
      const opts = pageOptions(options);
      const id = idOf(options?.id);
      if (options.kind === 'playlist') return browse('playlistItems', opts, { id }, track);
      if (options.kind === 'album') return browse('items', opts, { includeItemTypes: 'Audio', parentId: id }, track);
      throw new LibraryError('INVALID_REQUEST');
    },
    async search(query, options) {
      const opts = pageOptions(options);
      if (!query.trim()) return { items: [], nextOffset: null };
      return browse('items', opts, {
        includeItemTypes: 'Audio', recursive: true, searchTerm: label(query.trim()),
        parentId: options?.libraryId ? idOf(options.libraryId) : undefined,
      }, track);
    },
  };
}

/** The platform owns authentication and exposes only local, opaque resource addresses. */
export function createPrivateLibraryAdapter(server, transport) {
  if (!SERVER_ID.test(server?.id || '') || !['subsonic', 'jellyfin'].includes(server.type)) {
    throw new LibraryError('INVALID_SERVER');
  }
  const call = async (operation, params, signal) => {
    active(signal);
    const response = await transport.metadata(server.id, operation, params, signal);
    active(signal);
    return response;
  };
  const implementation = server.type === 'subsonic' ? subsonicAdapter(server, call) : jellyfinAdapter(server, call);
  async function resource(kind, ref, signal) {
    active(signal);
    if (ref?.source !== 'private-' + server.id) throw new LibraryError('WRONG_SERVER');
    const id = kind === 'artwork' ? ref.extra?.artworkId : ref.id;
    if (!id && kind === 'artwork') return null;
    const result = await transport.resource(server.id, kind, idOf(id), signal);
    active(signal);
    return result;
  }
  return {
    capabilities: Object.freeze({ libraries: true, playlists: true, albums: true, search: true, artwork: true }),
    ...implementation,
    resolve: (ref, { signal } = {}) => resource('audio', ref, signal),
    artwork: (ref, { signal } = {}) => resource('artwork', ref, signal),
  };
}
