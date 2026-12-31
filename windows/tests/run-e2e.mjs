/**
 * Windows E2E 外部驱动：启动真实 Electron（开发态或打包后的 exe），跑两个进程（首次写入 + 重启一致性）。
 * 用法：
 *   node tests/run-e2e.mjs                 # 对开发态 electron . 运行（前置 npm run build）
 *   node tests/run-e2e.mjs --exe <path>    # 对打包后的 BMFreeMusic.exe 运行
 *   --out <dir>                          # 输出结果与截图目录（默认 windows/.build/e2e-out）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startWebDavFixture } from './e2e/webdav-fixture.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const windowsRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const argVal = (flag, def) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const exeArg = argVal('--exe', '');
const legacyCheckpoint = args.includes('--legacy-checkpoint');
const outDir = path.resolve(argVal('--out', path.join(windowsRoot, '.build', 'e2e-out')));
fs.mkdirSync(outDir, { recursive: true });

const runnerPath = path.join(__dirname, 'e2e', 'in-app-runner.cjs');
const userData = fs.mkdtempSync(path.join(outDir, 'userData-'));
const dataDir = path.join(userData, 'data');
fs.mkdirSync(dataDir);
const track = (id) => ({ source: 'local', id, key: 'local:' + id, name: id });
const [a, b, c] = ['A', 'B', 'C'].map(track);
const primary = {
  schema: 1, revision: 7, seq: 7, savedAt: Date.UTC(2025, 0, 2), clientId: 'fixture',
  state: {
    queue: [a, b, a, c], queueIndex: 2,
    playlists: ['p1', 'p2'].map((id) => ({ id, name: '同名歌单', tracks: [a, b] })),
    recent: Array.from({ length: 100 }, (_, i) => ({ ...track('history-' + i), playedAt: 1000 - i })),
  },
};
const lastGood = {
  ...primary, revision: 6, savedAt: Date.UTC(2025, 0, 1),
  state: { ...primary.state, queue: [b], queueIndex: 9, settings: { cookie: 'older-backup-secret' } },
};
fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify(primary));
fs.writeFileSync(path.join(dataDir, 'state.last-good.json'), JSON.stringify(lastGood));
fs.writeFileSync(path.join(dataDir, 'accounts.json'), JSON.stringify({
  accounts: { netease: { cookie: 'legacy-fixture-cookie' } },
}));
// Windows ProcessSingleton 在某些机器 %TEMP% ACL 下创建锁文件会 Access Denied(Error 5)，默认放到输出目录内
try { fs.chmodSync(userData, 0o700); } catch { /* noop */ }
const musicDirHint = path.join(outDir, 'music');

let electronPath = '';
if (exeArg) {
  electronPath = path.resolve(exeArg);
} else {
  electronPath = require('electron');
}
if (!fs.existsSync(electronPath)) {
  console.error('找不到 Electron 可执行文件：' + electronPath);
  process.exit(1);
}

console.log(`[E2E driver] target=${electronPath}`);
console.log(`[E2E driver] userData=${userData}`);
console.log(`[E2E driver] outDir=${outDir}`);
const dav = args.includes('--webdav') ? await startWebDavFixture(outDir, argVal('--openssl', 'openssl')) : null;
const davEndpoint = dav?.endpoint || argVal('--webdav-endpoint', '');
const davCertificate = dav?.certificate || argVal('--webdav-certificate', '');

function runPass(passNum) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      BMFM_E2E: '1',
      BMFM_USER_DATA: userData,
      BMFM_E2E_OUT: outDir,
      BMFM_E2E_PASS: String(passNum),
      BMFM_E2E_LEGACY_CHECKPOINT: legacyCheckpoint ? '1' : '0',
      BMFM_E2E_RUNNER: runnerPath,
      BMFM_E2E_START_HIDDEN: '0',
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      NO_PROXY: '*',
      no_proxy: '*',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    if (davEndpoint) {
      env.BMFM_E2E_WEBDAV_ENDPOINT = davEndpoint;
      if (davCertificate) env.NODE_EXTRA_CA_CERTS = davCertificate;
      env.BMFM_E2E_WEBDAV_EXPECT_TRACK = argVal('--expect-webdav-track', '');
      if (dav) env.BMFM_E2E_PRIVATE_LIBRARY = dav.libraryEndpoint;
    }
    fs.mkdirSync(userData, { recursive: true });
    const binArgs = [
      ...(exeArg ? [] : ['.']),
      `--user-data-dir=${userData}`,
      '--autoplay-policy=no-user-gesture-required',
      '--disable-gpu-sandbox',
      '--no-sandbox',
      `--disk-cache-dir=${path.join(userData, 'Cache')}`,
    ];
    const child = spawn(electronPath, binArgs, { cwd: windowsRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* noop */ }
    }, 90000);
    child.on('close', (code) => {
      clearTimeout(timer);
      fs.writeFileSync(path.join(outDir, `electron-pass${passNum}.log`), `EXIT=${code}\n--- STDOUT ---\n${stdout}\n--- STDERR ---\n${stderr}`);
      let result = null;
      const rFile = path.join(outDir, `e2e-pass${passNum}.json`);
      if (fs.existsSync(rFile)) result = JSON.parse(fs.readFileSync(rFile, 'utf8'));
      resolve({ code, result });
    });
  });
}

let p1;
let p2;
try {
  p1 = await runPass(1);
  if (legacyCheckpoint && p1.result?.ok) {
    // This new, isolated profile represents a renderer using the former checkpoint backend.
    fs.renameSync(path.join(dataDir, 'playback.sqlite'), path.join(dataDir, 'test-original-playback.sqlite'));
  }
  p2 = p1.result ? await runPass(2) : { code: -1, result: null };
} finally {
  await dav?.close();
}

const ok1 = p1.code === 0 && p1.result?.ok;
const ok2 = p2.code === 0 && p2.result?.ok;
const summary = { ok: ok1 && ok2, pass1: p1.result, pass2: p2.result, exitCodes: [p1.code, p2.code], outDir, userData };
fs.writeFileSync(path.join(outDir, 'e2e-summary.json'), JSON.stringify(summary, null, 2));

console.log('\n================ E2E SUMMARY ================');
for (const pr of [p1.result, p2.result]) {
  if (!pr) { console.log('  (缺少进程内结果文件)'); continue; }
  for (const s of pr.steps) console.log(`  ${s.ok ? 'PASS' : 'FAIL'} [p${pr.pass}] ${s.name}`);
}
console.log(`exit codes: pass1=${p1.code}, pass2=${p2.code}`);
console.log(`RESULT: ${summary.ok ? 'ALL PASS' : 'FAILED'}`);
process.exit(summary.ok ? 0 : 1);
