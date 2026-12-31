// 构建 Windows 安装包：打包 Electron → 放入启动器 → 生成载荷 → 拼成单文件安装程序
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractFile } from '@electron/asar';

const here = path.dirname(fileURLToPath(import.meta.url));
const windowsDir = path.resolve(here, '..');
const repoRoot = path.resolve(windowsDir, '..');
const forgeOut = process.env.BMFM_FORGE_OUT_DIR
  ? path.resolve(process.env.BMFM_FORGE_OUT_DIR)
  : path.join(windowsDir, 'out');
const outApp = path.join(forgeOut, 'BMFreeMusic-win32-x64');
const buildDir = process.argv.includes('--no-release')
  ? path.join(forgeOut, 'installer')
  : path.join(windowsDir, '.build');
const installerSrc = path.join(windowsDir, 'installer');
const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
const VERSION_LABEL = JSON.parse(fs.readFileSync(path.join(windowsDir, 'package.json'), 'utf8')).versionLabel;

const log = (...a) => console.log('[build-installer]', ...a);

function run(cmd, args, cwd, useShell = false) {
  log(cmd, args.join(' '));
  execFileSync(cmd, args, { cwd, stdio: 'inherit', shell: useShell });
}

function compile(src, outFile) {
  const args = [
    '/nologo', '/codepage:65001', '/target:winexe', '/optimize+', '/platform:anycpu',
    '/r:System.dll', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll',
    `/win32icon:${path.join(windowsDir, 'assets', 'icon.ico')}`, `/out:${outFile}`, src,
  ];
  run(csc, args);
  if (!fs.existsSync(outFile)) throw new Error(`编译失败：${outFile}`);
  log('compiled', path.basename(outFile), fs.statSync(outFile).size, 'bytes');
}

// 1. Electron 打包（产出 out/BMFreeMusic-win32-x64，其中 BMFreeMusic.exe 是 Electron 本体）
if (!process.argv.includes('--skip-package')) {
  run('npm', ['run', 'package'], windowsDir, true);
}

// Reused package output must describe the same version as the installer.
const packagedManifest = JSON.parse(
  extractFile(path.join(outApp, 'resources', 'app.asar'), 'package.json').toString('utf8'),
);
const setupSource = path.join(installerSrc, 'setup.cs');
const setupVersion = fs.readFileSync(setupSource, 'utf8').match(/const string Version = "([^"]+)";/)?.[1];
if (packagedManifest.version !== VERSION_LABEL
    || packagedManifest.versionLabel !== VERSION_LABEL
    || setupVersion !== VERSION_LABEL) {
  throw new Error(
    `安装包版本不一致：目标 ${VERSION_LABEL}，应用 ${packagedManifest.version}，显示版本 ${packagedManifest.versionLabel}，安装器 ${setupVersion}`,
  );
}

// 2. 编译启动器
fs.mkdirSync(buildDir, { recursive: true });
const launcherExe = path.join(buildDir, 'launcher.exe');
compile(path.join(installerSrc, 'launcher.cs'), launcherExe);

// 3. 把 Electron 本体改名，原位换成启动器（这样双击 BMFreeMusic.exe 直接可用）
const coreName = 'BMFreeMusic-core.exe';
const electronExe = path.join(outApp, 'BMFreeMusic.exe');
const coreExe = path.join(outApp, coreName);
if (fs.existsSync(electronExe) && !fs.existsSync(coreExe)) {
  fs.renameSync(electronExe, coreExe);
  log('renamed electron ->', coreName);
} else if (fs.existsSync(coreExe)) {
  log('electron core already renamed');
} else {
  throw new Error('未找到 Electron 主程序，先执行 npm run package');
}
fs.copyFileSync(launcherExe, electronExe);
const iconSrc = path.join(windowsDir, 'assets', 'icon.ico');
if (fs.existsSync(iconSrc)) fs.copyFileSync(iconSrc, path.join(outApp, 'bmfm.ico'));
log('launcher installed at', electronExe);

// 4. 生成载荷：BMFMPAY1 + 一条 deflate 流，流内是 [名称长度][名称][原始长度][原始数据]... + 0xFFFFFFFF
const payloadPath = path.join(buildDir, 'payload.bin');
function walk(dir, prefix) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...walk(full, rel));
    else if (entry.isFile()) files.push({ full, rel });
  }
  return files;
}
const files = walk(outApp, '');
log('payload files:', files.length);
let payloadSize = 0;
{
  const deflate = zlib.createDeflateRaw({ level: 6 });
  const sink = fs.createWriteStream(payloadPath);
  const done = new Promise((resolve, reject) => {
    sink.on('finish', resolve);
    sink.on('error', reject);
    deflate.on('error', reject);
  });
  deflate.pipe(sink);
  // 每次都用新 Buffer：流可能还没消费就返回，复用 Buffer 会把前一个长度字段覆盖掉
  const u32 = (value) => {
    const buf = Buffer.alloc(4);
    buf.writeUInt32LE(value, 0);
    return buf;
  };
  let writeError = null;
  deflate.on('error', (err) => { writeError = err; });
  const write = (buf) => new Promise((resolve, reject) => {
    if (writeError) { reject(writeError); return; }
    if (deflate.write(buf)) resolve();
    else deflate.once('drain', resolve);
  });
  await write(Buffer.from('BMFMPAY1', 'ascii'));
  let totalRaw = 0;
  for (const f of files) {
    const raw = fs.readFileSync(f.full);
    const nameBytes = Buffer.from(f.rel, 'utf8');
    await write(u32(nameBytes.length));
    await write(nameBytes);
    await write(u32(raw.length));
    await write(raw);
    totalRaw += raw.length;
  }
  await write(u32(0xFFFFFFFF));
  deflate.end();
  await done;
  payloadSize = fs.statSync(payloadPath).size;
  log('payload', (totalRaw / 1048576).toFixed(1), 'MB raw ->', (payloadSize / 1048576).toFixed(1), 'MB deflate');
}

// 5. 编译安装程序并把载荷拼到尾部：[载荷][uint32 载荷长度][uint32 标志]
const setupExe = path.join(buildDir, 'setup.exe');
compile(setupSource, setupExe);
const finalExe = path.join(buildDir, `BMFreeMusic-${VERSION_LABEL}-win-x64-setup.exe`);
fs.copyFileSync(setupExe, finalExe);
const trailer = Buffer.alloc(8);
trailer.writeUInt32LE(payloadSize, 0);
trailer.writeUInt32LE(0x424d4642, 4);
fs.appendFileSync(finalExe, fs.readFileSync(payloadPath));
fs.appendFileSync(finalExe, trailer);
log('installer', finalExe, (fs.statSync(finalExe).size / 1048576).toFixed(1), 'MB');

// 6. 同步到 Releases
if (!process.argv.includes('--no-release')) {
  const releases = path.join(repoRoot, 'Releases');
  fs.mkdirSync(releases, { recursive: true });
  const released = path.join(releases, path.basename(finalExe));
  fs.copyFileSync(finalExe, released);
  log('released', released);
}
