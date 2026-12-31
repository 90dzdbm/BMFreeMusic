import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { testWav } from './fixtures-v3.mjs';

const port = Number(process.argv[2]);
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Provide the forwarded WebView DevTools port');
const tabs = await fetch(`http://127.0.0.1:${port}/json`).then((response) => response.json());
const tab = tabs.find((target) => target.type === 'page' && target.url.includes('/index.html'));
assert.ok(tab, 'BM Free Music WebView not found');
const client = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  client.addEventListener('open', resolve, { once: true });
  client.addEventListener('error', reject, { once: true });
});
let nextId = 0;
const requests = new Map();
client.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  const callback = requests.get(message.id);
  if (callback) callback(message);
});

async function cdp(method, params) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      requests.delete(id);
      reject(new Error(`DevTools timed out for ${method}`));
    }, 5000);
    requests.set(id, (message) => {
      requests.delete(id);
      clearTimeout(timer);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    });
    client.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const response = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
  return response.result.value;
}

async function waitFor(expression) {
  const expires = Date.now() + 12000;
  do {
    const value = await evaluate(expression);
    if (value) return value;
    await delay(120);
  } while (Date.now() < expires);
  throw new Error('WebView did not reach expected state: ' + expression);
}

try {
  const seeded = process.argv.includes('--library-fixture');
  const reopened = process.argv.includes('--migrated-library');
  for (const compat of [false, true]) {
    const url = new URL(tab.url);
    url.hash = '/discover';
    url.search = compat ? '?host=android&compat=1' : '?host=android';
    await cdp('Page.navigate', { url: url.href });
    const actualMode = await waitFor("!!window.bmfm && document.getElementById('startupPanel').hidden" +
      " && document.querySelector('.hero') && (new URLSearchParams(location.search).has('compat') ? 'compat' : 'module')");
    if (compat) assert.equal(actualMode, 'compat');
    assert.equal(await evaluate('document.querySelectorAll(\'a[href="#/sponsor"]\').length'), 0);
    await evaluate("location.hash = '#/settings'");
    await waitFor("document.querySelectorAll('a[href=\"#/sponsor\"]').length === 1");
    await evaluate("document.querySelector('a[href=\"#/sponsor\"]').click()");
    assert.equal(await waitFor("document.querySelector('.sponsor-fact__num') && document.querySelector('.sponsor-fact__num').textContent"), '28');
    console.log(`PASS Android ${compat ? 'explicit compatibility' : 'default'} startup via ${actualMode}, sponsor source count 28`);
    const cardTest = process.argv.indexOf('--share-card');
    if (compat && cardTest >= 0) {
      const adb = process.argv[cardTest + 1];
      const serial = process.argv[cardTest + 2];
      assert.match(serial || '', /^emulator-\d+$/);
      const directory = '/sdcard/Download/BMFreeMusic';
      const cards = () => new Set(execFileSync(adb, ['-s', serial, 'shell', 'ls', '-1', '/sdcard/Download'], { encoding: 'utf8' })
        .split(/\r?\n/).includes('BMFreeMusic')
        ? execFileSync(adb, ['-s', serial, 'shell', 'ls', '-1', directory], { encoding: 'utf8' })
          .split(/\r?\n/).filter((name) => /^BMFreeMusic-card-\d+\.png$/.test(name))
        : []);
      const before = cards();
      await evaluate(`(function () {
        var layer = window.bmfm.openNowPlaying();
        layer.querySelector('#npMore').click();
        Array.from(document.querySelectorAll('.menu__item')).find(function (button) {
          return button.textContent.indexOf('制作文字分享卡片') >= 0;
        }).click();
        var text = document.querySelector('[data-card-text]');
        if (text.value !== '') throw new Error('Card should start empty');
        text.value = 'Android PNG export fixture';
        text.dispatchEvent(new Event('input', { bubbles: true }));
        var canvas = document.querySelector('[data-card-preview]');
        if (canvas.hidden || canvas.width !== 960) throw new Error('No card preview');
        Array.from(document.querySelectorAll('.dialog__actions button')).find(function (button) {
          return button.textContent === '保存 PNG';
        }).click();
      })()`);
      await waitFor("!document.querySelector('.scrim:not(.is-closing) [data-card-text]')");
      const created = [...cards()].filter((name) => !before.has(name));
      assert.equal(created.length, 1);
      const png = execFileSync(adb, ['-s', serial, 'exec-out', 'cat', directory + '/' + created[0]]);
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16), 960);
      assert.equal(png.readUInt32BE(20), 540);
      await evaluate('window.bmfm.closeNowPlaying()');
      console.log('PASS Android WebView share card saved to public Downloads, valid 960×540 PNG');
    }
    const privateFixture = process.argv.indexOf('--private-library-endpoint');
    if (compat && privateFixture >= 0) {
      const endpoint = process.argv[privateFixture + 1];
      assert.match(endpoint, /^https:\/\/127\.0\.0\.1:\d+\/private-fixture\/$/);
      await evaluate("location.hash = '#/private-library'");
      await waitFor("Boolean(document.getElementById('privateServerForm'))");
      for (const type of ['subsonic', 'jellyfin']) {
        await evaluate(`(function () {
          var form = document.getElementById('privateServerForm');
          form.elements.type.value = ${JSON.stringify(type)};
          form.elements.endpoint.value = ${JSON.stringify(endpoint)};
          form.elements.secret.value = 'synthetic-library-key';
          form.querySelector('button[type=submit]').click();
          return true;
        })()`);
        await waitFor("!document.querySelector('#privateServerForm button[type=submit]').disabled");
        assert.equal(await evaluate("document.getElementById('privateBrowser').hidden"), false,
          await evaluate("document.getElementById('privateStatus').textContent"));
        await evaluate(`(function () {
          var form = document.getElementById('privateSearch');
          form.elements.query.value = 'tone';
          form.querySelector('button').click();
        })()`);
        await waitFor("Boolean(document.querySelector('#privateResults .track'))");
        await evaluate("document.querySelector('#privateResults .track').click()");
        await waitFor("window.bmfm.player.isPlaying && window.bmfm.player.current.name === 'Synthetic tone'");
        await waitFor("window.bmfm.player.audio.currentTime > 0.1");
        assert.equal(await evaluate("window.bmfm.player.audio === window.bmfm.player.nativeAudio"), true);
        await evaluate(`(function () {
          var app = window.bmfm;
          var playlist = app.store.createPlaylist('Private fixture ' + ${JSON.stringify(type)});
          app.store.addTracksToPlaylist(playlist.id, [app.player.current]);
          app.player.pause();
          return app.store.flush();
        })()`);
        console.log(`PASS Android ${type} connection, UI search and native WAV playback`);
      }
    }
    if (process.argv.includes('--search-fixture')) {
      await evaluate(`(function () {
        var settings = window.bmfm.store.settings;
        var names = ['enabledSources', 'precheckMode', 'virtualSearchResults'];
        var values = names.map(function (name) { return settings[name]; });
        var realFetch = window.fetch;
        settings.enabledSources = ['netease'];
        settings.precheckMode = 'off';
        settings.virtualSearchResults = true;
        window.fetch = function (url, options) {
          var request = options && options.body && JSON.parse(options.body);
          if (!String(url).endsWith('/api/raw') || !request ||
              request.url.indexOf('/api/cloudsearch/pc') < 0 || request.body.indexOf('s=virtual-fixture&') < 0) {
            return realFetch.apply(this, arguments);
          }
          return Promise.resolve(new Response(JSON.stringify({ result: { songs: Array.from({ length: 1000 }, function (_, i) {
            return { id: i + 1, name: 'Fixture ' + (10000 + i), ar: [{ name: 'Synth Test' }],
              al: { picUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBA==' }, dt: 1000 };
          }) } })));
        };
        window.restoreSearchFixture = function () {
          window.fetch = realFetch;
          names.forEach(function (name, index) { settings[name] = values[index]; });
          delete window.restoreSearchFixture;
        };
        location.hash = '#/search?q=virtual-fixture';
        return true;
      })()`);
      try {
        const first = await waitFor("document.querySelector('#resultBody [aria-setsize=\"1000\"]') && document.querySelectorAll('#resultBody .track').length");
        assert.ok(first > 0 && first < 100, 'Mounted rows at search start: ' + first);
        await evaluate("document.getElementById('main').scrollTop = 999999");
        await waitFor("Boolean(document.querySelector('#resultBody [aria-posinset=\"1000\"]'))");
        const last = await evaluate("document.querySelectorAll('#resultBody .track').length");
        assert.ok(last > 0 && last < 100, 'Mounted rows at search end: ' + last);
        console.log(`PASS Android ${actualMode} synthetic search 1000 results, mounted ${first} at start and ${last} at end`);
      } finally {
        await evaluate("window.restoreSearchFixture(); location.hash = '#/settings'");
      }
    }
    if (process.argv.includes('--player-layouts')) {
      const appearance = await evaluate(`(function () {
        var bmfm = window.bmfm;
        var savedStyle = bmfm.store.settings.playerStyle;
        var layer = bmfm.openNowPlaying();
        var audio = bmfm.player.audio;
        bmfm.store.setSettings({ playerStyle: 'lyrics' });
        layer.querySelector('#npMore').click();
        Array.from(document.querySelectorAll('.menu__item')).find(function (button) {
          return button.textContent.indexOf('纯音乐封面模式') >= 0;
        }).click();
        var lyrics = layer.querySelector('.np-lyric-area');
        var coverOnly = getComputedStyle(lyrics).display === 'none' &&
          getComputedStyle(layer.querySelector('#npArt')).display !== 'none';
        layer.querySelector('#npLyricsMode').click();
        var lyricsRestored = getComputedStyle(lyrics).display !== 'none' && layer.classList.contains('is-lyrics-open');
        var layouts = ['classic', 'flow', 'vinyl', 'minimal', 'lyrics', 'cassette', 'landscape', 'car'];
        var shared = true;
        var clipped = [];
        for (var i = 0; i < 20; i++) {
          var layout = layouts[i % layouts.length];
          bmfm.store.setSettings({ playerStyle: layout });
          shared = shared && document.querySelector('#nowplaying:not(.is-closing)') === layer &&
            layer.dataset.npLayout === layout && bmfm.player.audio === audio;
          var play = layer.querySelector('#npPlay').getBoundingClientRect();
          var close = layer.querySelector('#npClose').getBoundingClientRect();
          if (play.bottom > innerHeight || play.right > innerWidth ||
              close.top < 0 || close.left < 0 || play.width <= 0 || close.width <= 0) {
            clipped.push({ layout: layout, bottom: play.bottom, right: play.right, closeTop: close.top, closeLeft: close.left });
          }
        }
        bmfm.store.setSettings({ playerStyle: savedStyle });
        bmfm.closeNowPlaying();
        return { shared: shared, clipped: clipped, width: innerWidth, height: innerHeight,
          coverOnly: coverOnly, lyricsRestored: lyricsRestored };
      })()`);
      assert.ok(appearance.shared && appearance.coverOnly && appearance.lyricsRestored && !appearance.clipped.length, JSON.stringify(appearance));
      console.log(`PASS Android ${actualMode} 20 layout changes, playback instance retained, controls fit ${appearance.width}×${appearance.height}`);
    }
    if (process.argv.includes('--webdav-storage')) {
      const credentials = await evaluate(`(function () {
        var bridge = window.BMFMAndroid;
        var snapshot = JSON.parse(bridge.webDavStatus());
        var input = { endpoint: 'http://fixture.invalid/dav', account: 'synthetic-account', password: 'synthetic-password' };
        var rejected = JSON.parse(bridge.configureWebDav(JSON.stringify(input))).error;
        input.endpoint = 'https://fixture.invalid/dav';
        var configured = JSON.parse(bridge.configureWebDav(JSON.stringify(input)));
        var profile = JSON.parse(bridge.webDavStatus());
        var exported = window.bmfm.store.exportData();
        var cleared = JSON.parse(bridge.disconnectWebDav());
        return { available: bridge.webDavAvailable(), initiallyOff: snapshot.value && !snapshot.value.configured,
          rejected: rejected, configured: configured.value && configured.value.configured,
          endpoint: profile.value && profile.value.endpoint,
          noSecret: !JSON.stringify([configured, profile, exported]).includes('synthetic-password'),
          cleared: cleared.value && !cleared.value.configured };
      })()`);
      assert.deepEqual(credentials, { available: true, initiallyOff: true, rejected: 'BAD_ENDPOINT', configured: true,
        endpoint: 'https://fixture.invalid/dav/', noSecret: true, cleared: true });
      console.log(`PASS Android ${actualMode} AndroidKeyStore credential round trip, HTTPS enforcement and disconnect`);
    }
    const dual = process.argv.indexOf('--webdav-endpoint');
    if (dual >= 0 && compat) {
      const endpoint = process.argv[dual + 1];
      assert.match(endpoint, /^https:\/\/127\.0\.0\.1:\d+\/dav\/$/);
      await evaluate(`(function () {
        window.bmfm.store.toggleLike({ source: 'fixture', id: 'dav-android',
          key: 'fixture:dav-android', name: 'Synthetic Android favorite' });
        location.hash = '#/settings/sync';
        return true;
      })()`);
      await waitFor("Boolean(document.querySelector('[data-dav=endpoint]'))");
      await evaluate(`(function () {
        var get = function (key) { return document.querySelector('[data-dav=' + key + ']'); };
        get('endpoint').value = ${JSON.stringify(endpoint)};
        get('account').value = 'bmfm-test';
        get('password').value = 'synthetic-webdav-password';
        get('preview').click();
      })()`);
      await waitFor("!document.querySelector('[data-dav=preview]').disabled");
      const preview = await evaluate(`(function () {
        return { visible: !document.querySelector('[data-dav=apply]').hidden,
          status: document.querySelector('[data-dav=status]').textContent };
      })()`);
      assert.ok(preview.visible, preview.status);
      await evaluate("document.querySelector('[data-dav=apply]').click()");
      await waitFor("!document.querySelector('[data-dav=preview]').disabled");
      const synced = await evaluate(`(function () {
        var state = window.bmfm.store.state;
        return { enabled: state._sync && state._sync.enabled, local: state.liked.some(function (item) {
          return item.id === 'dav-android';
        }), windows: state.liked.some(function (item) { return item.id === 'dav-item'; }),
          status: document.querySelector('[data-dav=status]').textContent };
      })()`);
      assert.ok(synced.enabled && synced.local && synced.windows, JSON.stringify(synced));
      console.log('PASS Android received the Windows favorite and uploaded the Android favorite over HTTPS');
    }
    if (seeded || reopened) {
      const fixture = await evaluate(`(function () {
        var bridge = window.BMFMAndroid;
        var state = JSON.parse(bridge.loadLibrary()).state;
        var duplicateIds = Object.assign({}, state, {
          queueEntryIds: ['duplicate', 'duplicate', 'three', 'four'],
          _savedAt: state._savedAt + 1
        });
        var invalidRejected = !bridge.saveLibrary(JSON.stringify(duplicateIds), String(state._savedAt));
        var staleRejected = !bridge.saveLibrary(JSON.stringify(state), '0');
        var after = JSON.parse(bridge.loadLibrary()).state;
        var copies = JSON.parse(bridge.migratedLibraryCopies());
        return {
          ids: state.queueEntryIds, queue: state.queue.map(function (track) { return track.id; }),
          index: state.queueIndex, playlists: state.playlists.map(function (p) { return p.name; }),
          liked: state.liked.length, recent: state.recent.length, invalidRejected: invalidRejected,
          staleRejected: staleRejected, preserved: JSON.stringify(state) === JSON.stringify(after),
          copies: copies.length, credentialsRemoved: copies.every(function (copy) { return !copy.state.accounts; }),
          legacyCounts: copies.map(function (copy) { return copy.state.liked.length; }).sort(function (a, b) { return a - b; }),
          checkpoint: bridge.readLibraryCheckpoint()
        };
      })()`);
      assert.deepEqual(fixture.queue, ['0', '1', '0', '2']);
      assert.equal(fixture.ids.length, new Set(fixture.ids).size);
      assert.equal(fixture.index, 2);
      assert.deepEqual(fixture.playlists, ['Fixture', 'Fixture']);
      assert.equal(fixture.liked, compat || reopened ? 1001 : 1000);
      assert.equal(fixture.recent, 100);
      assert.equal(fixture.copies, 2);
      assert.deepEqual(fixture.legacyCounts, [4, 1000]);
      assert.ok(fixture.credentialsRemoved && fixture.invalidRejected && fixture.staleRejected && fixture.preserved);
      if (!compat && !reopened) {
        const backup = await evaluate(`(function () {
          var bridge = window.BMFMAndroid;
          var daily = bridge.createLibraryBackup('daily');
          var repeated = bridge.createLibraryBackup('daily');
          var manual = bridge.createLibraryBackup('manual');
          var entries = JSON.parse(bridge.listLibraryBackups());
          var exported = JSON.parse(bridge.readLibraryBackup(manual));
          return { repeated: daily && repeated === daily, daily: entries.filter(function (row) { return row.kind === 'daily'; }).length,
            manual: entries.some(function (row) { return row.id === manual && row.size > 0 && row.version; }),
            clean: !exported.state.accounts, liked: exported.state.liked.length,
            invalid: bridge.readLibraryBackup('../library.db') === '' };
        })()`);
        assert.deepEqual(backup, { repeated: true, daily: 7, manual: true, clean: true, liked: 1000, invalid: true });
        console.log('PASS Android daily backup retention, duplicate prevention and portable manual backup');
        assert.equal(await evaluate(`(function () {
          var store = window.bmfm.store;
          return window.BMFMAndroid.writeLibraryCheckpoint(JSON.stringify({ entryId: store.state.queueEntryIds[2], positionMs: 2200 }));
        })()`), true);
        assert.equal(await evaluate(`(function () {
          var store = window.bmfm.store;
          store.toggleLike({ source: 'fixture', id: 'new', key: 'fixture:new', name: 'New synthetic favorite' });
          return store.flush().then(function (result) { return result.status; });
        })()`), 'saved');
      } else {
        assert.deepEqual(JSON.parse(fixture.checkpoint), { entryId: fixture.ids[2], positionMs: 2200 });
      }
      console.log('PASS Android SQLite legacy migration, protected copies, rollback and revision checks');
    }
  }
  const nativeTest = process.argv.indexOf('--native-audio');
  if (process.argv.includes('--private-library-reopen')) {
    const reopened = await evaluate(`(async function () {
      var app = window.bmfm;
      var playlists = app.store.state.playlists.filter(function (pl) { return pl.name.indexOf('Private fixture ') === 0; });
      var keys = playlists.map(function (pl) { return pl.tracks[0].key; });
      await app.player.toggle();
      return { count: playlists.length, distinct: new Set(keys).size, playing: app.player.isPlaying,
        selected: keys.indexOf(app.player.current && app.player.current.key) >= 0 };
    })()`);
    assert.deepEqual(reopened, { count: 2, distinct: 2, playing: true, selected: true });
    console.log('PASS Android private playlist references survive restart and selected track resolves again');
    await evaluate("location.hash = '#/private-library'");
    await waitFor("document.querySelectorAll('[data-library-remove]').length >= 2");
    const serverId = await evaluate("window.bmfm.player.current.source.slice('private-'.length)");
    await evaluate(`document.querySelector('[data-library-remove="${serverId}"]').click()`);
    await waitFor("Boolean(document.querySelector('.dialog__actions .btn--danger, .dialog__actions .btn--filled'))");
    await evaluate("document.querySelector('.dialog__actions .btn--danger, .dialog__actions .btn--filled').click()");
    await waitFor(`!document.querySelector('[data-library-remove="${serverId}"]')`);
    const preserved = await evaluate(`(function () {
      var app = window.bmfm;
      var track = app.player.current;
      app.player.pause();
      return app.player.playList([track], 0).then(function () {
        return { retained: app.store.state.playlists.some(function (playlist) {
          return playlist.tracks.some(function (item) { return item.key === track.key; });
        }), state: app.player.state };
      });
    })()`);
    assert.deepEqual(preserved, { retained: true, state: 'error' });
    console.log('PASS Android server removal preserves the playlist reference and reports failed playback');
  }
  if (nativeTest >= 0) {
    if (await evaluate("window.bmfm.store.settings.androidPlaybackEngine === 'web'")) {
      await evaluate("location.hash = '#/settings/playback'");
      await waitFor("Boolean(document.getElementById('audioEngine'))");
      await evaluate("(function(){ var s = document.getElementById('audioEngine'); s.value = 'native'; s.dispatchEvent(new Event('change')); })()");
      await waitFor("Boolean(window.bmfm && window.bmfm.player.nativeAudio)");
    }
    assert.equal(await evaluate('Boolean(window.bmfm.player.nativeAudio)'), true);
    const base64 = JSON.stringify(testWav().toString('base64'));
    const playing = await evaluate(`(function () {
      var native = window.BMFMAndroid;
      var app = window.bmfm;
      var file = native.saveMedia('synthetic-test.wav', 'audio/wav', ${base64});
      var url = file && native.mediaUrl(file);
      if (!url) throw new Error('TEST_MEDIA_UNAVAILABLE');
      var a = { key: 'local:native-a', id: 'native-a', name: 'Synthetic A', source: 'local', duration: 12000, extra: { blobUrl: url } };
      var b = { key: 'local:native-b', id: 'native-b', name: 'Synthetic B', source: 'local', duration: 12000, extra: { blobUrl: url } };
      return app.player.playList([a,b,a], 2).then(function () {
        return app.store.flush();
      }).then(function () {
        return {
          playing: app.player.isPlaying, entryId: app.player.activeEntryId, index: app.player.index,
          nativePlaying: app.player.nativeAudio.snapshot.playing, webPaused: document.getElementById('audio').paused
        };
      });
    })()`);
    assert.ok(playing.playing && playing.nativePlaying && playing.webPaused && playing.index === 2 && playing.entryId);
    async function sampleRate(rate) {
      await evaluate(`window.bmfm.player.setPlaybackRate(${rate})`);
      await waitFor(`window.bmfm.player.nativeAudio.snapshot.rate === ${rate}`);
      const result = await evaluate(`(function () {
        var audio = window.bmfm.player.nativeAudio;
        return new Promise(function (resolve) {
          var points = [];
          var timer = setTimeout(function () { finish(); }, 4000);
          function finish() {
            clearTimeout(timer);
            audio.events.removeEventListener('timeupdate', collect);
            resolve(points);
          }
          function collect() {
            if (!audio.snapshot.playing || audio.snapshot.rate !== ${rate}) return;
            points.push({ elapsed: audio.sampledAt, position: audio.snapshot.positionMs });
            if (points.length === 4) finish();
          }
          audio.addEventListener('timeupdate', collect);
        });
      })()`);
      assert.equal(result.length, 4, `Incomplete native samples at ${rate}×: ${JSON.stringify(result)}`);
      const measured = (result[3].position - result[0].position) / (result[3].elapsed - result[0].elapsed);
      assert.ok(Math.abs(measured - rate) < 0.3, `Measured ${measured.toFixed(2)}× for ${rate}×: ${JSON.stringify(result)}`);
      return measured.toFixed(2);
    }
    const fastRate = await sampleRate(1.5);
    const regularRate = await sampleRate(1);
    await evaluate('window.bmfm.player.seek(4600)');
    await waitFor('window.bmfm.player.audio.currentTime >= 4.5');
    const adb = process.argv[nativeTest + 1];
    const serial = process.argv[nativeTest + 2];
    assert.ok(adb && /^emulator-\d+$/.test(serial), 'Pass ADB and the test emulator serial for the media key check');
    execFileSync(adb, ['-s', serial, 'shell', 'input', 'keyevent', '127']);
    await waitFor("window.bmfm.player.state === 'paused' && window.bmfm.player.nativeAudio.paused");
    const pausedPosition = await evaluate('window.bmfm.player.audio.currentTime');
    assert.ok(pausedPosition >= 4.5 && pausedPosition < 9);
    const reload = new URL(tab.url);
    reload.search = '?host=android&compat=1&fixture=media3-reload';
    reload.hash = '/discover';
    await cdp('Page.navigate', { url: reload.href });
    const restored = await waitFor(`(function () {
      if (location.search.indexOf('media3-reload') < 0 || !window.bmfm || !document.getElementById('startupPanel').hidden) return null;
      var app = window.bmfm;
      return { entryId: app.player.activeEntryId, state: app.player.state, position: app.player.audio.currentTime,
        native: Boolean(app.player.nativeAudio), webPaused: document.getElementById('audio').paused };
    })()`);
    assert.equal(restored.entryId, playing.entryId);
    assert.equal(restored.state, 'paused');
    assert.ok(restored.native && restored.webPaused && Math.abs(restored.position - pausedPosition) < 0.25);
    await evaluate('window.bmfm.player.next(true)');
    const next = await waitFor('window.bmfm.player.isPlaying && window.bmfm.player.index === 0');
    assert.equal(next, true);
    await evaluate('window.bmfm.player.seek(3000)');
    await waitFor('window.bmfm.player.audio.currentTime >= 2.95');
    await evaluate('window.bmfm.player.pause()');
    await waitFor("window.bmfm.player.state === 'paused'");
    console.log('PASS Android Media3 local audio, seek, media key pause, WebView reload and queue advance');
    console.log(`PASS Android Media3 native playback speed, 1× measured ${regularRate}× and 1.5× measured ${fastRate}×`);

    async function selectEngine(mode, phase = 'paused') {
      await evaluate("location.hash = '#/settings/playback'");
      await waitFor("Boolean(document.getElementById('audioEngine'))");
      await evaluate(`(function () {
        var select = document.getElementById('audioEngine');
        select.value = ${JSON.stringify(mode)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      return waitFor(`(function () {
        var app = window.bmfm;
        var panel = document.getElementById('startupPanel');
        var endedBoot = panel && panel.hidden;
        if (!app || !endedBoot || app.store.settings.androidPlaybackEngine !== ${JSON.stringify(mode)}
          || app.player.state !== ${JSON.stringify(phase)} || app.player.audio.currentTime < 2.9) return null;
        var isNative = app.player.audio === app.player.nativeAudio;
        if (isNative !== ${JSON.stringify(mode === 'native')}) return null;
        return { entryId: app.player.activeEntryId, state: app.player.state, time: app.player.audio.currentTime };
      })()`);
    }
    const entry = await evaluate('window.bmfm.player.activeEntryId');
    const web = await selectEngine('web');
    const native = await selectEngine('native');
    assert.equal(web.entryId, entry);
    assert.equal(native.entryId, entry);
    assert.ok(Math.abs(native.time - web.time) < 0.3);
    console.log('PASS Android engine switching in both directions retains paused track and seek position');
    await evaluate('window.bmfm.player.resume()');
    await waitFor('window.bmfm.player.isPlaying');
    const continuing = await selectEngine('web', 'playing');
    assert.equal(continuing.entryId, entry);
    const returning = await selectEngine('native', 'playing');
    assert.equal(returning.entryId, entry);
    await evaluate('window.bmfm.player.pause()');
    console.log('PASS Android engine switching preserves active playback intent');
  }
  console.log(await evaluate('JSON.parse(window.BMFMAndroid.bootDiagnostics())'));
} finally {
  client.close();
}
