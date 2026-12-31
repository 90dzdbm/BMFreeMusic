# v3.0.0 验证记录

## A01 基线

- 提交 `98918cd8107af4dfa5dc2fb5da6f9cd8e876bded` 与参考提交一致。
- Windows 10 专业工作站版 19045，Node 24.22.3、npm 11.19.1、Electron 33.4.11、TypeScript 5.6.3。TypeScript `--noEmit` 通过。
- Android 构建使用工作区内的 Temurin 17.0.21。SDK 已有平台 34 和 36、Build Tools 34.0.0、35.0.0、36.0.0。初次检查时 ADB 无连接，主机已配置三个模拟器。
- 旧 APK 脚本使用 aapt2、javac、d8、zipalign、apksigner 并覆盖默认 APK 输出。Windows 的 build 会改写版本控制内的 `windows/dist/` 和本地前端暂存目录。基线单测直接加载现有编译文件，未执行上述构建。

| 命令 | 基线结果 |
| --- | --- |
| `node tests/verify-1.2.3.mjs` | PASS 16 |
| `node tests/verify-1.5.0.mjs` | PASS 13 |
| `node tests/verify-2.1.1.mjs` | FAIL 11，涉及导入、恢复、切歌、进度取消与歌词等 |
| `node tests/verify-2.2.0.mjs` | PASS 9 |
| `node tests/verify-2.2.1.mjs` | PASS 4 |
| `node tests/verify-2.2.2.mjs` | PASS 9 |
| `node tests/verify-2.2.3.mjs` | PASS 6 |
| `node tests/verify-2.3.0.mjs` | PASS 19 |
| `node tests/verify-update-ui.mjs` | FAIL，缺 Windows 启动更新分支 |
| 在 `windows/` 下运行 `node --test tests/unit/*.test.mjs` | PASS 19，FAIL 2，安装版本不一致及 Windows 搜索未排除聚合站 |
| 将 `localFileInfoToTrack()` 输出传给 `resolveTrack()` | FAIL，报 `未知音源 local` |

夹具生成命令为 `node tests/fixtures-v3.mjs <独立输出目录>`。包含旧 JSON、重复队列、100 条历史、10,000 条歌曲、空库、大封面、缺失歌词、损坏备份和程序合成的 WAV。没有上游音乐或用户数据。

## 当前工作树验证

| 场景 | 状态 | 结果 |
| --- | --- | --- |
| 新增离线行为 | PASS | `node tests/verify-3.0.0.mjs` 10 项，含增强 LRC、YRC、时间偏移、凭据清理和共享请求的订阅者取消 |
| v2.3.0 旧行为 | PASS | `node tests/verify-2.3.0.mjs` 19 项 |
| Windows 单测 | PASS | 编译后运行 `node --test windows/tests/unit/*.test.mjs`，22 项通过。安装器、主进程、包元数据及公开 Windows 清单当前版本一致。SQLite 单测模拟 ENOSPC，确认原文件字节不变、内存回滚、重启可读和重试成功 |
| Windows 真实 Electron 双进程 | PASS | 打包后的 x64 程序 36 项。含 SQLite 迁移、更新分流、WebDAV、赞助页 25 个音源、本地播放和重启恢复。证据 `.buildenv/v3-updater-sync-win-verified/e2e-summary.json` |
| Windows SQLite | PASS | Electron 33 使用打包后的 sql.js 1.13.0。夹具验证 100 条历史、两个同名歌单、重复队列、账户分表、旧主库与恢复副本均保留，以及过期写入拒绝。保护副本排除凭据。播放进度仍存原有独立检查点 |
| 浏览器 IndexedDB | PASS | 独立浏览器窗口迁移旧库、重复迁移及事务回滚、拒绝过期写入、保存播放位置、每日备份去重、恢复前保护和过期预览 |
| Windows 搜索窗口 | PASS | 固定响应下 10 次快速导航停止旧代请求，进入设置后页面不被旧结果覆盖。1,100 条结果首屏 18 行、尾部 21 行，延迟追加来源保持分组锚点，返回恢复锚点偏移，双击播放命中末行。关闭连续滚动后每页 50 条。端到端证据同上 |
| Windows 沉浸播放页 | PASS | 打包版连续切换 20 次保持同一播放器、队列条目及暂停位置。合成触摸手势一次触发一次切歌，拖动进度时隔离手势。封面从合成图像取色，亮暗主题下各七张截图见 `.buildenv/v3-layouts-compat-win-packaged/player-*.png` |
| Windows 更新分流 | PASS | `node tests/verify-update-ui.mjs` 与打包 E2E 验证启动检查、手动检查、Windows 装包地址、错误 APK 地址降级至官方发布页、Windows IPC 拒绝 APK、Android 保留原生下载调用，以及失败反馈。GitHub 公开清单包含独立 Windows 安装包地址，测试环境直连 GitHub raw 被重置，更新交互使用固定响应 |
| WebDAV 协议 | PASS | `node --test tests/verify-v3-sync.mjs` 2 项。模拟 412 竞争、连续三轮收敛、墓碑、并发改名、成员新增、认证失败、空间不足、损坏及未知清单、取消和只读 |
| Windows 私人音乐库 | 部分验证 | `node --test tests/verify-v3-private-library.mjs` 两项通过。打包程序以 HTTPS 夹具验证两种协议的连接、按库搜索、Range 音频与合成 WAV 解码、同 ID 跨服务器隔离、加入歌单以及移除后的引用保留。运行 `node windows/tests/run-e2e.mjs --exe <打包 exe> --webdav --openssl <OpenSSL 路径> --out <证据目录>`。该批次 38 项 E2E 通过，证据 `.buildenv/v3-private-win-packaged/e2e-summary.json`。真实 Navidrome 和 Jellyfin 安装实例及 Android 平台仍待联调 |
| WebDAV 平台联调 | PASS | Windows 打包版与 Android 10 模拟器连接同一回环 HTTPS 测试服务。Windows 收藏传入 Android，Android 收藏再传回 Windows。Windows 重启复用日志，暂停保留连接与曲库，断开清除凭据。本机 Windows DPAPI 和 Android Keystore 均已验证。证据 `.buildenv/v3-updater-sync-win-verified/e2e-summary.json`、`.buildenv/v3-dual-dav-android.log` 和 `.buildenv/v3-webdav-android.log` |
| Android Debug APK | PASS | Gradle 构建、安装和启动通过。Android 10 模拟器 API 29、WebView 74.0.3729.185。默认入口自动进入兼容包，显式兼容模式也可启动。两种情况下首页无赞助入口，从设置页打开赞助页显示 28 个总音源 |
| Android 搜索窗口 | PASS | Android 10 模拟器覆盖默认回退与显式兼容入口，1,000 条合成结果首屏挂载 17 行、尾部挂载 19 行。复现时为 WebView 验证脚本加入 `--search-fixture`。证据 `.buildenv/v3-search-android.log` |
| Android 沉浸播放页 | PASS | Android 10 模拟器 WebView 74，在 412×660 可用区域内默认回退和显式兼容均可切换布局 20 次，保留播放实例，关闭和播放按钮位于视口内。旧 WebView 的定位和内边距兼容性已修正。复现时加入 `--player-layouts`。证据 `.buildenv/v3-layouts-android.log` |
| Android SQLite 与备份 | PASS | 两份旧格式曲库的模拟器迁移，1,000 首收藏、100 条历史、同名歌单与重复队列保持。故意写入重复队列 ID 时回滚并保持原库，拒绝过期修订号。强制停止、重启应用后，保存的收藏和独立进度仍在。验证每日备份去重、只留七份以及手动备份去凭据。证据 `.buildenv/v3-android-sqlite-backup.log` 和 `.buildenv/v3-android-sqlite-restart.log` |
| Android Media3 | PASS | Android 10 模拟器验证本地合成音频、拖动、系统媒体键暂停、WebView 重载接回重复队列的同一条目、下一首、1×/1.5× 及双向切换内核保持播放意图。HTML Audio 在原生播放时保持暂停。证据 `.buildenv/v3-android-media3-switch.log` |

Windows 从仓库根目录执行 `npm --prefix windows run build`，再运行 `node windows/tests/run-e2e.mjs --out .buildenv/v3-win-e2e`。验证独立打包文件时，在 PowerShell 将 `BMFM_FORGE_OUT_DIR` 设为工作区内的独立绝对路径，执行 `npm --prefix windows run package`，随后向 E2E 驱动传入 `--exe <打包输出>/BMFreeMusic-win32-x64/BMFreeMusic.exe`。测试生成正弦波 WAV，并对搜索使用合成元数据。旧版路由契约测试保留“清理先于新路由渲染”的断言，允许渲染入口传入返回导航上下文。

Windows WebDAV 测试对 E2E 驱动追加 `--webdav --openssl <OpenSSL 路径>`。双端联调复用 `windows/tests/e2e/webdav-fixture.mjs` 的服务，Windows 传入 `--webdav-endpoint` 和 `--webdav-certificate`，最后一轮追加 `--expect-webdav-track dav-android`。Android 以 `adb reverse` 转发固定端口，在隔离 Debug 构建的本地资源中为 `127.0.0.1` 信任该临时证书，使用 `--webdav-endpoint <测试 HTTPS 地址>` 执行 WebView 测试。应用标准 APK 未包含夹具 CA 或测试网络配置。独立物理设备和不同 WebDAV 服务器软件尚未验证。

Android 构建先从仓库根目录执行 `npm --prefix windows ci` 安装前端兼容包构建依赖。配置 JDK 17 与 Android SDK 平台 36，在 `android/` 执行 `.\gradlew.bat assembleDebug`。本机用缓存的 Gradle 8.11.1、合并本地缓存得到的 Maven 目录和工作区内可写的 JVM 临时目录执行离线构建。产物 `android/build/outputs/apk/debug/BMFreeMusicAndroid-debug.apk` 仍为 2.3.0，使用 Debug 签名。APK 已核对包名 `com.bmfreemusic.app`、minSdk 23 和 targetSdk 34。标准 WebDAV 批次 APK 的 SHA-256 为 `1D859CABCDDF2EDFB14A5E27410B84B616BF136D8EDB58BE74E39AD4F1000D51`。该 APK 在移除测试证书资源后覆盖安装到 Android 10 模拟器，默认回退和显式兼容入口均通过赞助页冒烟。日志见 `.buildenv/v3-webdav-android-standard.log`。

Android WebView 验证只在测试模拟器安装并启动 Debug APK。SQLite 迁移测试在全新安装启动前运行 `node tests/seed-v3-android-library.mjs <ADB 路径> <模拟器序列号>`，写入两份合成旧库及八份旧日备份。用 ADB 将 `localabstract:webview_devtools_remote_<应用 PID>` 转发至本机空闲端口，从仓库根目录运行 `node tests/verify-v3-android-webview.mjs <本机端口> --library-fixture`。随后强制停止并重启测试应用，重新转发后用 `--migrated-library` 验证持久化。普通启动冒烟可省略参数。测试完成后移除转发。

原生播放器回归在可丢弃的测试模拟器执行 `node tests/verify-v3-android-webview.mjs <本机端口> --native-audio <ADB 路径> <模拟器序列号>`。夹具通过应用自己的媒体接口写入合成 WAV，系统暂停由模拟器输入媒体键触发。真机锁屏 30 分钟、旋转重建及原签名覆盖升级仍待验证。

播放布局兼容批次同时重跑原生播放器回归。用实际 Media3 位置事件及对应经过时间替换固定两次采样的倍速断言，1× 和 1.5× 分别测得 1.16× 和 1.50×，采用断言容差 ±0.30×。完整日志位于 `.buildenv/v3-layouts-android.log`。

## 设备与性能

私人音乐库的 Android 验证使用 `tests/verify-v3-android-webview.mjs <端口> --private-library-endpoint <HTTPS 夹具地址>`。隔离 Debug 包信任回环夹具证书，通过 ADB 转发。Android 10 模拟器验证两种协议的连接、页面搜索与 Media3 播放合成 WAV。证据 `.buildenv/v3-private-android-current.log`。标准 Debug 包另外编译通过。夹具验证覆盖协议交互，实际 Navidrome 和 Jellyfin 服务联调仍待执行。

Android 私人曲目持久化通过。先用两种协议的 HTTPS 夹具分别加入本机歌单，再强制停止并重启应用，重新转发 WebView 后运行 `--private-library-reopen`。两条同名曲目的引用保持独立，选中的曲目重新取链后可播放。通过界面移除所属服务器后保留歌单条目，并在尝试播放时进入错误状态。证据 `.buildenv/v3-private-android-reopen.log`。

Windows 开发构建追加私人音乐库的分页、封面和失效授权验证。用真实 HTTPS 回环连接两种协议夹具，每页一首逐页打开专辑与歌单，验证顺序及终页，读取封面并确认失效凭据被拒绝。双进程记录见 `.buildenv/v3-private-pagination/e2e-summary.json`。协议字段参考 [OpenSubsonic API](https://opensubsonic.github.io/docs/api-reference/) 和 [Jellyfin SDK](https://github.com/jellyfin/jellyfin-sdk-typescript)。

C03 在线歌词缓存部分通过。Chromium 回环网页重载后读回 IndexedDB 中的合成歌词，清理后用量为零，原有收藏保持，清理前启动的请求不能回填缓存。Windows 开发构建双进程证据见 `.buildenv/v3-lyric-cache-win-verified/e2e-summary.json`。封面、临时文件和启动性能仍待验证。

T01 部分验证，Android 10 模拟器默认启动自动回退及显式兼容模式通过。真机、其余系统版本、断网矩阵为 NOT RUN。T02 部分验证 Android、Windows、浏览器迁移与 Windows 模拟磁盘不足。旧 APK 覆盖升级、真实磁盘不足与迁移阶段强制中断为 NOT RUN。T03 为 NOT RUN。T04 部分验证固定响应下的连续搜索和千行列表，弱网流量、长任务、峰值内存为 NOT RUN。T05 部分验证 Windows 逐字歌词、偏移、七种播放布局以及合成触摸手势。150% 字号、平板、车机及真机手势为 NOT RUN。T06 已验证 Windows 10 的 Forge 打包程序和隔离目录静默安装。最新候选的窗口复验、Windows 11 和物理媒体键待测。T07 部分验证 Windows 与 Android 模拟器的 WebDAV 回环 HTTPS，Windows 遥控、接力和两类私人库已有本地 HTTPS 夹具证据，同网物理双机和真实私人服务器待测。T08 的 Windows 更新通过。Android 更新离线脚本验证近期检查节流、并发去重、手动检查和 APK 下载桥接。下载中重载及安装器交互需要实机验收。

冷启动至可交互、搜索首 10 秒请求数和字节数、滚动长任务、切歌延迟、后台 30 分钟内存对比均为 NOT RUN。Android Debug 启动记录包含 Activity 等待时长，该时长未用于首屏可交互性能比较。覆盖升级、恢复与回滚贯通演练为 NOT RUN。

Windows 播放进度检查点：
ode windows/tests/run-e2e.mjs --out .buildenv/v3-checkpoint-win` 通过 35 项。重启后从独立 playback.sqlite 读取 2.2 秒检查点，恢复同一队列条目且保持暂停。独立小库避免定期保存进度时重写曲库。单测覆盖非法写入保留原值，以及清空检查点后读回 null。另用 Forge 打包程序运行同一驱动并加 --legacy-checkpoint，模拟旧版 localStorage 检查点。双进程 36 项通过，验证启动迁入 SQLite，以及清空后重载不会再次导入旧值。证据 .buildenv/v3-legacy-checkpoint-packaged/e2e-summary.json。真实安装器覆盖升级尚未验证。


歌词外观使用 Windows Electron 开发构建复验，36 项通过。以合成歌词注入译文和罗马音，核对设置实时应用，缺少选定内容时回退原文。证据 .buildenv/v3-lyric-appearance-verified/e2e-summary.json。罗马音真实数据来源、Android 外观仍待验证。

本地歌词附加文件通过 Windows 开发版双进程测试（37 项通过）。测试通过播放器导入合成译文和罗马音 LRC，拒绝无法匹配时间戳的文件，验证重启后恢复两项内容。证据 .buildenv/v3-lyric-companions-win/e2e-summary.json。该测试直接调用导入逻辑，本机文件对话框交互不在覆盖范围。

纯音乐封面模式已通过 Windows Electron 双进程回归（38 项通过）。从全屏歌词进入模式后保留封面和播放会话，通过歌词按钮恢复原布局。证据 .buildenv/v3-cover-only-win/e2e-summary.json。Android 布局与触摸交互尚未复验。

文字分享卡片通过 Windows 开发构建双进程回归（39 项通过）。用隔离保存路径替代系统文件选择，实际操作播放页菜单、输入文字、预览和保存，再验证落盘 PNG。证据 .buildenv/v3-share-card-final/e2e-summary.json 和同目录 share-card.png。Android 10 模拟器在 WebView 74 下实际操作播放页菜单与保存按钮，并从公共下载目录读回 960×540 PNG。复现参数 --share-card <ADB 路径> <模拟器序列号>。同次执行 --player-layouts，验证 412×660 视口内的纯音乐模式和恢复歌词。证据 .buildenv/v3-share-card-android.log。


Windows 当前工作树通过缓存的 Electron 33.4.11 x64 二进制及 `node windows/scripts/build-installer.mjs --no-release` 生成隔离安装验证包，仍用开发标识 2.3.0。离线解码校验安装尾标、162 个载荷条目、启动器、Electron 核心、app.asar、前端和 SQLite WASM，并确认载荷没有 APK。校验和见 `.buildenv/v3-current-win-installer/installer/SHA256SUMS.txt`。安装和首启未运行。

Android 当前工作树 Gradle 8.11.1 离线 assembleDebug 通过。通过 aapt 校验包名 com.bmfreemusic.app、versionCode 234、versionName 2.3.0、minSdk 23、targetSdk 34。zip 检验入口、启动脚本、网关、设置页与源码字节一致，兼容包和 DEX 存在。apksigner verify --print-certs 确认调试签名有效，但与 Releases/BMFreeMusic-2.3.0.apk 的证书指纹不同，旧发布包覆盖升级待原签名授权及设备验证。校验和见 android/build/outputs/apk/debug/SHA256SUMS.txt。未安装或启动 APK。

### G02 双端贯通验收

使用具备原签名的 Android 验证包、安装后的 Windows 验证包和两台同网设备。测试账户与夹具库独立于个人资料。以下步骤尚未贯通执行，实际结果应附设备型号、系统与 WebView 版本、安装包 SHA-256、截图或日志路径。

| 步骤 | 预期 | 当前结果 |
| --- | --- | --- |
| 在 2.3.0 创建 A、B、A、C 歌单，播放第二个 A 后暂停并导出旧备份 | 记录四个条目的顺序、当前条目及暂停位置 | NOT RUN |
| 覆盖安装并断网重启 | 保留歌单、重复条目、顺序及暂停位置，无意外播放 | BLOCKED，待原签名和测试设备 |
| 进入兼容模式，再切回原生内核并锁屏切歌 | 播放位置和意图连续，媒体键触发一次切歌 | NOT RUN |
| 将歌词显示延后 500ms 并切换横屏 | 仅当前曲目保存偏移，横屏保持条目与位置 | NOT RUN |
| Android 和 Windows 同网同步并接力播放 | 两端顺序一致，目标承接当前条目及位置 | NOT RUN |
| 两端断网分别编辑，同步重连 | 并发编辑保留，按同步规则合并，无误删 | NOT RUN |
| 分别清缓存、重启，再恢复旧备份 | 清理保留用户数据，恢复预览与结果一致 | NOT RUN |

离线回归从仓库根目录运行 `node tests/run-v3-offline.mjs`。先执行 `npm --prefix windows ci` 安装构建依赖。入口记录提交、工作树和 Node 版本，并汇总旧版回归、v3 离线行为、更新界面静态契约、同步、私人库和 Windows 单元测试，失败时返回非零退出码。本次 19 项旧版回归、15 项离线测试和 23 项 Windows 单测通过。运行时验证使用本文各平台命令。

恢复窗口测试后，Windows Electron 开发构建执行 node windows/tests/run-e2e.mjs --out .buildenv/v3-window-resumed，两阶段均通过。覆盖 Windows 更新仅请求桌面清单且拒绝 APK、设置页唯一赞助入口以及 25 个音源、播放布局、窗口隐藏、SQLite 重启恢复及歌词等。证据 .buildenv/v3-window-resumed/e2e-summary.json。Android 最新调试包离线构建通过，现有 Android 10 模拟器覆盖安装返回 INSTALL_FAILED_UPDATE_INCOMPATIBLE，保留模拟器现有应用和数据，未执行本轮 WebView 验证。

Android 10 模拟器覆盖升级复验：通过 APK 签名指纹确认模拟器原包与工作区既有调试证书匹配，使用该调试证书重建后 adb install -r 成功，保留模拟器数据。WebView 74.0.3729.185：默认自动回退和显式兼容启动、设置页唯一赞助入口及 28 个音源、1000 条搜索窗口、PNG 分享卡和 412×660 下包括车载在内八种布局切换通过。日志见 .buildenv/v3-android-window-resumed/webview.log 和 eight-layouts.log。调试覆盖升级不能证明公开 APK 的原签名升级。Windows 八种布局及播放页桌面歌词入口移除已通过窗口回归，见 .buildenv/v3-window-eight-layouts/e2e-summary.json。

Windows 真实播放器 HTTPS 回环验收 42 项通过，见 .buildenv/v3-remote-real-player-final/e2e-summary.json。自动生成证书经夹具按邀请指纹、IP 与有效期核对，仅监听 127.0.0.1。实际 Electron 播放器以自制 WAV 验证鉴权、一次性配对、暂停去重、过期命令、源端准备前持续播放、准备后最终位置、确认及撤销。Android 10 原生运行回归见 .buildenv/v3-android-window-resumed/native-audio.log，合成 WAV 验证媒体键暂停、跳转、WebView 重连、队列推进及内核切换。测试采样 1× 测得 1.16×、1.5× 测得 1.50×，前者仍需精密复测。跨设备接收端和物理 Wi-Fi 不在本批证据范围。

反向接力 Windows 窗口与 HTTPS 回环验证通过，见 .buildenv/v3-reverse-handoff/e2e-summary.json。使用同源合成 WAV 标识模拟手机提议，Windows 真实界面确认，预备完成后从 1200 ms 起播，首次采样误差小于 1 秒，重复提交保持同一接力条目。Android APK 离线构建已包含手机发送界面和 HTTPS 调用，实体手机在同一 Wi-Fi 下的实际切换仍待验。

本批 Windows 窗口回归使用 HTTPS 回环发送合成 WAV。保存对话框由测试夹具指定隔离目标路径，仍经过实际接收确认 IPC。确认前上传返回 409，确认后完整上传，保存文件与发送数据逐字节相同。两轮共 42 项通过，证据见 .buildenv/v3-file-receive-e2e/e2e-summary.json。Android 实机发送及实际保存对话框仍待验证。

Android 10 原生队列专项通过：通过系统文件选择器授权合成 WAV，插入同一文件的两个独立队列条目。Media3 自动过渡到第二个条目，首次快照位于 42 ms。再次播放后按 Home，WebView 处于 hidden，Media3 仍过渡到第二项并继续播放。证据 .buildenv/v3-native-queue/native-transition.log 与 background-transition.log。该模拟器结果覆盖后台状态，未测 WebView 进程销毁、实际锁屏时长或音频接缝。

Android 10 Pixel Launcher 桌面放置紧凑及宽版两个实例，均显示同一 Media3 合成 WAV 曲名。实际点击紧凑组件暂停、宽版组件恢复播放，再点宽版封面打开正在播放页，DevTools 记录 paused、playing 及页面打开。证据 .buildenv/v3-widget/playing.xml、compact-toggle.log、wide-toggle.log、cover-open.log。测试组件保留在模拟器桌面，测试音频已暂停。真实封面显示、主题切换、进程回收和移除仍待验证。

Android 10 强制停止并重启后，启动时会刷新冷进程下的两个播放组件，清除 Launcher 缓存的旧播放标题。模拟器验证两处均显示「打开 BM Free Music」，证据 .buildenv/v3-widget/restart.xml。该镜像执行 cmd uimode night yes 后仍报告 Night mode: no，主题动态切换未通过验证。尚未移除测试组件。

Windows Electron 播放页视口矩阵：DevTools 模拟 360×640、600×720、840×720、1280×720，并对标题、歌手、歌词及时间文字应用 150% 字号。经典、全屏歌词和车载布局检查关闭、播放、前后切歌及进度控件可命中，同时确认播放实例及条目未变。360 宽经典布局进度条宽度为零的问题已修复。两轮共 43 项通过，证据 .buildenv/v3-responsive-matrix-fixed/e2e-summary.json。系统级字号、全部布局和双端实机矩阵仍待补。

Android 10 模拟器通过系统 font_scale=1.5 与密度覆盖测试 360×568 竖屏、592×336 横屏。经典、全屏歌词、车载主控矩形均未越界或收缩为零。独立旋转复测确认同一 Media3 播放实例和队列条目保留，旋转后维持暂停。首轮检查在内核初始化过程中观察到实例变化，独立复测等待原生内核就绪后通过。证据 .buildenv/v3-android-responsive，测试后恢复模拟器字号、密度和旋转设置。

首页默认路由初始化不再触发第二次 hashchange。首页排行榜和推荐延后至页面挂载后，离页时取消推荐并忽略已离页榜单结果。Windows 窗口回归见 .buildenv/v3-startup-readiness/e2e-summary.json，45 项通过。一轮 HTML 脚本开始至首页可操作为 135 ms，仅用于验证计时口径，尚未进行同设备同数据集各 20 次冷启动前后对照。歌词 DOM 验证在播放器的帧更新完成后采样。

Android 10 模拟器首页改动前后冷启动各 20 次。四批交替安装、每批丢弃预热一次，每次 force-stop 并确认 PID 消失。两包使用同一调试证书及同一模拟器曲库，APK 内容差异限于三个前端源文件、兼容打包及签名摘要。指标为 am start -W 的 Activity TotalTime。改动前中位数 1018.5 ms、P95 1155 ms，改动后中位数 1025.5 ms（+0.7%）、P95 1127 ms（−2.4%）。中位数未达改善 15% 的工程目标。Activity 首次绘制与首页可交互属于不同阶段，本次未比较首页可交互的前后分布。原始记录及复现脚本见 .buildenv/v3-android-cold-start/samples.csv 和 measure.ps1。最终恢复最新调试包。

Windows 封面缓存设置回归通过。以应用图标预填隔离封面缓存，真实 bmfm 协议图片请求命中缓存，设置页显示实际大小和 64 MiB 上限，点击清理后显示 0.00 MiB，缓存条目消失且收藏内容逐项相同。整轮 46 项通过，证据 .buildenv/v3-cover-settings/e2e-summary.json。此用例未验证真实上游下载及图片缩放。

Android 10 WebView 74 运行回归使用日常启动生成的封面缓存。原生桥报告 54,334 字节，设置显示 0.05 / 64 MiB，点击清理后原生桥与界面均归零，收藏与歌单逐项一致。证据 .buildenv/v3-android-cover-cache/settings-runtime.log。未单独验证缓存命中与上游缩放。

## v3.0.0 候选包与安装验证

- Windows x64 交叉淡化默认关闭。用六秒合成 WAV 通过三秒过渡、暂停复位、队列切换和单一音频元素验证。过渡后第二条目播放位置为 2.826 秒。证据 `.buildenv/v3-crossfade/e2e-pass1.json`。
- `node tests/run-v3-offline.mjs` 通过 19 项旧版回归、24 项离线验证、28 项 Windows 单元测试。日志 `.buildenv/v3-candidate/offline.log`。
- Windows 使用 `node windows/scripts/build-installer.mjs --no-release` 构建，在测试模式下静默安装至隔离目录，避开系统快捷方式和卸载注册。运行安装目录中的启动器，47 项 E2E 通过。覆盖首启、旧库夹具迁移、重启恢复、三秒过渡及 Windows 仅打开桌面安装包。证据 `.buildenv/v3-candidate/e2e-installed/e2e-summary.json`。安装器 Authenticode 状态为 NotSigned。
- Android Gradle 8.11.1 离线 assembleDebug 通过。APK versionName 3.0.0、versionCode 300，含启动、更新及交叉淡化 Web 资源。apksigner 验证 Android Debug 签名。Android 10 模拟器覆盖安装既有调试包并启动成功，Activity TotalTime 为 1332 ms（单次首启）。仓库内已分发 2.3.0 APK 的 versionCode 实测为 234。正式签名覆盖升级和其他渠道最大版本号待核对。
- 候选产物位于 `.buildenv/v3-candidate`，校验清单为 `SHA256SUMS.txt`。已分发渠道 `latest.json` 保留当前可下载的 2.3.0 资产。

### 正式覆盖升级前的签名核对

命令 `apksigner verify --verbose --print-certs` 已验证本地两个 APK。已分发的 2.3.0 APK 通过 v1/v2/v3 验证，签名证书 SHA-256 为 `ad2733836cb5d022dc6a2536ab1c2c1e2d6010ecdadab2938d555f76fb25547b`。3.0.0 调试候选通过 v1/v2 验证，签名证书 SHA-256 为 `d58a8aae3cb7e688aa4346c92e50ac751330deb242a0b2fec84018fc69a19304`。证书不同，因此调试候选仅用于测试，正式覆盖升级和同签名高版本修复包演练仍待维护者授权及签名产物。两端候选文件重新计算的 SHA-256 均与清单匹配。

## 恢复与回滚交接

1. 同步异常时先暂停 WebDAV。保留当前曲库、待同步操作及冲突副本。重新启用前检查本机和远端差异。
2. 迁移失败时，从「设置 → 数据」导出当前可读数据及升级前副本，并保留原存储目录。修复存储空间或读写权限后重试。
3. 迁移已成功时，从「设置 → 数据 → 导出全部数据」保留升级后的数据。另行导出升级前保护副本及最近的恢复前快照。将拟恢复的快照导入隔离的测试实例，预览并核对收藏、歌单、历史、重复队列条目和暂停位置，再决定切换。完整恢复前应生成新的保护快照。
4. 已分发 Android 版本出现严重故障时暂停更新分发。用原签名和更高的 versionCode 制作修复包，先在隔离设备验证覆盖安装、曲库保留和启动，再恢复分发。
5. 当前证据覆盖 Windows SQLite 写入失败后的重试和浏览器恢复前快照。升级后增量导出、隔离恢复及同签名修复包仍需贯通演练。负责验收的维护者应记录原版本、修复版本、备份来源及恢复前后的差异。

Windows 曲库服务层的隔离恢复已通过 `node --test windows/tests/unit/sqlite-library.test.mjs`。用旧 JSON 建立 A、B、A、C 重复队列，迁移到 SQLite 后新增收藏并导出快照。将快照导入隔离库、恢复旧副本、再撤销恢复。重开隔离库后新增收藏与原队列一致，原库与旧 JSON 保持原样。此证据覆盖服务层，仍需在安装升级流程中验证界面操作及独立播放位置检查点。

Windows 播放进度迁移离线集成测试连接实际 Web 检查点模块和 SQLite 后端。旧浏览器存储中的第二个 A 条目 `legacy:2` 及 2200 ms 位置首次迁入 SQLite；清空后重新初始化，即使旧值仍在也不会回流。命令 `node --test windows/tests/unit/sqlite-library.test.mjs` 共 4 项通过，未开启窗口。

### D03 播放能力验收矩阵

| 能力 | Windows x64 | Android Media3 | Android 兼容内核 |
| --- | --- | --- | --- |
| 1× 和 1.5× | 待专项测量 | Android 10 模拟器以合成音频测得 1.16× 和 1.50×，误差限 ±0.30× | 待专项测量 |
| 原生列表连续衔接 | HTML Audio 路径 | Android 10 模拟器的本地 WAV 在前台、后台均自动进到第二个独立条目，尚需测量音频接缝 | HTML Audio 路径 |
| 3 秒交叉淡化 | v3.0.0 安装版的合成 WAV 测试通过，受顺序播放、自动下一首和音频就绪条件限制 | 当前版本未提供 | 当前版本未提供 |
| 音量均衡 | ReplayGain 计算通过 Node 峰值限制、缺项和静音测试，端到端响度待测 | 同左 | 同左 |

更新一版测试候选物至 `.buildenv/v3-candidate-refresh`，其中的 `SHA256SUMS.txt` 对应该版。旧播放进度的空 ID 和过长 ID 会被忽略；浏览器 IndexedDB 曲库在可选进度迁移失败后继续使用。Windows SQLite 专项 4 项通过，Android 调试包签名验证与双端构建通过。此前窗口测试证据对应前一批候选包，本批未开启窗口。

刷新包静态验收通过。复算两份产物的 SHA-256 后，从 Windows 安装器的附加载荷解压出 171 个条目，核对 Electron 主程序及 app.asar 存在。播放检查点、曲库状态、自动更新三个 Web 模块均与 Android APK 内对应资产及当前工作树逐字节一致。此项未启动安装器。

C01 洛雪预检取消已传到各分支的网关请求。单步超时时中止请求，用户取消时终止当前分支并停止后续分支。合成网络夹具验证最后一个订阅取消后 fetch 信号中止、总请求数为 1；保留点播订阅时仍可拿到合成结果。v3 离线行为专项 21 项通过。真实弱网字节数还需采集，本次源码改动尚未进入现有候选包。

当前候选 `.buildenv/v3-candidate-current` 包含 C01 请求取消修复。已逐字节核对两个安装包中的 `src/js/api/lx.js`，并生成同目录 SHA-256 清单。27 项 Node 离线行为测试通过，日志 `.buildenv/v3-candidate-current/offline.log`。此次未运行窗口或实机验收。

Windows 最新候选静默覆盖安装通过。仓库的 `Releases/BMFreeMusic-2.3.0-win-x64-setup.exe` 匹配该版本 SHA-256 清单，但静默安装生成的 version.txt 和 app.asar package.json 均标为 2.1.2。以实际 2.1.2 为起点升级，安装目录内的版本与包元数据均变为 3.0.0，包目录外合成曲库 SHA-256 不变，安装暂存目录已清理。证据 `.buildenv/v3-candidate-current/windows-upgrade.json`。此流程使用测试模式、独立目录和隐藏安装器，未启动播放器。真实 2.3.0 安装介质与首启迁移仍待验证。

随后发现本机独立构建 `.buildenv/v3-current-win-installer/installer/BMFreeMusic-2.3.0-win-x64-setup.exe` 的安装器和应用元数据均为 2.3.0。以该本机构建为基线，隔离目录静默覆盖到最新 3.0.0 候选成功，重复队列合成文件在安装层字节不变。结果 `.buildenv/v3-candidate-current/windows-upgrade-local-230.json`。该基线与发布清单所列安装包的哈希不同，且其历史源码状态未独立验证。升级后的首启和实际发布介质仍待核对。

R01 Windows 构建脚本新增版本校验，读取 app.asar 的实际版本和显示版本，再与安装器版本匹配。用 `--skip-package --no-release` 重用 2.3.0 打包目录时，脚本在编译前拒绝输出标称 3.0.0 的安装器。复用隔离复制的 3.0.0 目录通过并生成测试安装包。安装器契约单测 12 项通过。此改动仅影响构建流程，已静默验证的候选安装包与校验清单仍对应原产物。

完整无窗口回归 `node tests/run-v3-offline.mjs` 重新通过，日志 `.buildenv/v3-candidate-current/complete-offline.log`。Windows 单测 31 项含真实打包脚本负向测试：构造 0.0.1 的 ASAR，使用 3.0.0 安装器脚本重用该载荷，进程退出且未建立安装器输出目录。

最新 Android 调试候选通过 Android 10 模拟器的 ADB 同签名覆盖安装。安装前后测得 `databases/library.db` 的 SHA-256 相同，包管理器报告 versionName 3.0.0、versionCode 300。证据 `.buildenv/v3-candidate-current/android-debug-overlay.json`。本轮未启动应用，因此仅覆盖安装及文件保留；正式签名升级、首次启动及运行时迁移仍待测试。

E04 最新候选的 Android Auto 打包及系统注册证据已补。aapt 可读取应用的车载元数据和 automotive_app_desc 中的 media 声明；安装到 Android 10 后，包管理器分别用平台 MediaBrowserService 和 Media3 MediaLibraryService action 查询，均返回同一个 Media3PlaybackService。结果 `.buildenv/v3-candidate-current/android-media-service-discovery.log`。此检查未启动服务或播放器，Android Auto 宿主授权、连接、浏览、播放与重连仍待实机验证。

B03 Windows 离线专项加入损坏备份测试。模拟当日快照截断及不同日期的未知 schema 快照，备份列表仍可读取有效手动快照，当日快照可重建，原曲库与其他日期的未知格式文件保持不变。命令 `node --test windows/tests/unit/sqlite-library.test.mjs`，5 项通过。该测试覆盖备份服务层与导入格式识别，双端界面和恢复过程中断仍待验收。

B03 补充：Windows 和 Android 的每日备份写入前会识别同日已有的未知 schema 文件，保留其原样并报告格式不受支持。Windows 专项验证同日新版快照字节不变，随后截断的快照仍可重建；5 项通过。Android 离线 assembleDebug 成功，运行时尚待实机测试。现有双端校验清单所列候选包仍对应这一修复前的构建。

已更新双端候选至 `.buildenv/v3-candidate-backups`，生成同目录 SHA-256 清单。Android 签名校验通过，包内 DEX 与 Windows 打包应用 ASAR 均核对到每日备份保护改动。Windows 打包经过版本一致性校验。Windows 单测 32 项通过，见同目录 `windows-unit.log`。这批产物未执行窗口或实机验证。

最新 Windows 安装包已在隔离目录静默安装。用 Node 运行从安装所得 app.asar 提取的曲库与备份模块，加载随安装包交付的 SQLite WASM。实测同日新版快照字节不变、截断快照可重建、原收藏保持。证据 `.buildenv/v3-candidate-backups/windows-installed-backup.json`。此测试以实际安装产物为输入，未启动 Electron 或窗口。

R02 Windows 安装阶段覆盖升级已在隔离目录静默演练。使用本地重新构建且 ASAR 版本确认为 2.3.0 的安装器，随后安装最新 3.0.0 候选包。安装标记与内嵌版本均为 3.0.0，相邻隔离测试曲库的 SHA-256 前后相同。证据 `.buildenv/v3-candidate-backups/windows-silent-upgrade.json`。应用未启动，待补安装后首次运行和迁移回滚贯通。

历史 Windows 资产核对发现 `Releases/BMFreeMusic-2.3.0-win-x64-setup.exe` 与仓库中的 2.3.0 SHA-256 清单一致，但安装标记和 app.asar 内版本均为 2.1.2。此资产应按实际内嵌版本纳入升级矩阵。本轮使用经核验的独立 2.3.0 测试构建作为升级起点。

Windows 历史资产的实际 2.1.2 → 3.0.0 直接覆盖路径也通过隔离目录静默安装。安装标记与 ASAR 内版本一致，隔离测试曲库文件的 SHA-256 前后相同。见 `.buildenv/v3-candidate-backups/windows-legacy-silent-upgrade.json`。同批 Android APK 和 Windows 安装器已按 `SHA256SUMS.txt` 重新校验。窗口首启及真实用户库迁移仍待验收。

R02 Android 高版本号修复包演练。通过候选目录内临时 Gradle 初始化脚本将调试演练包设为 versionCode 301、versionName 3.0.1-repair-drill。Android 10 模拟器从同调试签名的 3.0.0（300）使用 ADB 覆盖安装成功，包管理器返回 301，曲库 SQLite 文件的 SHA-256 前后相同。见 `.buildenv/v3-candidate-backups/android-repair-drill.json`。模拟器目前保留演练包，未启动应用。正式原签名修复包和首启回归待验。3.0.0 发布候选及其原校验清单仍对应原版本。

R02 Windows 安装产物曲库恢复演练通过。核对 2.3.0 → 3.0.0 升级后 app.asar 的 SHA-256 后，使用其中的曲库与备份模块及安装目录的 SQLite WASM 运行既有恢复夹具。确认旧曲库迁移并保留重复队列条目，新增收藏可导出，在隔离库恢复旧迁移副本，再通过保护快照恢复新增收藏；旧 JSON 和升级后的源曲库保持原样。另通过空间不足模拟与检查点两项。日志 `.buildenv/v3-candidate-backups/windows-installed-recovery.log`。全程未启动应用，设置页端到端与首启仍待验证。

E01 播放页暂停时，流光、黑胶和磁带的 CSS 动画通过 Web Animations API 用约 320 ms 从正常速度减至静止，继续播放沿用当前位置。切换布局、进入后台、关闭页面或减少动效时终止过渡。缺少动画 API 的兼容环境保留 CSS 暂停行为。语法检查与 19 项旧版离线回归通过。真实窗口动效和新版候选包待验，当前候选包仍为此前构建。

双端 3.0.0 候选包已重新构建至 `.buildenv/v3-candidate-artwork`，同目录生成 SHA-256 清单。Windows 在隔离目录静默安装，通过 app.asar 版本与已安装前端资源核对。Android APK 验证 versionCode 300、调试签名及包内播放页资源。两端均包含暂停减速实现。本轮未启动应用，真实动画验收待完成。

E01 无界面 Edge 校验使用 Windows 最新安装产物中的 CSS 和播放页动画函数。对流光、黑胶和磁带推进四段各 80 ms 的测试时钟，真实 CSSAnimation.currentTime 分别前进 70、50、30、10 ms，随后保持暂停。恢复播放后动画进入 running，减少动效时不调度减速。证据 `.buildenv/v3-candidate-artwork/artwork-headless.json`。播放会话和真实手势的端到端验证仍待窗口及设备测试。

最新工作树运行完整无窗口入口 `node tests/run-v3-offline.mjs`。19 项旧版回归、26 项 v3 离线行为、Android 更新运行期及 32 项 Windows 单元测试均通过。日志 `.buildenv/v3-candidate-artwork/offline.log`。

候选目录中的 `latest.release-draft.json` 列出计划发布的 v3.0.0 资产地址。实际 Windows 更新解析器验证通过：从 2.3.0 识别 3.0.0、已安装 3.0.0 时版本相等、Windows 字段指向 APK 时拒绝清单。正式资产的 size 和 SHA-256 待签名及资产核对后填入；线上入口继续使用原 `latest.json`。

A02 / D03 播放设置使用平台能力接口识别 Windows、Media3、兼容 WebView 和普通浏览器。设置页区别展示 Windows 三秒交叉淡化与 Media3 已授权本地曲目预装；兼容内核显示逐首加载。Node 夹具通过 Windows、Media3、兼容内核、旧桥和普通浏览器分支。实际曲间间隔的波形测量及设置页窗口验收仍待补，当前候选包尚未纳入本次设置页调整。

D03 Android Media3 列表循环的预装现可从队尾跨到队首。每批最多 12 项且不重复加入当前条目，遇到缺失或不可预装的曲目即停，由既有逐首流程接续。离线夹具验证重复曲目 ID、跨队尾、不可预装边界、关闭循环和随机模式，`node --test tests/verify-3.0.0.mjs` 22 项通过。尚待设备播放和衔接波形实测，现有候选包未包含此改动。

最新测试产物位于 `.buildenv/v3-candidate-playback`。双端构建通过，Android APK 验证调试签名、versionCode 300 和原生循环预装资源。Windows 在隔离目录静默安装，版本和播放能力设置资源核对通过。两端校验值见同目录 `SHA256SUMS.txt`。本轮未启动应用，窗口及设备播放验收仍待完成。

D03 Windows 交叉淡化失焦修复。之前失焦事件会清理当前过渡，但后台 timeupdate 仍能立即启动新过渡。现在窗口可见且有焦点才可预装，并在异步解析、增益过渡及交接时重新检查焦点。新增取消回归验证中止解析、迟到地址不加载、恢复增益且不切歌；v3 专项 23 项通过。现有安装包尚未包含此修复，真实窗口失焦和切回待验。

D03 无窗口夹具直接调用当前 Player 的交叉淡化入口。验证未聚焦时不启动、失焦及隐藏后不重启且旧过渡失效、恢复焦点与可见后可以启动。完整 `node tests/run-v3-offline.mjs` 通过 20 项旧版与焦点回归、28 项 v3 离线检查、Android 更新运行期、32 项 Windows 单测。日志 `.buildenv/v3-candidate-playback/offline-focus.log` 对应最新源码；同目录安装包早于焦点修复。

当前双端测试包位于 `.buildenv/v3-candidate-focus`，包含 Windows 失焦保护。Android APK 包版本 3.0.0（300）、调试签名和共用播放脚本已核对。Windows 隔离目录静默安装后核对安装标记和播放脚本。候选文件 SHA-256 及对应源码回归日志已随目录保存。未启动应用。

F01 最新 Windows 安装产物的 WebDAV 后端通过本地 HTTPS 夹具验证。测试使用安装所得 ASAR 中的模块和受测试进程信任的证书，验证建目录、条件创建、读取 ETag、旧 ETag 返回 412 且保留已有内容、匹配 ETag 更新、重新打开配置及断开后的请求拒绝。证据 `.buildenv/v3-candidate-focus/windows-installed-webdav.json`。本轮以测试替身提供 Electron safeStorage，仅验证配置调用和网络行为，未启动应用。系统加密凭据的界面流程及真实设备仍按各自验收项追踪。

F04 最新 Windows 安装产物中的私人音乐库服务通过本地 HTTPS 夹具测试。OpenSubsonic 与 Jellyfin 均验证正确及失效凭据、元数据、封面、合成 WAV 的 HTTP 206 读取、配置重开及移除后旧媒体链接失效。Jellyfin 另验证分页的两页目标不同且总数一致。证据 `.buildenv/v3-candidate-focus/windows-installed-private-library.json`。本轮使用 safeStorage 测试替身，未启动 Electron，实际 Navidrome、Jellyfin 服务和设备矩阵仍待验收。

F01 暂停同步现在先取消请求，再等待已经开始的本机提交结束，最后保存暂停状态。离线回归验证并发暂停共享结果、暂停期间拒绝新同步、已开始的本机提交无法覆盖暂停状态，且操作日志和收藏保留。此修复尚未打入候选安装包。

F01 设置页现在允许在手动同步进行中直接点击暂停。暂停期间禁用重复操作，等待任务退出后刷新状态并清除旧预览。设置模块语法检查及 WebDAV 离线专项 3 项通过。界面交互仍待窗口复验，修复尚未打入候选包。

F01 离线新增进行中远端读取的暂停验证。模拟清单 GET 已发出后暂停，捕获到传输取消信号，确认无后续请求、待同步日志及收藏完整保留、恢复同步须重新预览。WebDAV 专项共 4 项通过。

当前双端测试包位于 `.buildenv/v3-candidate-sync`。Android 离线构建和 Windows 静默安装通过，设置页与同步控制器在两端包内均与工作树逐字节一致。校验值见同目录 `SHA256SUMS.txt`。窗口及正式签名覆盖升级待验。

同步修复候选的完整离线回归通过。20 项旧版与焦点回归、30 项 v3 离线检查、Android 更新运行期、32 项 Windows 单测均通过。日志 `.buildenv/v3-candidate-sync/offline.log`，同目录两个候选文件均已按 SHA-256 清单复算匹配。

同步重试保护已纳入 `.buildenv/v3-candidate-retry` 双端测试候选包。Android 调试签名通过校验，两端打包资源中的同步控制器与当前工作树逐字节一致，同目录提供 SHA-256 清单。WebDAV 专项 6 项通过。此批 Windows 通过构建及暂存资源检查，未执行安装或窗口验证。

同步重试保护候选的 Windows 静默安装复验通过。安装版本 3.0.0，已安装同步控制器的 SHA-256 与源码一致。两端产物的 SHA-256 均与清单匹配。证据 `.buildenv/v3-candidate-retry/windows-install.json`。未启动播放器。

同步重试保护候选对应源码的完整离线回归通过。20 项旧版与焦点回归、32 项 v3 离线检查、Android 更新运行期、32 项 Windows 单测均通过。日志 `.buildenv/v3-candidate-retry/offline.log`，交接报告已关联此批证据。

最新重试保护候选的 Android 最终清单验收通过。aapt 核对包名 com.bmfreemusic.app、版本 3.0.0（300）、minSdk 23、targetSdk 34、Media3 两个浏览 action 及 Android Auto 资源中的 media 类别。记录 `.buildenv/v3-candidate-retry/android-package.json` 绑定 APK 的 SHA-256。仅覆盖包体，未启动软件。

R01 对最新 Android APK 和 Windows 静默安装结果逐字节核对工作树 `src` 下的 82 个 JavaScript 与 CSS 文件。两端各 82 个文件均匹配，未发现缺失或旧版本资源。证据 `.buildenv/v3-candidate-retry/frontend-package-audit.json`。此次核对覆盖原始前端资源，兼容构建的运行效果仍以对应设备验收为准。

F01 使用最新 Windows 静默安装产物中的前端模块，在隔离目录运行 WebDAV 专项。6 项全部通过，覆盖合并收敛、条件写入、暂停取消、保留日志与故障后停止后台重试。日志 `.buildenv/v3-candidate-retry/windows-installed-sync.log`。测试使用协议夹具，窗口和物理双机验收仍待执行。

F01 同一 WebDAV 专项也使用最新 Android APK 提取的核心脚本执行，6 项通过。日志 `.buildenv/v3-candidate-retry/android-packaged-sync.log`。这是包内共享逻辑测试，未启动 Android 应用或验证原生桥。

F01 WebDAV 专项 8 项通过。新用例验证设备时钟相差一小时后并发离线增删及改名仍可收敛；另模拟服务端已提交清单但客户端丢失响应，确认本机操作日志保留，重试可读回已提交清单且不再次上传。日志 `.buildenv/v3-candidate-retry/sync-interruption.log`。两项均为协议夹具，物理双机与断网恢复窗口验证仍待执行。

F01 清单提交前断网夹具通过。数据块已经上传、清单请求尚未提交时，另一台模拟设备继续读取旧清单，看不到未提交的收藏。写入端保留待发送日志，重试后读取端只看到一条新增收藏，后续同步无需重复上传。命令 `node --test tests/verify-v3-sync.mjs`，共 9 项通过。断网后未引用的数据块仍可留在服务端；此用例验证同步可见性和去重。

最新候选的前端页面已补两端无界面验证。Windows 安装目录中的脚本渲染出设置页唯一赞助入口、25 个音源，隐藏外观设置的桌面歌词并禁止直接启用。Android APK 提取的脚本在模拟 Android 桥下渲染出设置页唯一赞助入口、28 个音源并保留桌面歌词设置。证据为 `.buildenv/v3-candidate-retry/candidate-ui.json` 和 `.buildenv/v3-candidate-retry/android-candidate-ui.json`。Android 原生桥及真实设备验收仍待执行。

B01 新增启动回退回归。Android 主入口脚本加载失败时仅自动切到兼容模式一次，保留当前路由；兼容入口仍失败时显示救援操作，手动重试保持兼容模式。v3 专项 24 项通过。最新双端候选中的 boot.js 均与工作树逐字节一致，兼容包均存在。本项使用模拟加载失败，未启动应用。

B01 桥接迟迟未就绪的离线专项通过。模拟 8 秒看门狗到期，救援操作可见，诊断标记 STARTUP_TIMEOUT、bridge-wait，停止轮询。即使旧桥稍后就绪，也不会在已失败页面启动旧入口。手动进入兼容模式可用。v3 专项共 25 项通过，见 `.buildenv/v3-candidate-retry/startup-regression.log`。设备环境仍待验收。

T08 使用最新 Windows 安装产物 app.asar 中的实际更新器，以模拟网络响应提供 3.0.0 发布清单草稿。检查入口从 2.3.0 只返回 Windows EXE，已安装 3.0.0 时不提示更新，错误 APK 地址被拒绝且不返回下载链接。证据 `.buildenv/v3-candidate-retry/windows-installed-updater.json`。此项未打开窗口或访问发布渠道。

C01 封面补齐复用共享请求。并发查询同一曲目只发出一次请求，取消单个订阅保留其他订阅，取消最后一个订阅中止上游，随后可重新查询并取得封面。v3 专项共 27 项通过。现有候选包早于这项源码改动，实际弱网流量仍待采集。

`.buildenv/v3-candidate-cover` 双端候选已纳入封面补齐去重与取消改动。Windows 隔离目录静默安装成功，Android 调试签名校验通过，安装端与 APK 内的封面补齐模块均与工作树逐字节一致。两端 SHA-256 见该目录清单。未启动播放器。

C01 使用前后两批 Windows 安装产物对照，在固定合成响应与 100 ms 模拟延迟下并发提交同曲标题的 8 种大小写写法，两批均补齐 8 处封面。网关请求由 8 次降至 1 次，响应体由 1176 字节降至 147 字节。证据 `.buildenv/v3-candidate-cover/cover-request-comparison.json`。此数据仅代表该合成场景，搜索前 10 秒整体流量的设备对比仍待执行。

本批 `node tests/run-v3-offline.mjs` 通过 21 项旧版及焦点回归、39 项 v3 离线检查、Android 更新运行期与 32 项 Windows 单测，日志 `.buildenv/v3-candidate-cover/offline.log`。

恢复可见窗口测试后，最新 Windows 安装候选以隔离配置执行双轮 E2E，加 WebDAV HTTPS 夹具与旧检查点迁移。52 项全部通过，覆盖启动、仅 Windows EXE 更新、赞助入口及 25 个音源、无桌面歌词菜单、交叉淡化、曲库及播放进度重启恢复、WebDAV 和私人库。结果 `.buildenv/v3-candidate-cover/e2e-installed/e2e-summary.json`。Android 10 模拟器从 301 调试演练包以 ADB 调试降级方式恢复到最新候选 3.0.0（300），MainActivity 启动成功，见 `android-candidate-first-start.log`。本条不作为正式升级证据。两端包内模块另各通过 36 项离线回归。

最新 Android 候选在 Android 10 / WebView 74.0.3729.185 上通过 `tests/verify-v3-android-webview.mjs --native-audio`。默认自动回退和手动兼容模式的赞助统计均为 28；Media3 合成音频通过本地播放、跳转、媒体键暂停、WebView 重载及切歌。倍速实测 1.16× 和 1.50×；双向内核切换验证暂停位置与继续播放意图。日志 `.buildenv/v3-candidate-cover/android-window.log`。物理设备、系统版本矩阵及原签名升级仍待验。

D03 最新 Android 候选用模拟器中经 SAF 授权的 12 秒合成 WAV 验证列表循环跨队尾。两个重复曲目有不同队列 ID，Media3 从队尾原生切换到队首并由 WebView 正确接回，首次确认位置 52 ms。初次测试的 12 秒等待窗在媒体结束前到期；重测给 16 秒上限后通过。测试后暂停并恢复原循环、随机及自动下一首设置。日志 `.buildenv/v3-candidate-cover/android-native-wrap.log`。该位置来自状态快照，音频接缝仍需波形测量。

D01 / D03 最新 Android 候选以两个 SAF 授权合成 WAV 队列条目验证灭屏切歌。第一项开始播放后，用系统休眠键灭屏约 14 秒并唤醒。WebView 接回第二项的稳定队列 ID，Media3 报告原生列表过渡及仍在播放，位置 3043 ms。测试完成后暂停并恢复播放设置。证据 `.buildenv/v3-candidate-cover/android-lock-transition.log` 和 `android-lock-media-session.log`。本轮仅覆盖 Android 10 模拟器短时间灭屏，长时锁屏、真实音频焦点中断和接缝测量仍待验证。

用户试用反馈的音源改动已实现。自动预检失败后继续验证同组或跨平台候选；最近实际播放的在线音源按曲目身份存本机，下次重新解析，失败后换源。29 项离线检查通过。Windows 前一批源码的窗口回归重跑通过，最终去除历史音源记录条数限制的安装包完成静默安装和资源核对，两端共享改动逐字节匹配。Android 最新待签名包位于 `.buildenv/v3-source-memory-delivery/BMFreeMusic-3.0.0-precheck-unsigned.apk`，Releases 中已签名包仍为歌词修复批次。
