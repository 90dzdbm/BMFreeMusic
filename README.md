# BM Free Music

> v2.0.0 · 多平台聚合网络音乐播放器 · Apple HIG 风格 · 亮暗双主题 · 安卓应用

一次搜索同时查询十个来源的曲库，主音源放不了的会员曲目自动降级到第三方聚合站拿完整音频。装好即用，不需要电脑配合。

### 界面预览

| 发现页 · 亮色 | 发现页 · 暗色 |
| :---: | :---: |
| ![发现页 · 亮色](screenshots/desktop-home-light.png) | ![发现页 · 暗色](screenshots/desktop-home-dark.png) |
| **搜索** · 同一首歌合并为一行，行内列出各平台来源 | **全屏播放** · 歌词与译文 |
| ![搜索](screenshots/desktop-search.png) | ![全屏播放](screenshots/desktop-nowplaying.png) |
| **设置 · 外观** · 主题、主题配色、界面动效 | **手机端首页** |
| ![设置 · 外观](screenshots/desktop-settings-appearance.png) | ![手机端首页](screenshots/mobile-home.png) |

---

## 安装

`Releases/BMFreeMusic-2.0.0.apk` — 0.64 MB，包名 `com.bmfreemusic.app`，Android 6.0+（minSdk 23 / targetSdk 34），versionCode 200。

传到手机点击安装，允许「安装未知来源应用」。覆盖旧版本需要用同一个签名密钥（`android/bmfm.keystore`，别删）。

也可以从 GitHub Releases 下载：<https://github.com/90dzdbm/BMFreeMusic/releases/tag/v2.0.0>

APK 内置一个用 Java 写的迷你 HTTP 服务器（`android/java/.../LocalServer.java`），承担静态托管、`/api/raw` 反代、音频流 Range 转发、图片代理、聚合站适配、本地已下载文件回流。前端是一套纯静态文件，直接打进 assets。

---

## v2.0.0 更新

> **这是一次重大更新。**

v2.0.0 是继 v1.2.2 之后的首个正式版本，把这段时间的全部开发成果合并为一个版本：界面整体重做、搜索结果聚合、试听片段自动换源、外语歌词翻译与歌词跳转，并修复了 v1.2.2 问题清单里的 16 项问题。签名证书未变，可直接覆盖安装。

### 界面与动效

- **界面重做**：整体改用 Apple HIG 风格——更克制的配色层次、卡片式布局、药丸形控件与半透明材质；亮暗双主题、7 套强调色保留。
- **动效**：页面切换、磁贴、播放条过渡统一为 180 / 300 / 520 / 680 ms，配 emphasized 缓动；关掉「界面动效」后会真正停止全部过渡。
- **修复**：切换主题色后胶囊开关颜色不跟随；任务进度条压住顶栏。

### 搜索与播放

- **一首歌一行多平台来源**：同一首歌在十个音源的结果合并成一行，行内列出各平台来源角标，点角标即用该平台播放。
- **新增「Hi 歌曲」音源**，共十个来源。
- **试听片段自动换源**：主音源只给试听片段时，按歌名与歌手相似度到聚合站和常规音源找完整版本（规则见下文「播放失败怎么降级」）。
- **播放状态修复**：切歌失败不再继续播上一首；加载中清空队列不再自动开播；空队列开始播放不再重复首曲；删除当前项后不再跳歌。

### 歌词

- **外语歌词自动翻译**：英文 / 日文 / 韩文等歌词自动显示 Bing 中文翻译，排在原文下方；平台自带译文优先。设置 → 外观 → 歌词 →「自动翻译外语歌词」可开关，切换即时生效。
- **歌词跳转**：在全屏歌词页把某一句歌词拖到屏幕中央，右侧出现跳转按钮，点击即跳到该句对应的播放位置。
- **进度条跳转歌词居中**：拖动进度条跳转后，当前歌词会重新滚动到屏幕正中。

### 数据与 Android

- 备份导入保留合并模式，另提供完整恢复，并在覆盖前列出变化；同一份备份里的重复项会去重；单个歌单 JSON 不再被误报为导入成功。
- 下载任务确认成功后才计入已下载，取消或失败会清理记录。
- 读取配置时在多份副本里选 `_savedAt` 最新且有效的一份。
- 文件选择接入系统选择器；备份导出由原生端保存并回传结果。

v1.2.2 及更早版本的历史记录见 `docs/CHANGELOG-1.1.0-to-1.2.1.md`。

---

## 十个音源

| 音源 | 搜索 | 歌单 | 播放 | 歌词 |
|---|---|---|---|---|
| 网易云音乐 | ✔ | ✔ | ✔ | ✔ |
| QQ 音乐 | ✔ | ✔ | ✔ | ✔ |
| 酷狗音乐 | ✔ | ✔ | ✔ | ✔ |
| 酷我音乐 | ✔ | ✔ | ✔ | ✔ |
| 咪咕音乐 | ✔ | ✔ | ✔ | ✔ |
| 哔哩哔哩音频 | ✔ | ✔ 收藏夹 | ✔ dash | ✔ |
| Hi 歌曲 | ✔ | — | ✔ | ✔ |
| 歌曲宝 | ✔ | — | ✔ | — |
| 下歌宝 | ✔ | — | ✔ | — |
| 歌曲海 | ✔ | — | ✔ | — |

B 站歌单只支持数字 `fid` 的收藏夹，需要先绑定 Cookie；`am…` 音频歌单、`ml…` 合集暂不支持。最后三个是聚合站，把各平台音频转存过一遍，会员曲往往能拿到完整直链；Hi 歌曲是网页解析型音源。

### 播放失败怎么降级

```
主音源解析失败，或只拿到试听片段
   ↓
① 聚合站：歌曲宝 → 下歌宝 → 歌曲海
   歌名×0.65 + 歌手×0.35 算相似度，≥0.62 才采用，命中 0.88 提前收手
   ↓
② 其它常规音源
   同源最多 2 个候选，总共 6 个
   ↓
③ 仍然没有完整音频：有可播片段就带「试听」标记返回并提示，否则报错
```

每个候选地址先用 `Range: bytes=0-1` 探测（`quickAudioCheck`），再用离屏 `<audio>` 读真实时长：> 45 秒算完整；≤ 45 秒且元数据时长 > 45 秒判为试听片段，自动换下一个源；元数据读不到时按未知处理，不拦截。通过检查仍可能解码失败。

---

## 功能

**搜索** 一次查询十个音源，渐进式返回：网易云 + QQ 先出结果，其余音源后补。同一首歌的多平台结果合并为一行，行内列出各平台来源角标，点角标即用该平台播放。

**歌词两态** 默认三行窗口（上一行 / 当前行 / 下一行，当前行居中放大），点一下收起封面铺满全部歌词并跟随滚动。

**歌词翻译** 外语歌词自动翻译成中文显示在原文下方，翻译来自 Bing；平台自带译文优先，失败时保留原文不影响播放。设置里可开关，切换即时生效。

**歌词跳转** 在歌词页把一句歌词拖到屏幕中央，右侧出现跳转按钮，点一下即跳到该句对应位置；拖动进度条后当前歌词也会重新精确居中。

**动效** 页面切换、磁贴、播放条过渡统一放慢到 180 / 300 / 520 / 680ms，配 emphasized 缓动；「界面动效」开关会真正关闭全部过渡。

**歌单迁移** 粘贴链接就行，整段分享文案、带中文的链接、`#/playlist?id=` 这种 hash 路由都能认。后台任务执行，切页面不中断。

**账号绑定** APK 里点「网页登录」直接打开平台官网，登录成功后自动抓取 Cookie。

**歌手简介** 曲目菜单和播放页的歌手名都能点，数据来自百度百科，带本名、外文名、国籍、出生日期等结构化字段。

**下载** 曲目菜单「下载到本地」，走系统 DownloadManager 存到 `Music/`。

**下载过的歌优先本地** 提交下载时写入索引。播放时先检查本地文件，检查失败后再尝试在线音源。歌词仍会单独请求。

**偏好设置** 在设置里勾选偏好音源和偏好曲风。搜索和换源时偏好平台排前面，优先级略高于同分匹配；「随便听听」会按偏好曲风抓歌。

**检查更新** 启动时经公共加速代理拉 `latest.json` 比对版本，有新版本弹窗，确认后直接下载并拉起安装器。12 小时内只查一次。

**通知栏控制** 封面、歌名、歌手，三个按钮切换。锁屏和耳机线控一并接管。

**歌单体检** 逐首探测真实可用性，播不了的标红；只拿到试听片段的会自动换成同曲同歌手的完整版本。

**自动播放兜底** 被系统拦截后记住状态，点页面任何地方都会自动续上。

**数据** 使用浏览器和原生存储保存状态，支持导出 JSON、合并导入与完整恢复（覆盖前会列出变化）。

**桌面歌词** 悬浮窗只显示当前一句歌词，无背景、可调颜色与透明度。默认不接收触摸，绝不挡住下层应用点击；需要拖动时在设置里单独打开（可拖动就意味着会接收触摸）。

**亮暗双主题 + 强调色** 跟随系统或手动切换，另有 7 套强调色（蓝/红/绿/紫/橙/青/粉）。切换只换设计令牌，组件代码不动。

---

## 目录结构

```
BMFreeMusic/
├── index.html                 应用外壳
├── latest.json                更新检查用的版本描述
├── android/                   安卓工程（不用 Gradle）
│   ├── build-apk.sh           一条命令出 APK（Git Bash）
│   ├── AndroidManifest.xml
│   ├── bmfm.keystore          签名密钥（勿删）
│   ├── java/com/bmfreemusic/app/
│   │   ├── MainActivity.java      WebView 外壳 + 原生桥
│   │   ├── LocalServer.java       内置 HTTP 服务器
│   │   ├── Proxy.java             上游转发 + SSRF 防护
│   │   ├── Aggregator.java        聚合站 Java 实现
│   │   ├── PlaybackService.java   通知栏媒体控制
│   │   ├── LyricsService.java     桌面歌词悬浮窗
│   │   ├── ConfigStore.java       配置文件 + SharedPreferences 持久化
│   │   ├── ApkProvider.java       安装包 FileProvider
│   │   └── Json.java              极简 JSON
│   └── res/
├── assets/                    图标、赞助收款码
├── src/
│   ├── css/
│   │   ├── tokens.css         设计令牌（亮/暗两套 + 7 套强调色）
│   │   ├── base.css           Reset 与排版
│   │   ├── layout.css         应用骨架
│   │   ├── components.css     组件
│   │   └── views.css          页面专属
│   └── js/
│       ├── app.js             入口：路由、播放条、快捷键
│       ├── core/
│       │   ├── store.js       状态 + 双通道持久化
│       │   ├── player.js      播放内核
│       │   ├── theme.js       主题 / 强调色
│       │   ├── jobs.js        后台任务
│       │   ├── playfail.js    失败标记
│       │   ├── ranking.js     变体识别 + 去重 + 偏好源排序
│       │   └── util.js
│       ├── api/
│       │   ├── gateway.js     走本地代理
│       │   ├── sources.js     十个音源的适配 + 试听检测 + 换源
│       │   ├── translate.js   Bing 歌词翻译
│       │   ├── update.js      检查更新（代理 + 镜像）
│       │   └── wiki.js        歌手简介
│       ├── ui/
│       │   ├── icons.js       Material Symbols
│       │   ├── components.js  曲目行 / 磁贴 / 对话框
│       │   ├── artistbio.js   简介弹窗
│       │   ├── taskbar.js     顶部后台任务进度条
│       │   ├── desklyrics.js  桌面歌词
│       │   └── toast.js
│       └── views/             九个页面（含全屏播放）
├── scripts/
│   ├── check-sources.mjs      音源自检
│   └── push-to-github.sh      推送到 GitHub
├── tests/
│   ├── verify-1.2.3.mjs       离线回归（16 项）
│   └── verify-1.5.0.mjs       离线回归（13 项）
├── screenshots/               界面截图
├── promo/                     宣传页与演示视频
├── docs/                      项目文档与变更记录
├── Releases/                  发行包（APK / 源码 / 校验和 / 更新说明）
├── 问题.md                    待办问题清单
└── 更新.txt                   版本记录
```

`android/assets/` 是构建时由 `src/` 同步出来的前端副本，不入库。

---

## 重新构建 APK

在 Git Bash 里执行（Windows PowerShell 里的 `bash` 可能指向 WSL）：

```bash
bash android/build-apk.sh
```

走 `aapt2 → javac → d8 → 打包 → zipalign → apksigner` 全手工链路，不需要 Gradle，也不需要 Android Studio。

| 组件 | 位置 |
|---|---|
| JDK 17 | `.buildenv/jdk-17.0.21+9`（305 MB，可删，重建时重新下载；也可用 `BMFM_JDK` 指定） |
| build-tools 34 | `%LOCALAPPDATA%\Android\Sdk\build-tools\34.0.0` |
| platforms/android-34 | `%LOCALAPPDATA%\Android\Sdk\platforms\android-34` |
| Python | 只用来往 APK 里注入 `classes.dex` |

签名密钥 `android/bmfm.keystore`（密码 `bmfm123456`，别名 `bmfm`），首次构建自动生成。覆盖安装必须用同一个密钥，**别删**。

---

## 移动端适配

手机上不是把桌面布局缩小，而是重新排了一遍。

| 场景 | 处理 |
|---|---|
| 窄于 1024px | 左侧导航栏收成底部悬浮标签栏，播放条收成悬浮迷你播放器，主区为播放器 + 标签栏预留安全区 |
| 搜索框 / 工具栏 | 隐藏键盘提示，迁移、设置入口移到底部标签栏 |
| 曲目行 | 专辑列隐藏，专辑名并进歌手行；封面固定 42px |
| 全屏播放页 | `overflow:hidden` + grid 三段分配，封面按 `min(100%, 380px)` 缩放 |
| 音源按钮折行挤成一团 | 改横向滚动 |
| 界面能捏合缩放 | 见下 |

### 尺寸锁定

```java
s.setSupportZoom(false);
s.setBuiltInZoomControls(false);
s.setDisplayZoomControls(false);
s.setTextZoom(100);                   // 忽略系统字体大小
s.setUseWideViewPort(false);          // 1 CSS px = 1 dp
s.setLoadWithOverviewMode(false);     // 关键：否则 WebView 会把整页缩小
```

页面侧再补：`touch-action: manipulation`、`text-size-adjust: 100%`、`overscroll-behavior: none`。

`setLoadWithOverviewMode(true)` 是最大的坑——它会让 WebView 为了「一屏显示全页」整体缩小，表现就是所有元素都小一圈、留白特别多。

---

## 快捷键

| 键 | 作用 |
|---|---|
| `空格` | 播放 / 暂停 |
| `←` `→` | 快退 / 快进 5 秒 |
| `↑` `↓` | 音量 ±5% |
| `M` | 静音 |
| `S` | 随机 |
| `R` | 循环 |
| `Q` | 播放队列 |
| `F` | 全屏播放 |
| `Shift + N` | 下一首 |
| `Shift + P` | 上一首 |
| `Ctrl/⌘ + K` | 聚焦搜索 |
| `Esc` | 关闭浮层 |

安卓物理返回键：优先收浮层 → 关播放页 → 回上一页 → 双击退出。

---

## 测试与自检

### 离线回归

```bash
node tests/verify-1.2.3.mjs   # 16 项
node tests/verify-1.5.0.mjs   # 13 项
```

两个脚本都不联网，用内存数据和模拟对象直接调用源码模块，覆盖搜索合并、切歌失败、队列清理、备份导入、音源排序、试听检测、歌词翻译与跳转等逻辑。

### 音源自检

脚本需要一个提供 `/api/health` 和 `/api/raw` 的服务（APK 内置服务监听 `127.0.0.1:18321`，可用 `adb forward tcp:18321 tcp:18321` 转发到电脑后运行）。

```bash
BASE=http://127.0.0.1:18321 node scripts/check-sources.mjs 五月天
```

脚本检查六个常规音源的搜索，前四个还检查播放地址，只有网易云额外检查歌单和歌词。任何一项失败时进程退出码为 1。

聚合站单独验：

```bash
curl "http://127.0.0.1:18321/api/aggr/search?site=gequbao&kw=周杰伦&limit=3"
curl "http://127.0.0.1:18321/api/aggr/play?site=gequbao&id=4190"
```

> v1.2.2 的源码检查记录里列出的问题（搜索结果覆盖、切歌失败仍播旧曲、清空队列后续播、首曲重复、删除当前项跳曲、备份导入遗漏、重复项、损坏链接、B 站迁移、自检退出码等）已在 v2.0.0 全部修复，回归用例见 `tests/verify-1.2.3.mjs` 与 `tests/verify-1.5.0.mjs`。

---

## 账号绑定

**APK**：「平台账号」页每个平台都有 **网页登录** 按钮，点开平台官网，登录成功的一瞬间抓 Cookie，弹窗自动关闭。判据是「关键 Cookie 是否出现」，用密码、短信还是扫码都行。

| 平台 | 判据 |
|---|---|
| 网易云 | `MUSIC_U` |
| QQ 音乐 | `qm_keyst` |
| 酷狗 | `KuGoo` |
| 酷我 | `kw_token` |
| 咪咕 | `uid` / `token` |
| 哔哩哔哩 | `SESSDATA` |

**手动粘贴**：登录网页版平台 → F12 → Application → Cookies，拼成 `key=value; key2=value2` 粘进「粘贴 Cookie」。

两种方式最终都只写进本机，经本地代理转发，不上传任何第三方。

---

## 歌单一键迁移

支持粘贴：

- `https://music.163.com/#/playlist?id=3778678`（hash 路由）
- `https://y.qq.com/n/ryqq/playlist/7382651`
- `https://www.kugou.com/yy/special/single/xxxxx.html`
- `https://www.kuwo.cn/playlist_detail/xxxxx`
- `netease:3778678`、`qq:7382651`
- 至少四位的纯数字 ID 默认按网易云处理，QQ 数字 ID 请加 `qq:` 前缀
- 整段分享文案，例如 `分享歌单 https://music.163.com/playlist?id=3778678 (来自@网易云音乐)`

网易云单曲链接会被迁移页拒绝。B 站收藏夹（数字 fid）可以识别，需要先绑定 B 站 Cookie；音频歌单 `am…`、合集 `ml…` 暂不支持。

分享文案通过 `extractUrl()`：先正则抠出 `http(s)` 链接，再逐字符剪掉末尾粘上来的中文标点，直到能被 `URL` 解析。

两种模式：**智能换源**（每首重新匹配）和 **原样保留**。迁移在后台跑，有逐行日志和统计。

---

## 数据持久化

| 通道 | 位置 | 作用 |
|---|---|---|
| localStorage | WebView 数据目录 | 页面侧主存储 |
| 原生配置文件 | `BMFreeMusic/bmfm_config.json` | 按顺序尝试外部存储根目录、Documents、应用外部和内部文件目录，写入首个可用位置 |
| SharedPreferences | APK 私有存储 `bmfm_store` | 同步保存副本，原生端读不到文件时使用 |
| 导出文件 | 用户自选 | 换设备用 |

**端口必须固定**：WebView 的 localStorage 按 `http://127.0.0.1:端口` 隔离，随机端口等于每次都换一个新站点，之前存的全读不到。所以本地服务器固定监听 `18321`，被占用才递增，递增后通过原生存储恢复状态。

启动时原生端优先选修改时间最新的可读配置文件。前端再比较原生返回值和 localStorage 的 `_savedAt` 时间戳。

设置页可导出状态 JSON；导入支持合并（保留现有数据，自动去重）和完整恢复（整体覆盖，执行前列出变化）。音频文件需要单独迁移。

---

## 赞助

首页 hero 下方有一条入口，点「赞助支持」进独立页面 `#/sponsor`。入口 10 秒后自动收起，点过就不再自动隐藏。

**无论你是否赞助，本播放器永远免费使用，开源万岁。**

---

## 已知限制

- 上游接口都是非公开的，随时可能变更；`check-sources.mjs` 就是为这种情况准备的。
- 外语歌词翻译依赖 Bing 公共翻译接口（`edge.microsoft.com`），不可达时保留原文，不影响播放。
- 试听时长探测依赖 WebView 对音频元数据的支持，读不到时长时按未知处理，不拦截播放。
- **维基百科在部分网络下不可达**，这时简介会显示百度百科的内容，来源标注在卡片底部。
- 聚合站依赖 HTML 解析，页面结构改动会导致失效——改 `android/java/com/bmfreemusic/app/Aggregator.java` 里的正则即可。
- Hi 歌曲同样是网页解析型音源，改版后需要改 `src/js/api/sources.js` 里的 `parseHigequSearch` / `parseHigequPlayer`。
- 酷我部分曲目拿不到封面，显示占位图。
- B 站搜索偶尔返回 `-412 banned`，属于上游风控；B 站歌单只支持数字 fid 的收藏夹，且需要绑定 Cookie。
- 咪咕部分版权曲目匿名接口只返回试听片段，会被自动换源。
- 音乐版权归各平台所有，本项目只做聚合与播放，不存储任何音频文件。
