// 安装包与启动器的源码契约测试：这几处一旦被改回去，双击又会让用户面对「什么都没发生」
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createPackage } from '@electron/asar';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const winRoot = path.resolve(here, '..', '..');
const read = (rel) => fs.readFileSync(path.join(winRoot, rel), 'utf8');

const launcher = read(path.join('installer', 'launcher.cs'));
const setup = read(path.join('installer', 'setup.cs'));
const buildScript = read(path.join('scripts', 'build-installer.mjs'));
const stageScript = read(path.join('scripts', 'stage.mjs'));

const has = (haystack, needle, why) => assert.ok(haystack.includes(needle), why ?? ('缺少：' + needle));
const lacks = (haystack, needle, why) => assert.ok(!haystack.includes(needle), why ?? ('不该出现：' + needle));

test('交互安装等用户确认，且卸载不递归删除用户所选根目录', () => {
  has(setup, 'if (!askUser) StartWorker()');
  has(setup, 'ValidatePath(selectedRoot ?? forcedDir ?? DefaultRoot())');
  has(setup, 'Directory.Move(stage, appDir)');
  lacks(launcher, 'Directory.Delete(root, true)');
});

test('启动器验证写入并同步主进程和 Chromium 的用户目录', () => {
  has(launcher, 'Writable(fallback)');
  has(launcher, 'psi.EnvironmentVariables["BMFM_USER_DATA"] = profile');
  has(launcher, 'WatchStartup(p)');
});

test('启动器会清掉继承来的 ELECTRON_RUN_AS_NODE', () => {
  has(launcher, 'ELECTRON_RUN_AS_NODE');
  has(launcher, 'ScrubEnvironment(psi)');
});

test('启动器在建单实例锁前就把 --user-data-dir 交给 Chromium', () => {
  has(launcher, '--user-data-dir=');
  has(launcher, 'ResolveUserDataDir()');
  has(launcher, 'CreateDirectory(data)');
});

test('启动器只在本机沙箱不可用时才加 --no-sandbox', () => {
  has(launcher, '--bmfm-sandbox-probe');
  has(launcher, 'SandboxOkCode = 42');
  has(launcher, '--no-sandbox');
});

test('启动器带卸载入口，并说明保留用户数据', () => {
  has(launcher, '--uninstall-final');
  has(launcher, '不会被删除');
  has(launcher, 'UninstallFinal');
});

test('安装包是纯用户级安装，不碰 ProgramData', () => {
  // 注释里会提到 ProgramData（解释为什么不用 Squirrel），这里只校验代码路径
  lacks(setup, 'CommonApplicationData');
  has(setup, 'LocalApplicationData');
});

test('载荷魔数在解压流内部读取（载荷整条是 deflate）', () => {
  const inflateIdx = setup.indexOf('new DeflateStream(region');
  const magicIdx = setup.indexOf('ReadExactly(inflate, magic, 8)');
  assert.ok(inflateIdx > 0, '未找到 DeflateStream');
  assert.ok(magicIdx > inflateIdx, '魔数必须在 DeflateStream 之后读取');
});

test('静默安装失败不弹模态框', () => {
  has(setup, 'Environment.ExitCode = 6');
  has(setup, 'if (silent)');
});

test('载荷写入不复用同一个 Buffer', () => {
  has(buildScript, 'const u32 = (value) =>');
  lacks(buildScript, 'header.writeUInt32LE');
});

test('桌面暂存目录排除安卓工程并硬校验', () => {
  has(stageScript, 'SKIP_DIR_NAMES');
  has(stageScript, 'AndroidManifest.xml');
  has(stageScript, 'assertNoAndroidManifest');
});

test('Windows 安装器与应用使用同一候选版本，已发布版本允许落后', () => {
  const pkg = JSON.parse(read('package.json'));
  const { windows } = JSON.parse(read('../latest.json'));
  assert.ok(windows.current.localeCompare(pkg.version, undefined, { numeric: true }) <= 0);
  assert.equal(pkg.versionLabel, pkg.version);
  has(read(path.join('main', 'types.ts')), `WINDOWS_VERSION = '${pkg.version}'`);
  has(setup, `const string Version = "${pkg.version}"`);
  has(buildScript, "const VERSION_LABEL = JSON.parse(fs.readFileSync(path.join(windowsDir, 'package.json'), 'utf8')).versionLabel");
});


test('安装脚本在编译前拒绝重用旧版 Electron 载荷', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bmfm-installer-version-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'fixture');
  const resources = path.join(root, 'BMFreeMusic-win32-x64', 'resources');
  fs.mkdirSync(source);
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({
    version: '0.0.1', versionLabel: '0.0.1',
  }));
  await createPackage(source, path.join(resources, 'app.asar'));

  const result = spawnSync(process.execPath, [
    path.join(winRoot, 'scripts', 'build-installer.mjs'), '--skip-package', '--no-release',
  ], {
    env: { ...process.env, BMFM_FORGE_OUT_DIR: root },
    encoding: 'utf8',
    windowsHide: true,
  });

  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /安装包版本不一致.*应用 0\.0\.1/);
  assert.equal(fs.existsSync(path.join(root, 'installer')), false);
});
