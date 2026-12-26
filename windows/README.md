# BM Free Music · Windows 桌面版

基于 **Electron** 的 Windows 原生桌面播放器（预览版 `0.1.0-preview.3`）。按 `问题.md` 第 5 节方案实现：复用项目已有的 Google Material 设计前端（亮色 / 暗色 / 跟随系统主题、歌单迁移、多平台音源、歌词与全屏播放器），但使用**独立的桌面存储、文件与下载层**，并与安卓版解耦。

## 一、能力与边界

| 领域 | Windows 版实现 |
| --- | --- |
| 页面加载 | 自定义安全协议 `bmfm://app/`（standard / secure / supportFetchAPI / stream），不使用 `file://` 直载页面，不做纯网页包装 |
| 网络反代 | 主进程 `Gateway` 提供 `/api/raw`、`/api/stream`（Range 透传）、`/api/img`、`/api/health`；严格校验公网 http/https，拦截内网 / 环回 / 链路本地 / 元数据地址（SSRF） |
| 账号存储 | 与状态文件分离写入 `accounts.json`；备份导出可含账号但经单独确认，导入需校验 |
| 本地音频 | 以稳定 `fileId` 引用，通过 `bmfm://app/api/local?id=<fileId>` 按字节流播放（支持 Range 206 / ETag / If-Range / 416），**不使用 `blob:` 临时地址或写死绝对路径**；文件移动后可重新定位，歌单与喜欢不变 |
| 音频队列 | 全窗口只有一个 `<audio>` 元素（`player` 唯一实例）；托盘、系统媒体键（`Media Session`）都只向该实例发送播放 / 暂停 / 上一首 / 下一首指令 |
| 后台与托盘 | 最小化 / 关闭到托盘后音频持续播放；播放时使用 `powerSaveBlocker` 防止系统休眠中断；托盘菜单含播放/暂停、上一首、下一首、显示主窗口、退出 |
| 关闭行为 | 首次关闭弹原生询问框：最小化到托盘继续播放 / 退出并停止播放 / 取消，可勾选「记住我的选择」；之后可在「设置 → 数据 → Windows 桌面」随时修改 |
| 下载 | 主进程流式写入目标目录 `.part` 文件，完成后原子改名，登记 `fileId` 后写入「我下载的」，重启后可用性自动校验；下载目录可自选，**卸载不会删除用户下载目录** |
| 数据一致性 | `state.json` 原子写入（临时文件 + rename），每次写入前把上一份良好状态保存为 `state.last-good.json`（损坏自动回退）；写入队列串行化，`revision + clientId + seq` 拒绝过期会话覆盖；导入前自动创建回滚快照（保留最近 5 份），失败可一键回滚 |
| 安卓备份兼容 | 可直接读取安卓版 JSON 备份；自动过滤桌面不支持的源（聚合站等）、安卓桌面歌词设置、`proxyPrefix`、`blob:` 临时 URL 与安卓下载任务/路径，并在导入确认框中说明跳过项 |
| 更新检查 | 只识别 GitHub Releases 中的 **Windows 专用清单/安装包**，绝不会下载安卓 APK 当成桌面更新；未找到桌面包时提示前往 Release 页面 |
| 明确不做 | 安卓小组件、桌面悬浮歌词（导入备份时自动关闭桌面歌词设置）、B 站直播专区 |

## 二、安全模型

- 窗口：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`、关闭拼写检查，拒绝一切权限请求（摄像头/麦克风/定位等），拦截 `window.open` 与非 `bmfm://app` 导航。
- `preload/main.cjs` 只暴露白名单方法到 `window.bmfmDesktop`（不含 `ipcRenderer`、`require`、`process`）。
- 主进程每个特权 IPC 都执行 `assertTrusted(event)`：校验 `event.senderFrame.url` 必须以 `bmfm://app/` 开头，且调用窗口必须是主窗口；非受信页面即使拿到 `ipcRenderer` 调用也会被拒绝。
- 自定义协议静态目录做规范化校验，阻止 `..` / `%2e%2e` 路径穿越，拒绝非 `app` host。

## 三、目录结构

```
windows/
├── package.json            # Windows 子工程（独立依赖与脚本，不影响安卓/Web）
├── tsconfig.json           # 编译主进程 TS → windows/dist（非隐藏目录；Electron 打包器会忽略 .build 这类隐藏目录）
├── forge.config.ts         # Electron Forge + Squirrel.Windows 打包配置（白名单忽略非运行文件）
├── main/
│   ├── index.ts            # 用户数据目录解析、单实例锁、BrowserWindow、IPC 白名单、电源保持、退出落盘
│   ├── protocol.ts         # bmfm:// 协议特权注册与静态文件 / API 分发
│   ├── types.ts            # 共享类型、能力声明、版本号
│   └── services/
│       ├── gateway.ts      # /api/raw /api/stream /api/img 反代、SSRF 防护、/api/local 文件字节流
│       ├── state.ts        # StateService：原子写、last-good 快照、账号分离、串行队列、导入回滚
│       ├── library.ts      # LibraryService：fileId 映射、移动重定位、下载任务 .part→rename、偏好
│       ├── shell.ts        # ShellController：托盘、关闭询问框、后台播放与防休眠
│       └── updater.ts      # 仅 Windows 更新检查与外链白名单
├── preload/
│   └── main.cjs            # contextBridge 白名单 API
├── scripts/
│   ├── stage.mjs           # 把 Web 前端同步到 .build/app-frontend（注入桌面启动入口、覆盖窗口/托盘图标）
│   └── build-installer.mjs # 打包 → 套启动器 → 生成载荷 → 拼出单文件安装程序
├── installer/
│   ├── launcher.cs         # 启动器源码（沙箱探测、user-data-dir、参数转发、卸载）
│   └── setup.cs            # 安装程序源码（用户级安装、快捷方式、卸载登记、载荷解包）
├── dist/                   # tsc 编译产物（asar 内入口为 dist/index.js）
├── assets/                 # icon.ico / icon.png / icon-512.png / tray.png
└── tests/
    ├── unit/*.test.mjs      # 纯 Node 单元测试（State/Library/Gateway/Updater/Windows Bridge）
    ├── run-e2e.mjs          # 真实 Electron 两轮（首次启动+重启）端到端驱动
    └── e2e/in-app-runner.cjs# 在真实 BrowserWindow 内执行断言（含真实本地音频播放与托盘续播）
```

前端共享代码中的桌面适配位于 `../src/js/platform/`（`detect.js`、`windows.js`、`boot-windows.js`、`windows-ui.js`）以及 `../src/js/views/settings.js` 中的 Windows 专属分组（关闭行为、下载目录、配置目录定位、桌面更新检查、备份说明）。

## 四、运行与构建

环境要求：Node.js ≥ 20，Windows x64。首次进入本目录执行 `npm install`（若已存在 `node_modules` 可跳过）。

```powershell
# 开发运行（编译主进程 + 同步前端后启动 Electron）
npm start

# 仅类型检查
npm run typecheck

# 纯 Node 单元测试（State / Library / Gateway / Updater / Bridge）
npm run test:unit

# 真实 Electron 端到端测试（连续两轮进程，验证持久化与重启恢复）
npm run test:e2e

# 只打包可运行目录 → out/BMFreeMusic-win32-x64/
npm run package

# 生成单文件安装程序 → .build/，并在 Releases/ 留一份
npm run installer
```

> 构建机注意（普通使用者可忽略）：
> - Shell 里若残留 `ELECTRON_RUN_AS_NODE=1`（部分工具链会注入），Electron 会按纯 Node 运行并立即退出，构建/测试前先清掉该变量（启动器也会替子进程清掉它）。
> - 打包器只认**非隐藏**输出目录，主进程编译产物必须落在 `dist/`。
> - `npm run installer` 依赖 `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`（Windows 自带）编译启动器与安装程序，不需要额外装 .NET SDK。

### 端到端测试说明

`npm run test:e2e` 会：
1. 启动真实 Electron 窗口（加载 `bmfm://app/index.html`），验证窗口隔离、IPC 来源拒绝、协议防穿越、`state.json` 与 `accounts.json` 分离落盘。
2. 生成两段正弦波 WAV 并注册到曲库，通过 `bmfm://app/api/local?id=...` 验证 HTTP Range `206` / 越界 `416`，并让唯一 `<audio>` **真实播放**。
3. 将窗口隐藏到托盘约 1 秒，断言音频 `currentTime` 持续增长（未暂停），再恢复窗口。
4. 移动磁盘上的音频文件，验证原 `fileId` 报缺失；重新定位后 `fileId` 不变并恢复可用；验证下载接口拒绝内网地址。
5. 退出并用同一 `userData` 目录启动第二轮进程，验证设置与账号从磁盘恢复、桌面净化器剔除聚合站设置。

> 测试默认把临时 `userData` 放在 `--out` 指定目录内（不放在系统 `%TEMP%`，避免部分机器 `%TEMP%` ACL 导致 Chromium `process_singleton_win` 创建锁文件报 Error 5），并显式传递 `--user-data-dir` 给 Chromium。打包后的安装包 exe 也可通过 `BMFM_E2E=1` 与 `BMFM_E2E_RUNNER=<in-app-runner.cjs 绝对路径>` 环境变量配合 `--user-data-dir=<临时目录>` 跑同一套验收。

## 五、启动器与安装包

安装包**不是** Electron Forge 自带的 Squirrel 生成的。Squirrel 在这台机器上有两处硬伤：

- 交互式安装（双击）会尝试写 `C:\ProgramData\<名字>`，没有管理员权限就直接失败：
  `Installation has failed — Unable to write to C:\ProgramData\...`（之前用 `--silent` 测过所以没暴露）；
- 它生成的快捷方式固定指向 Electron 本体，无法在 Chromium 沙箱被安全软件拦截的机器上补启动参数。

现在拆成两部分：

**1. 启动器 `BMFreeMusic.exe`**（`installer/launcher.cs`，csc 编译，约 11 KB）——双击入口：

- 用 `--bmfm-sandbox-probe` 探一次本机 Chromium 沙箱能否工作，结果缓存在 `%LocalAppData%\BMFreeMusic\launch-mode.txt`；不可用才补 `--no-sandbox`，可用时保持沙箱。
- 先建好用户数据目录，再把 `--user-data-dir` 交给 Chromium（顺序见第六节第 5 条）。
- 清掉继承来的 `ELECTRON_RUN_AS_NODE`，否则主程序会退化成纯 Node 秒退。
- 原样转发调用方参数（`--user-data-dir`、`--wait`、自动化测试参数都照传）。
- `--uninstall` 卸载：删程序目录与快捷方式、清卸载登记，**保留** `%APPDATA%\BMFreeMusic` 用户数据。

**2. 安装程序**（`installer/setup.cs`）——单文件 exe，尾部挂着压缩载荷（`BMFMPAY1` + 一条 deflate 流）：

- 装到 `%LocalAppData%\BMFreeMusic\app`，不写 `ProgramData`，不需要管理员权限；
- 创建桌面与开始菜单快捷方式（都指向启动器）、登记「设置 → 应用」里的卸载项；
- 快捷方式或登记失败只作为警告提示，程序文件已装好仍然可用；
- `--silent`（或 `/S`）静默安装，失败时写 `BMFM_SETUP_TRACE` 指定的日志并以退出码 6 结束，不弹框。

安装后的目录：

| 路径 | 内容 |
| --- | --- |
| `%LocalAppData%\BMFreeMusic\app\BMFreeMusic.exe` | 启动器（双击这个） |
| `%LocalAppData%\BMFreeMusic\app\BMFreeMusic-core.exe` | Electron 本体，由启动器拉起，别直接双击 |
| `%LocalAppData%\BMFreeMusic\app\resources\app-frontend` | 前端资源（stage.mjs 暂存结果） |
| `%LocalAppData%\BMFreeMusic\launch-mode.txt` | 沙箱探测结果缓存 |

- **安装包未配置代码签名证书**，首次运行如出现 SmartScreen 提示，选择「更多信息 → 仍要运行」即可。
- 卸载：`"...\app\BMFreeMusic.exe" --uninstall`，或「设置 → 应用 → BM Free Music → 卸载」。
- 用户数据目录（卸载不会删除音乐目录）：
  - `%AppData%\BMFreeMusic\data\state.json`（歌单、喜欢、设置、队列、历史）
  - `%AppData%\BMFreeMusic\data\accounts.json`（平台账号 Cookie）
  - `%AppData%\BMFreeMusic\data\state.last-good.json`（上一份良好快照）
  - `%AppData%\BMFreeMusic\data\files.json`（本地文件 `fileId` → 路径登记表）
  - 下载目录：默认用户「下载」目录下的 `BMFreeMusic`，可在设置中更改；卸载不会删除。

## 六、启动排错

双击后没有任何窗口时，按下面顺序定位（每一步都能自己验证）：

1. **看有没有提示框**：界面启动失败会弹原生框「BM Free Music 没能正常启动」，里面的原因文字直接说明是数据目录、界面加载还是渲染进程的问题，按钮可重试、打开数据目录或退出。
2. **看启动轨迹**：`%AppData%\BMFreeMusic\boot-trace.log` 每行带时间戳。
   - 只有 `module-loaded` 一行：主进程起来了，界面没起来，对应提示框里的「界面启动失败 / 加载失败」。
   - **一行都没有**：主进程 JS 根本没执行，说明 Electron 运行时在本机就没跑起来（见第 4 条），这属于运行环境问题，不是应用逻辑问题。
3. **看打包内容有没有被污染**：打包前 `scripts/stage.mjs` 会硬校验暂存目录里不存在 `AndroidManifest.xml`。安卓工程位于 `src/android/`，一旦被同步进桌面前端，Electron 打包器会把包误判为安卓构建，表现为双击后以 `0x80000003` 秒退且不生成任何日志——现在这条路径已被排除，构建阶段也会直接报错中止。
4. **Electron 运行时在本机起不来**：Electron 33（Chromium 130）的沙箱进程被安全软件拦截时会立即以 `0xC0000005` / `0x80000003` 退出，连 `electron --version` 都拿不到输出。启动器会探到这种情况并自动补 `--no-sandbox`，所以双击应当照常出窗口；如果还想恢复沙箱，把程序目录加入安全软件信任后删掉 `%LocalAppData%\BMFreeMusic\launch-mode.txt` 让它重新探测。
5. **双击后什么都不发生、进程退出码是 0**：这是「用户数据目录还不存在时 Chromium 建单实例锁失败」导致的——`requestSingleInstanceLock()` 返回 false，主进程当成「已有实例」自行退出。启动器已负责先建目录并把 `--user-data-dir` 交给 Chromium；手工用 `BMFreeMusic-core.exe` 直接启动时同样要带这个参数。

> 开发机上排查可以直接用 `node tests/run-e2e.mjs --exe out/BMFreeMusic-win32-x64/BMFreeMusic.exe`，它会用独立 `userData` 与 `--no-sandbox` 拉起真实窗口并跑完 21 项断言；手动双击产生的现象与它一致，但手动双击遇到上述安全软件拦截时不会给出有效日志。

## 七、免责声明

与主项目一致：本软件仅作网络音乐聚合播放与本地文件管理工具，音源数据来自各公开音乐站点接口，版权归原平台与权利人所有；账号 Cookie 仅保存在本机，请妥善保管。请仅在有权限的情况下下载与迁移歌单。
