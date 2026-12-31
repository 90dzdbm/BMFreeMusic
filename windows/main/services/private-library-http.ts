import { createHash, randomBytes } from 'node:crypto';

export type LibraryProfile = {
  id: string;
  type: 'subsonic' | 'jellyfin';
  endpoint: string;
  secret: string;
  account?: string;
  userId?: string;
};

const itemId = /^[a-zA-Z0-9_.:+@=~-]{1,192}$/;
const jellyfinSecret = /^[a-zA-Z0-9_.~+/=-]{1,1024}$/;
const subsonicMetadata = new Map<string, string[]>([
  ['ping', []],
  ['getMusicFolders', []],
  ['getPlaylists', []],
  ['getAlbumList2', ['type', 'offset', 'size', 'musicFolderId']],
  ['getPlaylist', ['id']],
  ['getAlbum', ['id']],
  ['search3', ['query', 'artistCount', 'albumCount', 'songCount', 'songOffset', 'musicFolderId']],
]);
const jellyfinParams = ['includeItemTypes', 'recursive', 'parentId', 'searchTerm', 'startIndex', 'limit'];
const maxMetadataBytes = 8 * 1024 * 1024;

export function libraryEndpoint(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw new Error('BAD_ENDPOINT');
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error('BAD_ENDPOINT'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('BAD_ENDPOINT');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

function validateId(value: unknown): string {
  if (typeof value !== 'string' || !itemId.test(value) || value === '.' || value === '..') throw new Error('INVALID_ITEM_ID');
  return value;
}

function withParameters(url: URL, params: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const value = params[key];
    if (value === undefined) continue;
    if (/^(id|parentId|musicFolderId)$/.test(key)) {
      url.searchParams.set(key, validateId(value));
    } else if (/Count$|Offset$|^(offset|size|startIndex|limit)$/.test(key)) {
      const max = /Count$|^(limit|size)$/.test(key) ? 100 : 1_000_000;
      if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max) {
        throw new Error('INVALID_REQUEST');
      }
      url.searchParams.set(key, String(value));
    } else if (key === 'recursive') {
      if (typeof value !== 'boolean') throw new Error('INVALID_REQUEST');
      url.searchParams.set(key, String(value));
    } else {
      if (typeof value !== 'string' || value.length > 512) throw new Error('INVALID_REQUEST');
      if (key === 'includeItemTypes' && !['Audio', 'MusicAlbum', 'Playlist'].includes(value)) throw new Error('INVALID_REQUEST');
      if (key === 'type' && value !== 'alphabeticalByName') throw new Error('INVALID_REQUEST');
      url.searchParams.set(key, value);
    }
  }
}

export function libraryRequest(
  profile: LibraryProfile,
  operation: string,
  params: Record<string, unknown>,
  kind: 'metadata' | 'audio' | 'artwork' = 'metadata',
) {
  const endpoint = libraryEndpoint(profile.endpoint);
  if (!profile.secret || profile.secret.length > 4096) throw new Error('AUTH');
  const headers = new Headers({ Accept: kind === 'metadata' ? 'application/json' : kind === 'artwork' ? 'image/*' : 'audio/*' });
  if (kind !== 'metadata') validateId(params.id);
  let url: URL;
  if (profile.type === 'subsonic') {
    const action = kind === 'audio' ? 'stream' : kind === 'artwork' ? 'getCoverArt' : operation;
    const keys = kind === 'metadata' ? subsonicMetadata.get(operation) : ['id'];
    if (!keys) throw new Error('INVALID_REQUEST');
    url = new URL('rest/' + action + '.view', endpoint);
    withParameters(url, params, keys);
    if (kind === 'audio') url.searchParams.set('format', 'raw');
    if (kind === 'artwork') url.searchParams.set('size', '320');
    url.searchParams.set('v', '1.16.1');
    url.searchParams.set('c', 'BMFreeMusic');
    url.searchParams.set('f', 'json');
    if (profile.account) {
      const salt = randomBytes(12).toString('hex');
      url.searchParams.set('u', profile.account);
      url.searchParams.set('s', salt);
      url.searchParams.set('t', createHash('md5').update(profile.secret + salt, 'utf8').digest('hex'));
    } else {
      url.searchParams.set('apiKey', profile.secret);
    }
  } else if (profile.type === 'jellyfin') {
    if (!jellyfinSecret.test(profile.secret)) throw new Error('AUTH');
    headers.set('Authorization', `MediaBrowser Client="BMFreeMusic", Device="Windows", DeviceId="${profile.id}", Version="3.0.0", Token="${profile.secret}"`);
    if (kind === 'audio') {
      url = new URL('Audio/' + encodeURIComponent(validateId(params.id)) + '/stream', endpoint);
      url.searchParams.set('static', 'true');
    } else if (kind === 'artwork') {
      url = new URL('Items/' + encodeURIComponent(validateId(params.id)) + '/Images/Primary', endpoint);
      url.searchParams.set('maxWidth', '320');
    } else if (operation === 'currentUser') {
      url = new URL('Users/Me', endpoint);
    } else if (operation === 'views' || operation === 'items' || operation === 'playlistItems') {
      const resource = operation === 'views' ? 'UserViews'
        : operation === 'items' ? 'Items' : 'Playlists/' + encodeURIComponent(validateId(params.id)) + '/Items';
      url = new URL(resource, endpoint);
      url.searchParams.set('userId', validateId(profile.userId));
      withParameters(url, params, jellyfinParams);
    } else {
      throw new Error('INVALID_REQUEST');
    }
  } else {
    throw new Error('INVALID_SERVER');
  }
  return { url, headers };
}

async function boundedJson(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('INVALID_RESPONSE');
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxMetadataBytes) {
        await reader.cancel();
        throw new Error('INVALID_RESPONSE');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
  } catch { throw new Error('INVALID_RESPONSE'); }
  finally { reader.releaseLock(); }
}

export async function libraryMetadata(profile: LibraryProfile, operation: string, params: Record<string, unknown>, signal?: AbortSignal) {
  const { url, headers } = libraryRequest(profile, operation, params);
  const timeout = AbortSignal.timeout(15000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try { response = await fetch(url, { headers, signal: requestSignal, redirect: 'manual' }); }
  catch { throw new Error(signal?.aborted ? 'CANCELLED' : 'NETWORK'); }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(response.status === 401 ? 'AUTH' : response.status === 403 ? 'FORBIDDEN'
      : response.status === 404 ? 'MISSING' : 'SERVER_ERROR');
  }
  return boundedJson(response);
}
