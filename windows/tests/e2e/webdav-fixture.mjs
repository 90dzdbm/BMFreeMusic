import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { testWav } from '../../../tests/fixtures-v3.mjs';

export async function startWebDavFixture(output, openssl) {
  const tlsDirectory = fs.mkdtempSync(path.join(output, 'webdav-tls-'));
  const certificate = path.join(tlsDirectory, 'fixture.pem');
  const keyFile = path.join(tlsDirectory, 'fixture-key.pem');
  execFileSync(openssl, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyFile, '-out', certificate,
  ], { stdio: 'ignore' });
  const key = fs.readFileSync(keyFile);
  fs.unlinkSync(keyFile);
  const files = new Map();
  const audio = testWav();
  const expected = 'Basic ' + Buffer.from('bmfm-test:synthetic-webdav-password').toString('base64');
  let revision = 0;
  let collection = false;
  const server = https.createServer({ key, cert: fs.readFileSync(certificate) }, async (req, res) => {
    const finish = (code) => { res.writeHead(code); res.end(); };
    if (req.url.startsWith('/private-fixture/')) {
      const url = new URL(req.url, 'https://127.0.0.1');
      const secret = 'synthetic-library-key';
      const sub = url.pathname.endsWith('.view');
      if (sub ? url.searchParams.get('apiKey') !== secret : !req.headers.authorization?.includes('Token="' + secret + '"')) {
        finish(401);
        return;
      }
      const subSong = { id: 'songA', title: 'Synthetic tone', duration: 12, coverArt: 'coverA' };
      const jfSong = { Id: 'songA', Name: 'Synthetic tone', RunTimeTicks: 120000000, ImageTags: { Primary: 'coverA' } };
      const subSongs = [subSong, { ...subSong, id: 'songB' }];
      const jfSongs = [jfSong, { ...jfSong, Id: 'songB' }];
      let body;
      const action = url.pathname.split('/').pop();
      if (sub && action === 'ping.view') body = {};
      if (sub && action === 'getMusicFolders.view') body = { musicFolders: { musicFolder: [{ id: 'folder', name: 'Music' }] } };
      if (sub && action === 'getAlbumList2.view') body = { albumList2: { album: [{ id: 'albumA', name: 'Synthetic album' }] } };
      if (sub && action === 'getPlaylists.view') body = { playlists: { playlist: [{ id: 'playlistA', name: 'Synthetic playlist' }] } };
      if (sub && action === 'getPlaylist.view') body = { playlist: { entry: subSongs } };
      if (sub && action === 'getAlbum.view') body = { album: { song: subSongs } };
      if (sub && action === 'search3.view') body = { searchResult3: { song: [subSong] } };
      if (!sub && action === 'Me') body = { Id: 'fixture-user' };
      if (!sub && action === 'UserViews') body = { Items: [{ Id: 'folder', Name: 'Music', CollectionType: 'music' }] };
      if (!sub && action === 'Items') {
        const kind = url.searchParams.get('includeItemTypes');
        const items = url.searchParams.has('searchTerm') ? [jfSong]
          : kind === 'MusicAlbum' ? [{ Id: 'albumA', Name: 'Synthetic album' }]
          : kind === 'Playlist' ? [{ Id: 'playlistA', Name: 'Synthetic playlist' }] : jfSongs;
        const offset = Number(url.searchParams.get('startIndex') || 0);
        const limit = Number(url.searchParams.get('limit') || 50);
        body = { Items: items.slice(offset, offset + limit), TotalRecordCount: items.length };
      }
      if (action === 'getCoverArt.view' || action === 'Primary') {
        res.writeHead(200, { 'Content-Type': 'image/gif' });
        res.end(Buffer.from('R0lGODlhAQABAIAAAAUEBA==', 'base64'));
        return;
      }
      if (action === 'stream.view' || action === 'stream') {
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
        const start = range ? Number(range[1]) : 0;
        const end = range?.[2] ? Math.min(audio.length - 1, Number(range[2])) : audio.length - 1;
        if (start > end) { finish(416); return; }
        const bytes = audio.subarray(start, end + 1);
        res.writeHead(range ? 206 : 200, {
          'Content-Type': 'audio/wav', 'Content-Length': bytes.length,
          'Accept-Ranges': 'bytes',
          ...(range ? { 'Content-Range': `bytes ${start}-${end}/${audio.length}` } : {}),
        });
        res.end(bytes);
        return;
      }
      if (body === undefined) { finish(404); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(sub ? { 'subsonic-response': { status: 'ok', ...body } } : body));
      return;
    }
    if (req.headers.authorization !== expected) { finish(401); return; }
    const prefix = '/dav/BMFreeMusic-sync-v1/';
    if (!req.url.startsWith(prefix)) { finish(404); return; }
    const name = req.url.slice(prefix.length);
    if (req.method === 'MKCOL' && !name) {
      finish(collection ? 405 : 201);
      collection = true;
      return;
    }
    if (!collection || !/^(?:manifest\.json|(?:b|probe)-[a-f0-9]{32}\.json)$/.test(name)) {
      finish(404);
      return;
    }
    const file = files.get(name);
    if (req.method === 'GET') {
      if (!file) { finish(404); return; }
      res.writeHead(200, { 'content-type': 'application/json', etag: file.tag });
      res.end(file.body);
      return;
    }
    if (req.method === 'DELETE' && name.startsWith('probe-')) {
      files.delete(name);
      finish(204);
      return;
    }
    if (req.method !== 'PUT') { finish(405); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const ifNoneMatch = req.headers['if-none-match'];
    const ifMatch = req.headers['if-match'];
    if ((ifNoneMatch === '*' && file) || (ifMatch && ifMatch !== file?.tag)) { finish(412); return; }
    if (!ifNoneMatch && !ifMatch) { finish(428); return; }
    files.set(name, { tag: '"' + (++revision) + '"', body: Buffer.concat(chunks) });
    finish(file ? 204 : 201);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    certificate,
    endpoint: `https://127.0.0.1:${server.address().port}/dav/`,
    libraryEndpoint: `https://127.0.0.1:${server.address().port}/private-fixture/`,
    async close() { await new Promise((resolve) => server.close(resolve)); },
  };
}
