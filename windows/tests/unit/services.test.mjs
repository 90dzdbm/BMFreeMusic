import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const winRoot = path.resolve(here, '..', '..');
const stateMod = require(path.join(winRoot, 'dist', 'services', 'state.js'));
const libMod = require(path.join(winRoot, 'dist', 'services', 'library.js'));
const gwMod = require(path.join(winRoot, 'dist', 'services', 'gateway.js'));
const updMod = require(path.join(winRoot, 'dist', 'services', 'updater.js'));

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `bmfm-win-${tag}-`));
}

/** 生成 1 秒 8kHz 单声道 PCM WAV（主进程只看字节数与扩展名，E2E 里 Chromium 真解码） */
export function makeTinyWav(seconds = 1, freq = 440) {
  const rate = 8000;
  const n = Math.floor(rate * seconds);
  const dataSize = n * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 12000), 44 + i * 2);
  return buf;
}

test('StateService: 原子写 state.json 与 accounts.json 分离、串行防过期、重启读取一致', async () => {
  const dir = tmpDir('state');
  const s1 = new stateMod.StateService(dir);
  const r1 = await s1.saveState({ schema: 1, baseRevision: 0, seq: 1, clientId: 'c1', state: { settings: { volume: 0.5 }, accounts: { netease: 'MUSIC_U=abc' } } });
  assert.equal(r1.ok, true);
  const diskState = JSON.parse(fs.readFileSync(s1.statePath, 'utf8'));
  const diskAcc = JSON.parse(fs.readFileSync(s1.accountsPath, 'utf8'));
  assert.equal('accounts' in diskState.state, false, 'state.json 不应写入明文账号');
  assert.equal(diskAcc.accounts.netease, 'MUSIC_U=abc');
  assert.equal(diskState.revision, 1);

  // 同 client 旧 seq 拒绝；新 client 旧 baseRevision 拒绝
  const staleSeq = await s1.saveState({ schema: 1, baseRevision: 1, seq: 1, clientId: 'c1', state: { settings: { volume: 0.1 } } });
  assert.equal(staleSeq.ok, false); assert.equal(staleSeq.stale, true);
  await s1.saveState({ schema: 1, baseRevision: 1, seq: 2, clientId: 'c1', state: { settings: { volume: 0.8 }, accounts: { netease: 'MUSIC_U=abc' } } });
  const staleBase = await s1.saveState({ schema: 1, baseRevision: 1, seq: 1, clientId: 'c2', state: { settings: { volume: 0.0 } } });
  assert.equal(staleBase.ok, false, '旧基线新会话不得覆盖新状态');

  // 新实例读取（重启）
  const s2 = new stateMod.StateService(dir);
  const snap = s2.loadState();
  assert.equal(snap.state.settings.volume, 0.8);
  assert.equal(snap.accounts.netease, 'MUSIC_U=abc');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('StateService: 损坏自动回退 last-good；导入快照可回滚', async () => {
  const dir = tmpDir('rollback');
  const s = new stateMod.StateService(dir);
  await s.saveState({ schema: 1, baseRevision: 0, seq: 1, clientId: 'c', state: { settings: { volume: 0.3 }, tag: 'good1' } });
  await s.saveState({ schema: 1, baseRevision: 1, seq: 2, clientId: 'c', state: { settings: { volume: 0.6 }, tag: 'good2' } });
  // 再写一次触发 last-good 保存 good2（先落一份 last-good）
  await s.saveState({ schema: 1, baseRevision: 2, seq: 3, clientId: 'c', state: { settings: { volume: 0.7 }, tag: 'good3' } });
  fs.writeFileSync(s.statePath, '{ corrupt not json');
  const rec = s.loadState();
  assert.ok(rec.state && rec.state.settings.volume >= 0.6, '应从 last-good 恢复');
  assert.equal(rec.recoveredFrom, 'state.last-good.json');

  // 恢复快照再导入再回滚
  await s.saveState({ schema: 1, baseRevision: s.revision, seq: 10, clientId: 'c', state: { tag: 'before-import', settings: { volume: 0.42 } } });
  s.createRollbackSnapshot('unit-test');
  await s.saveState({ schema: 1, baseRevision: s.revision, seq: 11, clientId: 'c', state: { tag: 'after-import', settings: { volume: 0.99 } } });
  const rb = s.rollbackLastImport();
  assert.equal(rb.ok, true);
  const after = new stateMod.StateService(dir).loadState();
  assert.equal(after.state.tag, 'before-import');
  assert.equal(after.state.settings.volume, 0.42);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('LibraryService: fileId 稳定映射、移动后重新定位保持 fileId、音乐目录变更不删旧文件', () => {
  const dir = tmpDir('lib');
  const musicA = path.join(dir, 'MusicA');
  const musicB = path.join(dir, 'MusicB');
  fs.mkdirSync(musicA, { recursive: true });
  const lib = new libMod.LibraryService(path.join(dir, 'userData'), { defaultMusicDir: musicA });
  lib.setMusicDir(musicA);

  const songPath = path.join(musicA, '万能青年旅店 - 采石.wav');
  fs.writeFileSync(songPath, makeTinyWav(1));
  const infos = lib.registerPaths([songPath, path.join(musicA, 'not-audio.txt')]);
  assert.equal(infos.length, 1, '非音频文件应被过滤');
  assert.match(infos[0].fileId, /^f_[a-f0-9]{24}$/);
  const fid = infos[0].fileId;
  assert.deepEqual(lib.describeLocalFile(fid, null).ok, true);
  assert.equal(libMod.isPureAudioFilename('a/b.mp3'), false);

  // 移动文件 → 原 fileId 标记缺失 → relocate 保持同一 fileId
  const movedDir = path.join(dir, 'Moved');
  fs.mkdirSync(movedDir, { recursive: true });
  const movedPath = path.join(movedDir, '万能青年旅店 - 采石(已移动).wav');
  fs.renameSync(songPath, movedPath);
  const chkMissing = lib.validateFileIds([fid]);
  assert.equal(chkMissing.existing[fid], false, '文件移动后原映射应报缺失');

  const rel = lib.relocateFile(fid, movedPath);
  assert.equal(rel.ok, true);
  assert.equal(rel.file.fileId, fid, '重新定位必须保持原 fileId 不变');
  assert.equal(lib.validateFileIds([fid]).existing[fid], true);
  assert.equal(lib.describeLocalFile(fid, null).ok, true);

  // 更换音乐目录不删除旧文件
  lib.setMusicDir(musicB);
  assert.equal(fs.existsSync(movedPath), true, '更换音乐目录不得删除已有文件');

  // 关闭行为偏好持久化
  lib.setPreferences({ closeBehavior: 'tray', closePromptShown: true });
  const lib2 = new libMod.LibraryService(path.join(dir, 'userData'), { defaultMusicDir: musicA });
  assert.equal(lib2.getPreferences().closeBehavior, 'tray');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Gateway: SSRF 拦截内网/环回/元数据地址与本地协议，Range 解析正确', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.1.10', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1']) {
    assert.equal(gwMod.isPrivateIp(ip), true, `${ip} 应判为内网地址`);
  }
  assert.equal(gwMod.isPrivateIp('8.8.8.8'), false);
  assert.equal(gwMod.isSafeTargetLiteral('file:///C:/Windows/win.ini'), false);
  assert.equal(gwMod.isSafeTargetLiteral('http://localhost:8080/a.mp3'), false);
  assert.equal(gwMod.isSafeTargetLiteral('http://127.0.0.1/a.mp3'), false);
  await assert.rejects(() => gwMod.assertSafeTarget('https://evil.test/a.mp3', async () => ['169.254.169.254']));
  const okUrl = await gwMod.assertSafeTarget('https://music.163.com/song?id=1', async () => ['1.2.3.4']);
  assert.equal(okUrl.hostname, 'music.163.com');

  assert.deepEqual(gwMod.parseByteRange('bytes=0-99', 1000), { start: 0, end: 99 });
  assert.deepEqual(gwMod.parseByteRange('bytes=900-', 1000), { start: 900, end: 999 });
  assert.equal(gwMod.parseByteRange('bytes=2000-3000', 1000), null);
  assert.equal(gwMod.libraryMime('a.flac'), 'audio/flac');
  assert.equal(gwMod.libraryMime('a.mp3'), 'audio/mpeg');
});

test('Updater: 仅认 Windows 清单与 GitHub 外链，不识别安卓 APK 清单', () => {
  assert.equal(updMod.isAllowedExternalUrl('https://github.com/90dzdbm/BMFreeMusic/releases/tag/windows-v0.1.0-preview.1'), true);
  assert.equal(updMod.isAllowedExternalUrl('https://evil.com/BMFreeMusic/releases'), false);
  assert.equal(updMod.isAllowedExternalUrl('http://github.com/90dzdbm/BMFreeMusic/releases'), false);
  assert.equal(updMod.normalizeManifest({ versionName: '2.1.0', downloadUrl: 'https://github.com/90dzdbm/BMFreeMusic/releases/download/v2.1.0/BMFreeMusic-2.1.0.apk' }), null);
  assert.equal(updMod.normalizeManifest({ version: '9.0.0', apk: 'https://github.com/app.apk' }), null);
  assert.equal(updMod.normalizeManifest({ windows: { version: '3.0.0', downloadUrl: 'https://github.com/90dzdbm/BMFreeMusic/releases/download/v3.0.0/app.apk#direct' } }), null);
  assert.equal(updMod.isWindowsReleasePage('https://github.com/90dzdbm/BMFreeMusic/releases/download/v3.0.0/app.apk'), false);
  assert.equal(updMod.isWindowsInstallerUrl('https://github.com/90dzdbm/BMFreeMusic/releases/download/v3.0.0/app%2Eapk'), false);
  const m = updMod.normalizeManifest({ windows: { versionName: '0.2.0-preview.1' } });
  assert.ok(m);
  assert.ok(updMod.compareVersions(m.version, '0.1.0-preview.1') > 0);
  assert.ok(updMod.compareVersions('0.1.0', '0.1.0-preview.1') > 0);
  const unified = updMod.normalizeManifest({ version: '2.1.2', downloadUrl: 'https://github.com/90dzdbm/BMFreeMusic/releases/download/v2.1.2/BMFreeMusic-2.1.2-win-x64-setup.exe' });
  assert.equal(unified.version, '2.1.2');
  assert.equal(updMod.compareVersions(unified.version, '1.0.0'), 1);
  assert.equal(updMod.compareVersions(unified.version, '2.1.2'), 0);
  const realManifest = JSON.parse(fs.readFileSync(path.resolve(winRoot, '../latest.json'), 'utf8'));
  const windows = updMod.normalizeManifest(realManifest);
  assert.equal(windows.downloadUrl, realManifest.windows.downloadUrl);
  assert.equal(updMod.compareVersions(windows.version, '2.3.0'), 0);
  assert.equal(updMod.isWindowsInstallerUrl(realManifest.apk), false);
  assert.equal(updMod.normalizeManifest({ windows: { version: '4.0.0', downloadUrl: realManifest.windows.downloadUrl } }), null);
});
