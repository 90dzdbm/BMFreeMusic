# BMFreeMusic v3.0.0 交接

基线 `98918cd8107af4dfa5dc2fb5da6f9cd8e876bded` ／ 候选工作树 `work-212` ／ 目标版本 `3.0.0`

| 任务 ID | 状态 | 实现文件与证据 | 验收命令 | 剩余问题 |
| --- | --- | --- | --- | --- |
| A01 | 进行中 | `tests/fixtures-v3.mjs`、`docs/v3-validation.md`。旧版离线结果和夹具已记录 | 离线 | 真机性能基线待采集 |
| A02 | 进行中 | `core/player/session.js`、`core/storage/queue.js`、`platform/android-audio.js`。Windows E2E 与 Android 模拟器验证稳定队列 ID、本地播放和会话接回 | 曲库、窗口 | 音乐库适配器与其余平台能力契约 |
| B01 | 进行中 | `index.html`、`src/js/boot.js`、Android 启动失败页及双端兼容包。Android 10 模拟器 WebView 74 验证自动回退与手动兼容模式 | Android | 断网、入口 404、设备矩阵、Issue #1 独立复现 |
| B02 | 进行中 | Android SQLite、浏览器 IndexedDB、Windows 主进程 SQLite。Android 和 Windows 设置页预览旧副本差异。Windows 打包版已验证旧主库和恢复副本迁移、账户分表、重复队列、100 条历史及重启。模拟 Windows 写盘 ENOSPC 后保留内存与原库并可重试 | 曲库、窗口 | Windows 播放位置已接入独立 SQLite 检查点，Forge 打包版验证旧进度迁移、重启恢复和清空后不回流。实机覆盖升级、真实空间不足及迁移各阶段中断待验 |
| B03 | 进行中 | Android、Windows 和浏览器接入每日和手动备份、完整恢复保护快照以及设置管理入口。Android 和 Windows 验证第八份轮转；Chromium 验证恢复前快照和过期预览。完整恢复进入本机状态，取消正在执行的同步并要求重新预览 | 曲库、窗口 | 双端旧格式导入、导出和空库完整比对，损坏文件及恢复期间断网、进程中断 |
| C01 | 进行中 | 四档预检、可见行调度、省流量与后台保护。搜索和封面补查支持取消，词条或路由变化时旧任务停止更新。元数据请求按订阅者共享，Windows 网关传递取消信号。打包版验证 10 次连续搜索和离开页面 | 离线 | 预检与点播共用原平台取址，离线测试验证并发只调用一次、取消预检不打断点播。洛雪自动解析也按曲目、音质和来源顺序合并并发请求，19 项离线检查通过。单个来源请求进行中的取消边界与弱网流量仍待验证 |
| C02 | 进行中 | `views/search.js`、`ui/list-window.js`。按窗口挂载，缓存行高，按稳定分组键定位。Windows 打包版验证 1,100 条结果、追加保持首个可见行、返回恢复偏移、双击播放及 50 条分页降级。Android 模拟器验证长列表 | 窗口 | 屏幕阅读器、动态字号与弱网设备矩阵待验 |
| C03 | 进行中 | `core/lyrics/cache.js`、`api/sources.js`、设置 → 数据。在线歌词使用有上限的内存与 IndexedDB 缓存，按来源、曲目和版本隔离，显示歌词缓存用量并可清理。Chromium 验证重载命中、清理保留收藏及迟到结果不回填 | 窗口、Android | Windows 封面缩略图缓存已接入图片代理及设置 → 数据，磁盘上限 64 MiB。离线验证尺寸隔离、重启命中、限额淘汰、清理与防回填。Android 图片代理和设置已接入两级封面缓存，Gradle 8.11.1 离线 assembleDebug 通过。Windows 真实窗口验证封面缓存用量、命中与清理保留收藏，46 项 E2E 通过。Android 10 WebView 设置页已验证用量、清理及收藏歌单保留，待专门验证 Android 运行时命中与上游缩放。低内存模式已接入外观设置，封面请求上限为 96 像素，复用现有减动效与去模糊样式。Node 离线验证普通尺寸、低内存上限及小图保留。Windows 设置 → 数据可统计及清理专用目录中未使用的下载临时文件，Node 夹具验证进行中的下载、完整文件和其他 .part 文件均保留。Android 更新下载使用独立临时文件，设置可清理中断残留，下载上限 256 MiB。Gradle 离线 assembleDebug 通过。Windows 单个下载临时文件上限 1 GiB，Node 文件系统和响应流夹具验证正常下载落盘、超限拒绝与暂存清理，23 项离线单元测试通过。待验证 Android 下载与安装、Windows 在线下载及设置页、低内存界面验证及启动前后实测。非当前路由已按需初始化，旧路由在模块加载结束后不会覆盖新页，下载核对、日备份、自动更新和 WebDAV 在首帧后调度。Windows 构建与 23 项单元测试、v3 离线 10 项通过待完成 |
| D01 | 进行中 | Gradle Debug 包默认使用 Media3 1.6.1，保持 minSdk 23。ExoPlayer 由 MediaSessionService 持有。Android 10 模拟器验证本地播放、系统媒体键暂停、WebView 重载和双向内核切换 | Android、离线 | 真机 30 分钟锁屏、转屏和旧版签名覆盖升级 |
| D02 | 进行中 | `player/session.js`、Media3 控制器、播放进度和队列 ID 回传。模拟器确认重复队列条目、暂停位置与 WebView 接回；Windows 重启恢复通过 | 离线 | Android Media3 控制器已拒绝同一页面的重复与倒序命令，并过滤退休页面和目标队列条目不匹配的命令。Gradle 离线编译及 v3 离线 10 项通过。Media3 上一首与下一首媒体键已接入统一播放会话，忽略长按重复及已切换条目。Gradle 离线构建与 JS 事件目标夹具通过。手机原生模式可预装当前曲目之后连续且已持久授权的最多 12 个本地条目，按 Media3 当前条目更新页面并补充预装条目。重复设置不重新提交相同队列，已有预缓冲的相同条目保留，关闭自动下一首时可清空尾部。17 项离线检查及 Android 构建通过。Android 10 既有原生播放回归通过，持久授权队列自动过渡和无缝性待专门验证。在线与混合队列的原生调度、来电及蓝牙中断、实物媒体键与无页面场景、局域网命令及原生运行回归待验 |
| D03 | 进行中 | 设置页支持倍速，Android 模拟器用合成音频验证 1× 和 1.5× | 窗口、Android | 音量均衡开关已接入，OpenSubsonic 曲目使用 ReplayGain 增益与峰值，缺少数据时保留设定音量。Node 验证峰值限制、缺项和静音，私人库与 v3 离线 12 项通过。Windows 默认关闭的三秒交叉淡化已实现。真实窗口使用合成 WAV 验证增益变化、中途暂停复位和切换后仅保留一个音频元素。连续无缝的波形测量、实际响度和其余平台待验 |
| E01 | 进行中 | `nowplaying.js`、`nowplaying-layouts.css`、`ui/player-appearance.js`。七种布局、独立偏好、封面取色缓存、OLED 与静态背景、方向锁定手势。Windows 打包版验证切换 20 次、滑动一次切歌及进度拖动隔离，并留存 14 张亮暗截图。Android 10 模拟器验证 WebView 74 中控件在可用区域，切换不替换播放实例 | 窗口 | 暂停前的动态减速与真机手势验收 |
| E02 | 进行中 | `core/lyrics/timeline.js`、`core/player.js`、`ui/lyric-tools.js`、`views/nowplaying.js`。增强 LRC、YRC、逐字高亮、±100/500ms、本曲保存及本地导入。Windows 验证校准弹窗、暂停跳转及重启恢复 | 窗口 | 已接入播放页字体、粗细、行距、对齐、背景及原文／译文／罗马音选项。Windows 验证实时更新和原文回退。已支持为本地歌词导入带时间戳的译文和罗马音，Windows 验证同步显示及重启恢复。纯音乐封面模式已通过 Windows 开发构建切换验证。手工文字分享卡片已接入 PNG 导出，Windows 开发构建和 Android 10 模拟器均验证界面至写盘。按用户要求，Windows 已移除桌面歌词。平台矩阵待完成 |
| E03 | 进行中 | 紧凑与宽版 AppWidget 已声明，共用播放状态，提供上一首、播放暂停、下一首及封面打开播放页。Gradle assembleDebug 已验证组件资源 | Android | 原生封面通过本地缩略图代理异步读取，支持系统深浅主题资源。Android 10 模拟器 dumpsys appwidget 确认两种组件注册。桌面双实例、实际主题、重启、锁屏和移除验证待完成 |
| E04 | 进行中 | 播放页 840 逻辑像素起显示队列侧栏，按稳定队列 ID 选曲。Android 跟随系统字号变化。车载大按钮布局已接入外观与播放页菜单。19 项旧版回归与 10 项 v3 离线检查通过 | 窗口、Android | Media3 媒体浏览服务已声明，支持可信宿主浏览及点播已授权本地文件歌单，Gradle 离线构建与 APK manifest 校验通过。车机点播已从所选位置装入原生歌单，授权撤销或兼容模式下拒绝媒体装入。Android 离线构建通过。手机 WebView 已接入车机队列快照，离线夹具验证接回暂停位置、重复曲目目标和拒绝迟到快照，Gradle 离线构建通过。Android Auto 宿主发现、实机连播与重连实测、车载布局实测、360/600/840/1280 与 150% 字体、分屏和媒体键实测待完成 |
| F01 | 进行中 | `core/sync/`、`sync-settings.js`、Android `AndroidWebDav.java`、Windows `services/webdav.ts`。默认关闭、首次预览、HTTPS 凭据保护、版本化清单、条件更新、SQLite 操作日志、并发合并与暂停。Windows 打包版及 Android 10 模拟器经真实 HTTPS 往返互传合成收藏。离线模型验证 412、墓碑、并发改名、重复同步、异常清单、只读服务、暂停中止远端读取及保留操作日志 | 离线、双端夹具 | 独立真机离线编辑、时钟偏差、跨实体删除冲突、恢复中断与 Windows Wi-Fi 类型识别 |
| F02 | 进行中 | 播放会话已提供受限遥控命令与分页队列快照，使用 revision 和稳定条目目标，快照排除文件路径及凭据。node --test tests/verify-3.0.0.mjs 11 项通过 | 窗口、物理双机待验 | Windows 配对状态模块已有两分钟一次性邀请、电脑确认、手机兑换、撤销和过期，2 项单元测试通过。Windows HTTPS 监听模块限制指定私有 IPv4 接口，回环 TLS 夹具验证证书校验、配对、控制鉴权、撤销及关闭。Windows 主进程已接入播放器 IPC、监听启停、证书地址校验和退出清理，构建、25 项 Windows 单测和类型检查通过。Windows 设置 → 局域网遥控已支持导入 PEM、选择接口、启停、复制邀请、确认与撤销，私钥使用 Windows 安全存储。25 项 Windows 单测及 11 项 v3 离线检查通过。Android 控制电脑页已支持粘贴邀请、证书指纹校验、确认、队列及播放控制，保持手机本机播放状态隔离。Android 离线构建及 11 项离线检查通过。Windows 邀请已输出二维码，Android 可从相册图片读取。Node 夹具验证中英文邀请编码与解码，Android 离线 APK 和 Windows 构建含相同组件，25 项 Windows 单测通过。Windows 可用系统 CertificateRequest 在内存生成与所选 IP 绑定的证书，PFX 用 Windows 安全存储保护。回环验证生成证书和严格 HTTPS，25 项 Windows 单测通过。Android 相机扫码已接入，WebView 限同源视频权限并在离页、后台或取消时停止，夹具验证取消后的迟到相机流会停止。Android 离线构建及 11 项 v3 离线检查通过。手机端已接入 50 首一页的队列浏览，队列重排后回第一页，12 项 v3 离线检查和桥接分页夹具通过。Windows 安全存储保存按证书指纹绑定的配对摘要，Android Keystore 保护手机凭据并排除系统备份。Windows 26 项单测验证重启恢复及撤销不回流，Android 离线构建通过。真实相机扫码、双机恢复与遥控待验证 |
| F03 | 进行中 | 已实现发送端接力提议、到期、准备后暂停、最终进度和重复确认处理。队列只传稳定引用，不传本地路径或凭据。接收端状态机已实现准备、按最终位置起播、取消与确认重试。14 项 v3 离线检查通过，包含缺曲不暂停原端、确认断线不重复起播 | 窗口、物理双机待验 | Windows → Android 已接入认证 HTTPS、手机曲目预备与最终位置起播。Android 离线构建、Windows 构建与窗口回归通过。Android → Windows 已接入手机提议、电脑确认与预备、手机最终暂停位置提交。Windows 实际窗口 + HTTPS 回环验证在合成 WAV 指定位置起播，误差小于 1 秒，重复确认不重播。Android 离线构建及 15 项离线检查通过。发送端可对当前本地文件计算 SHA-256，接收端以已登记或持久授权的本地文件核对指纹，不发送本地路径。Windows 真实窗口验证合成 WAV 内容身份和接收起播，42 项通过，Android 离线构建通过。发送与接收已覆盖后续本地条目，同一文件在一次接力中只算一次摘要，16 项 v3 离线测试通过。Windows 文件接收已实现暂存、长度与 SHA-256 校验、取消清理及原子落盘。remote-file.test.mjs 覆盖校验失败、取消和目标文件已存在。双端已接入 Android 选文件、Windows 确认保存位置、HTTPS 流式上传与进度及取消。Android assembleDebug、16 项 v3 离线测试与 Windows 28 项单测通过。文件传输和完整队列双机实测待完成 |
| F04 | 进行中 | `core/library/private-adapters.js`、`views/private-library.js` 与双端原生服务。Windows 打包版通过两种 HTTPS 协议夹具的连接、搜索、合成 WAV、加入歌单、重启重新取链及移除后保留引用。Windows 开发构建追加验证专辑和歌单分页、封面和失效凭据拒绝。Android 10 模拟器验证两类合成 WAV 播放、重启重新取链和移除后保留歌单引用 | 离线、双端夹具 | Navidrome 和 Jellyfin 实际服务，以及 Android 分页和失效授权矩阵 |
| G01 | 进行中 | `tests/verify-3.0.0.mjs` 10 项、`tests/verify-v3-sync.mjs` 2 项、Windows 单测 22 项和打包版 E2E 36 项通过。Windows 更新错选 APK 已修复并加入启动、手动检查和主进程拒绝测试 | 离线 | 统一无窗口入口 node tests/run-v3-offline.mjs 已验证，19 项旧版回归、15 项离线测试和 23 项 Windows 单测通过。Android instrumentation、物理双机联调及性能证据待补 |
| G02 | 待验证 | 双端贯通步骤、预期和当前结果见 v3-validation.md | 贯通 | 原签名覆盖升级、设备联调和双端证据 |
| R01 | 进行中 | 两端候选版本 3.0.0，Android versionCode 300。最新候选包和 SHA-256 位于 `.buildenv/v3-candidate-cover`，两端包内同步设置与控制器已核对。测试结果与说明见 `v3-validation.md`、`v3-release-notes.md` | 打包、签名 | 正式签名连续性、实机矩阵及公开发布待验收和授权 |
| R02 | 进行中 | 原生内核切换、静态播放背景、预检关闭、搜索分页降级、暂停 WebDAV 同步。Windows 打包版验证分页及暂停同步保留凭据与本地曲库 | 曲库、窗口 | Windows 曲库服务层隔离恢复和检查点迁移已验证。安装升级中的完整恢复流程及 Android 同签名修复包演练待测 |

## 验收入口

- 离线。运行 `node tests/run-v3-offline.mjs`。本批完整回归日志为 `.buildenv/v3-candidate-cover/offline.log`，包含 Windows 32 项单测。
- 曲库。运行 `node --test windows/tests/unit/sqlite-library.test.mjs`，检查点迁移、磁盘写入失败重试及隔离恢复共 4 项通过。
- 窗口。运行 `node windows/tests/run-e2e.mjs --exe <安装目录>/app/BMFreeMusic.exe --out <隔离证据目录>`。最新安装候选双轮 52 项通过，包含 HTTPS WebDAV 和旧检查点迁移。证据 `.buildenv/v3-candidate-cover/e2e-installed/e2e-summary.json`。
- Android。Gradle 8.11.1 离线 `assembleDebug` 构建，模拟器步骤和证据见[验收记录](v3-validation.md)。
- 双端夹具。Windows 窗口命令可加 `--webdav --openssl <openssl.exe>` 启用 HTTPS 夹具，Android 对应结果见验收记录。
- 贯通。按验收记录的 G02 用例执行原签名升级、系统控制、双机接力和恢复。
- 打包、签名。Windows 使用 `node windows/scripts/build-installer.mjs --no-release`，Android 使用 `apksigner verify --verbose --print-certs <APK>` 核对证书。

## 兼容、性能与回滚

Windows x64 安装版及 Android 10 模拟器已有阶段性证据。Windows 11、其他 Android 系统和厂商机型、Android Auto、物理双机和外部私人库仍待核验。Android Activity 冷启动 20 样本中位数从 1018.5 ms 到 1025.5 ms，P95 从 1155 ms 到 1127 ms。首屏可交互性能与其余指标见[验收记录](v3-validation.md)。

Windows 已验证旧 JSON 迁移、写盘失败重试、隔离库恢复和撤销，以及独立暂停位置迁移。Android 10 模拟器已验证同调试签名覆盖安装，以及 300 到 301 的修复包演练，数据库文件校验值不变。正式原签名覆盖升级、正式修复包演练及界面贯通仍待执行。操作顺序见[回滚交接](v3-validation.md#恢复与回滚交接)。

## 测试候选产物

- `.buildenv/v3-candidate-cover/BMFreeMusic-3.0.0-android-debug.apk`。版本 3.0.0，versionCode 300，Android Debug 签名。
- `.buildenv/v3-candidate-cover/windows/installer/BMFreeMusic-3.0.0-win-x64-setup.exe`。版本 3.0.0，Authenticode 未签名。
- `.buildenv/v3-candidate-cover/SHA256SUMS.txt`。两件产物均已复算匹配。
- [候选版说明](v3-release-notes.md)。

**暂不可发布。** 维护者需提供原签名候选 APK 或授权签名流程，核对各分发渠道的最大 versionCode，并安排剩余设备与服务验收。通过后核对同一版本的资产并授权公开发布，再更新 `latest.json`。
