/**
 * 暂存桌面端前端资源到 windows/.build/app-frontend：
 * - 根目录 index.html、src/、assets/ 是唯一前端来源（不复制安卓工程、node_modules、测试、发行物）
 * - 把根 index.html 中唯一的 app.js 静态 script 入口替换为桌面启动器 boot-windows.js，
 *   并注入 windows.css；桌面入口自身负责在状态快照就绪后再动态 import 一次 app.js。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const windowsDir = path.resolve(here, '..');
const repoRoot = path.resolve(windowsDir, '..');
const outDir = path.join(windowsDir, '.build', 'app-frontend');
const sqliteDir = path.join(windowsDir, '.build', 'sqlite-runtime');

function rmDirSafe(dir) {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * 安卓工程目录嵌在 src/ 下（src/android/），打包器据它生成 APK，和桌面端无关。
 * 必须在这里排掉：只要安卓工程的清单文件在，打包后的 Electron 就会把自己当成安卓构建，
 * 启动时直接走 com.bmfreemusic.app 的清单 XML 而不是主进程，表现为双击后 0x80000003 秒退。
 */
const SKIP_DIR_NAMES = new Set(['android', 'node_modules']);

function copyDir(src, dst, filterFn) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory() && SKIP_DIR_NAMES.has(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (filterFn && !filterFn(s, entry)) continue;
    if (entry.isDirectory()) copyDir(s, d, filterFn);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

/** 打包前硬校验：暂存目录里绝不能出现 AndroidManifest.xml，否则打出来的 exe 一定启动失败 */
function assertNoAndroidManifest(dir) {
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name === 'AndroidManifest.xml') {
        throw new Error(`stage.mjs: 暂存结果里出现了 AndroidManifest.xml（${full}），Electron 打包器会误判平台，已中止`);
      }
    }
  }
}

rmDirSafe(outDir);
fs.mkdirSync(outDir, { recursive: true });

// 1. 静态资源（排除 promo 视频/大文件，只保留图标、logo、封面占位等前端资产）
const assetsSrc = path.join(repoRoot, 'assets');
if (fs.existsSync(assetsSrc)) {
  copyDir(assetsSrc, path.join(outDir, 'assets'), (s) => !/\.(mp4|webm|zip|apk)$/i.test(s));
}

// 1b. Windows 桌面专属应用图标（窗口 / 托盘 / 任务栏 / favicon 统一使用 windows/assets/icon-512.png）
const winIconPng = path.join(windowsDir, 'assets', 'icon-512.png');
if (fs.existsSync(winIconPng)) {
  fs.copyFileSync(winIconPng, path.join(outDir, 'assets', 'icon-512.png'));
}

// 2. src 目录（所有 CSS / JS 唯一来源）
copyDir(path.join(repoRoot, 'src'), path.join(outDir, 'src'));

// 3. manifest（桌面图标引用相对 assets 路径，保持有效）
const manifestFile = path.join(repoRoot, 'manifest.webmanifest');
if (fs.existsSync(manifestFile)) fs.copyFileSync(manifestFile, path.join(outDir, 'manifest.webmanifest'));

// 4. 生成桌面版 index.html
const rootHtmlPath = path.join(repoRoot, 'index.html');
let html = fs.readFileSync(rootHtmlPath, 'utf8');
if (!html.includes('data-entry="./src/js/app.js"')) {
  throw new Error('stage.mjs: 根 index.html 未找到预期的 app.js 入口标签，桌面入口替换失败');
}
html = html.replace('<html lang="zh-CN"', '<html lang="zh-CN" data-platform="windows"');
html = html.replaceAll('href="./assets/logo.svg"', 'href="./assets/icon-512.png"');
html = html.replace(
  'data-entry="./src/js/app.js"',
  'data-entry="./src/js/platform/boot-windows.js"',
);
html = html.replace('</head>', '  <link rel="stylesheet" href="./src/css/windows.css">\n</head>');
fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf8');

const { buildCompatibility } = await import('./build-compat.mjs');
await buildCompatibility({ outfile: path.join(outDir, 'compat.js'), desktop: true });
const { buildRemoteQr } = await import('./build-remote-qr.mjs');
await buildRemoteQr(path.join(outDir, 'remote-qr.js'));

assertNoAndroidManifest(outDir);
fs.mkdirSync(sqliteDir, { recursive: true });
const sqlitePackage = path.join(windowsDir, 'node_modules', 'sql.js');
for (const name of ['sql-wasm.js', 'sql-wasm.wasm']) {
  fs.copyFileSync(path.join(sqlitePackage, 'dist', name), path.join(sqliteDir, name));
}
fs.copyFileSync(path.join(sqlitePackage, 'LICENSE'), path.join(sqliteDir, 'LICENSE'));
console.log(`[stage] desktop frontend ready -> ${outDir}`);
