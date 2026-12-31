import assert from 'node:assert/strict';
import test from 'node:test';
import { createPrivateLibraryAdapter } from '../src/js/core/library/private-adapters.js';

const ok = (body) => ({ 'subsonic-response': { status: 'ok', ...body } });
const privateFields = { path: '/private/fixture.wav', url: 'https://fixture.invalid/token', token: 'fixture-secret' };
const subSong = { id: 'A', title: 'Same title', artist: 'Fixture', duration: 25, coverArt: 'artA', ...privateFields };
const jfSong = { Id: 'A', Name: 'Same title', Artists: ['Fixture'], RunTimeTicks: 250000000, ImageTags: { Primary: 'tag' }, ...privateFields };

test('OpenSubsonic 适配数据、分页、稳定曲目引用和媒体资源', async () => {
  const calls = [];
  const transport = {
    metadata: async (server, operation, params) => {
      calls.push({ server, operation, params });
      switch (operation) {
        case 'ping': return ok({});
        case 'getMusicFolders': return ok({ musicFolders: { musicFolder: [{ id: 42, name: 'Synthesis' }] } });
        case 'getPlaylists': return ok({ playlists: { playlist: [{ id: 'plA', name: 'List' }] } });
        case 'getAlbumList2': return ok({ albumList2: { album: [{ id: 'aA', name: 'Album' }] } });
        case 'getPlaylist': return ok({ playlist: { entry: [subSong, { ...subSong, id: 'B' }] } });
        case 'search3': return ok({ searchResult3: { song: [subSong] } });
        default: assert.fail(operation);
      }
    },
    resource: async (server, kind, id) => ({ url: '/fixture/' + [server, kind, id].join('/') }),
  };
  const adapter = createPrivateLibraryAdapter({ id: 'fixture_sub', type: 'subsonic' }, transport);
  await adapter.test();
  assert.deepEqual(await adapter.listLibraries(), [{ id: '42', name: 'Synthesis' }]);
  assert.equal((await adapter.listPlaylists()).items[0].id, 'plA');
  assert.equal((await adapter.listAlbums({ libraryId: '42' })).items[0].id, 'aA');
  const first = await adapter.listTracks({ kind: 'playlist', id: 'plA', limit: 1 });
  assert.equal(first.nextOffset, 1);
  const second = await adapter.listTracks({ kind: 'playlist', id: 'plA', limit: 1, offset: first.nextOffset });
  assert.equal(second.items[0].id, 'B');
  assert.equal(second.nextOffset, null);
  const { items: [track] } = await adapter.search('same', { libraryId: '42', offset: 2, limit: 20 });
  assert.equal(track.key, 'private-fixture_sub:A');
  assert.equal(track.duration, 25000);
  assert.equal(track.cover, '');
  assert.doesNotMatch(JSON.stringify(track), /fixture-secret|private\/fixture|https:/);
  assert.deepEqual(calls.at(-1).params, {
    query: 'same', musicFolderId: '42', artistCount: 0, albumCount: 0, songCount: 20, songOffset: 2,
  });
  assert.equal((await adapter.resolve(track)).url, '/fixture/fixture_sub/audio/A');
  assert.equal((await adapter.artwork(track)).url, '/fixture/fixture_sub/artwork/artA');
});

test('Jellyfin 区分服务器、音乐媒体库和鉴权错误，取消后拒绝迟到结果', async () => {
  let resolve;
  let awaiting;
  const calls = [];
  const transport = {
    async metadata(server, operation, params, signal) {
      calls.push({ operation, params, signal });
      switch (operation) {
        case 'currentUser': return { Id: 'User1' };
        case 'views': return { Items: [{ Id: 'L', Name: 'Music', CollectionType: 'music' }, { Id: 'V', CollectionType: 'movies' }] };
        case 'items': return { Items: [jfSong], TotalRecordCount: 2 };
        case 'playlistItems': return awaiting || { Items: [jfSong], TotalRecordCount: 1 };
        default: assert.fail(operation);
      }
    },
    async resource() { assert.fail('Attempted to resolve another server’s track'); },
  };
  const adapter = createPrivateLibraryAdapter({ id: 'fixture_jf', type: 'jellyfin' }, transport);
  await adapter.test();
  assert.deepEqual(await adapter.listLibraries(), [{ id: 'L', name: 'Music' }]);
  const query = await adapter.search('same', { libraryId: 'L', limit: 1 });
  assert.equal(query.nextOffset, 1);
  assert.equal(query.items[0].key, 'private-fixture_jf:A');
  assert.deepEqual(calls.at(-1).params, {
    includeItemTypes: 'Audio', recursive: true, searchTerm: 'same', parentId: 'L', startIndex: 0, limit: 1,
  });
  assert.equal(query.items[0].duration, 25000);
  assert.doesNotMatch(JSON.stringify(query.items[0]), /fixture-secret|private\/fixture|https:/);
  await assert.rejects(adapter.resolve({ ...query.items[0], source: 'private-fixture_sub' }), { code: 'WRONG_SERVER' });
  assert.throws(() => adapter.listTracks({ kind: 'playlist', id: '../invalid' }), { code: 'INVALID_ITEM_ID' });
  awaiting = new Promise((result) => { resolve = result; });
  const controller = new AbortController();
  const pending = adapter.listTracks({ kind: 'playlist', id: 'List', signal: controller.signal });
  assert.equal(calls.at(-1).signal, controller.signal);
  controller.abort();
  resolve({ Items: [] });
  await assert.rejects(pending, { code: 'CANCELLED' });
  const expired = createPrivateLibraryAdapter({ id: 'fixture_sub', type: 'subsonic' }, {
    metadata: async () => ({ 'subsonic-response': { status: 'failed', error: { code: 40, message: 'fixture-secret' } } }),
  });
  await assert.rejects(expired.test(), { code: 'AUTH', message: 'AUTH' });
});
