import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { legacyFixture } from './fixtures-v3.mjs';

const [adb, serial] = process.argv.slice(2);
assert.ok(adb && /^emulator-\d+$/.test(serial), 'Pass the ADB executable and a disposable emulator serial');
const app = 'com.bmfreemusic.app';

function run(args, input) {
  const result = spawnSync(adb, ['-s', serial, ...args], { input, encoding: 'utf8', maxBuffer: 4_000_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function shell(command, input) {
  return run(['shell', '-T', `run-as ${app} sh -c "${command}"`], input);
}

const marker = shell('if test -e databases/library.db || test -e files/BMFreeMusic/bmfm_config.json || test -e shared_prefs/bmfm_store.xml; then echo EXISTING; else echo EMPTY; fi');
assert.equal(marker, 'EMPTY', 'Use a fresh debug install in the disposable emulator');
shell('mkdir -p files/BMFreeMusic files/library-backups shared_prefs');

const newest = { ...legacyFixture(), _savedAt: 1700000090000, accounts: { fixture: { cookie: 'fixture-only' } } };
shell('tee files/BMFreeMusic/bmfm_config.json', JSON.stringify(newest));
const older = { ...legacyFixture(4), _savedAt: 1700000000000, accounts: { fixture: { cookie: 'older-fixture-only' } } };
const escaped = JSON.stringify(older).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
shell('tee shared_prefs/bmfm_store.xml', `<?xml version='1.0' encoding='utf-8' standalone='yes' ?><map><string name="state_json">${escaped}</string></map>`);
for (let i = 1; i <= 8; i++) {
  const id = '2020-01-0' + i;
  const createdAt = Date.parse(id + 'T00:00:00Z');
  shell('tee files/library-backups/daily-' + id + '.json', JSON.stringify({
    backupSchemaVersion: 1, appVersion: '2.3.0', createdAt, state: legacyFixture(4),
  }));
}
console.log('Seeded two legacy library fixtures in the disposable Android emulator');
