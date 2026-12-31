import type { ForgeConfig } from '@electron-forge/shared-types';
import path from 'node:path';
import fs from 'node:fs';

// 默认走 npmmirror 的 Electron 二进制镜像（避免 GitHub Releases 直连超时）；已自定义 ELECTRON_MIRROR 时不覆盖
process.env.ELECTRON_MIRROR = process.env.ELECTRON_MIRROR || 'https://cdn.npmmirror.com/binaries/electron/';

/**
 * Electron Forge 配置：Squirrel.Windows x64 安装包。
 * asar 采用严格白名单（package.json + 编译后的 .build/main/** + preload/**）；
 * 前端页面通过 extraResource 打到 resources/app-frontend，绝不包含安卓工程、APK、out 旧包、构建工具链或 node_modules。
 */
const here = path.join(__dirname, '.build');
const windowsRoot = path.resolve(__dirname);
const packagedIcon = path.resolve(windowsRoot, 'assets', 'icon.ico');
const localZipDir = process.env.BMFM_ELECTRON_ZIP_DIR || path.join(here, 'electron-zip');
const electronZipDir = fs.existsSync(localZipDir) ? localZipDir : undefined;

const config: ForgeConfig = {
  ...(process.env.BMFM_FORGE_OUT_DIR ? { outDir: path.resolve(process.env.BMFM_FORGE_OUT_DIR) } : {}),
  hooks: {
    // 打包后校验 asar 内入口与 preload 都存在，避免忽略规则误漏编译文件导致安装包静默无法启动
    postPackage: async (_forgeConfig, opts) => {
      for (const outDir of opts.outputPaths) {
        const asarPath = path.join(outDir, 'resources', 'app.asar');
        for (const file of ['sql-wasm.js', 'sql-wasm.wasm', 'LICENSE']) {
          if (!fs.existsSync(path.join(outDir, 'resources', 'sqlite-runtime', file))) {
            throw new Error(`[postPackage] 缺少 SQLite 运行时文件 ${file}`);
          }
        }
        if (!fs.existsSync(asarPath)) throw new Error(`[postPackage] 缺少 app.asar: ${asarPath}`);
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const asar = require('@electron/asar') as { listPackage: (p: string) => string[] };
        const list = asar.listPackage(asarPath).map((s) => s.replace(/\\/g, '/'));
        const need = ['/package.json', '/dist/index.js', '/dist/protocol.js', '/preload/main.cjs'];
        for (const n of need) {
          if (!list.some((p) => p === n || p.endsWith(n))) {
            throw new Error(`[postPackage] app.asar 缺少必要入口文件 ${n}（现有 ${list.length} 项）`);
          }
        }
      }
    },
  },
  packagerConfig: {
    name: 'BMFreeMusic',
    executableName: 'BMFreeMusic',
    appVersion: JSON.parse(fs.readFileSync(path.join(windowsRoot, 'package.json'), 'utf8')).version,
    ...(electronZipDir ? { electronZipDir } : {}),
    asar: true,
    icon: packagedIcon,
    extraResource: [path.join(here, 'app-frontend'), path.join(here, 'sqlite-runtime')],
    // 严格白名单 asar：只放 package.json、编译后的 .build/main、preload；前端走 extraResource。
    ignore: (filePath: string) => {
      if (!filePath) return false;
      const s = filePath.replace(/\\/g, '/');
      if (s === '' || s === '/' || s === '/package.json') return false;
      if (s === '/preload' || s.startsWith('/preload/')) return false;
      if (s === '/dist' || s.startsWith('/dist/')) return false;
      return true;
    },
  },
  /**
   * 不再使用 Electron Forge 自带的 Squirrel 打包器：
   * Squirrel 的交互式安装会尝试写 C:\ProgramData\<名字>，无管理员权限时直接报
   * 「Unable to write to ...」，而且它生成的快捷方式固定指向 Electron 本体，
   * 无法在 Chromium 沙箱被安全软件拦截的机器上补启动参数。
   * 安装包改由 scripts/build-installer.mjs 生成（纯用户级安装 + 自带启动器）。
   */
  makers: [],
};

export = config;
