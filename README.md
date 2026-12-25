# BM Free Music

> [源码检查记录](#源码检查记录) · v1.5.0 · 含复现步骤、代码位置和建议修复顺序

> 多平台聚合网络音乐播放器 · Material 3 设计 · 亮暗双主题 · 安卓应用

一次搜索同时打九个来源的曲库，主音源放不了的会员曲目自动降级到第三方聚合站拿完整音频。装好即用，不需要电脑配合。

![首页](screenshots/home.png)

---

## 安装

`Releases/BMFreeMusic-1.5.0.apk` — 0.64 MB，包名 `com.bmfreemusic.app`，Android 6.0+（minSdk 23 / targetSdk 34）。

传到手机点击安装，允许「安装未知来源应用」。

APK 内置一个用 Java 写的迷你 HTTP 服务器（`android/java/.../LocalServer.java`），承担静态托管、`/api/raw` 反代、音频流 Range 转发、图片代理、聚合站适配、本地已下载文件回流。前端是一套纯静态文件，直接打进 assets。

---

## 九个音源

| 音源 | 搜索 | 歌单 | 播放 | 歌词 |
|---|---|---|---|---|
| 网易云音乐 | ✔ | ✔ | ✔ 免费曲 | ✔ |
| QQ 音乐 | ✔ | ✔ | ✔ 免费曲 | ✔ |
| 酷狗音乐 | ✔ | ✔ | ✔ 免费曲 | ✔ |
| 酷我音乐 | ✔ | ✔ | ✔ | ✔ |
| 咪咕音乐 | ✔ | ✔ | 走兜底 | — |
| 哔哩哔哩 | ✔ | — | ✔ dash | — |
| 歌曲宝 | ✔ | — | ✔ | — |
| 下歌宝 | ✔ | — | ✔ | — |
| 歌曲海 | ✔ | — | ✔ | — |

最后三个是聚合站，把各平台音频转存过一遍，会员曲往往能拿到完整直链。

### 播放失败怎么降级

```
主音源解析失败
   ↓
① 聚合站：歌曲宝 → 下歌宝 → 歌曲海
   歌名×0.65 + 歌手×0.35 算相似度，≥0.62 才采用，命中 0.88 提前收手
   ↓
② 常规源：网易云 / QQ / 酷狗 / 酷我 / B站
   同源最多 2 个候选，总共 6 个
   ↓
③ 全挂才报错
```

在线候选地址会先用 `Range: bytes=0-1` 探测。除音频外，`quickAudioCheck()` 也接受二进制流、播放列表和部分视频类型。通过检查仍可能解码失败。

---

## 功能

**搜索** 将启用的音源分成两组并发查询，网易云和 QQ 一组，其余最多七个音源一组。每组完成后刷新结果，返回顺序可能影响最终列表，见下方检查记录。

**歌词两态** 默认三行窗口（上一行 / 当前行 / 下一行，当前行居中放大），点一下收起封面铺满全部歌词并跟随滚动。

**歌词翻译** 外语歌词（英 / 日 / 韩等）自动翻译成中文显示在原文下方，翻译来自 Bing；平台自带译文优先，失败时保留原文不影响播放。设置里可开关，切换即时生效。

**歌词跳转** 在歌词页把一句歌词拖到屏幕中央，右侧出现跳转按钮，点一下即跳到该句对应位置；拖动进度条后当前歌词也会重新精确居中。

**动效** 页面切换、磁贴、播放条过渡统一放慢到 180 / 300 / 520 / 680ms，配 emphasized 缓动；「减少动画」开关会真正关闭全部过渡。

**歌单迁移** 粘贴链接就行，整段分享文案、带中文的链接、`#/playlist?id=` 这种 hash 路由都能认。后台任务执行，切页面不中断。

**账号绑定** APK 里点「网页登录」直接打开平台官网，登录成功后自动抓取 Cookie。

**歌手简介** 曲目菜单和播放页的歌手名都能点，数据来自百度百科，带本名、外文名、国籍、出生日期等结构化字段。

**下载** 曲目菜单「下载到本地」，走系统 DownloadManager 存到 `Music/`。

**下载过的歌优先本地** 提交下载时写入索引。播放时先检查本地文件，检查失败后再尝试在线音源。歌词仍会单独请求。

**偏好设置** 在设置里勾选偏好音源和偏好曲风。搜索和换源时偏好平台排前面，优先级略高于同分匹配；「随便听听」会按偏好曲风抓歌。

**检查更新** 启动时经公共加速代理拉 `latest.json` 比对版本，有新版本弹窗，确认后直接下载并拉起安装器。12 小时内只查一次。

**通知栏控制** 封面、歌名、歌手，三个按钮切换。锁屏和耳机线控一并接管。

**歌单体检** 逐首探测真实可用性，播不了的标红并支持一键移除。

**自动播放兜底** 被系统拦截后记住状态，点页面任何地方都会自动续上。

**数据** 使用浏览器和原生存储保存状态，支持导出 JSON 和合并导入。

**桌面歌词** 悬浮窗只显示当前一句歌词，无背景、可调颜色与透明度。默认不接收触摸，绝不挡住下层应用点击；需要拖动时在设置里单独打开（可拖动就意味着会接收触摸）。

**亮暗双主题 + 强调色** 跟随系统或手动切换，另有 7 套强调色（蓝/红/绿/紫/橙/青/粉）。切换只换设计令牌，组件代码不动。

**开屏页** 可选图片或视频，自定义时长与静音。

---

## 目录结构

```
BMFreeMusic/
├── index.html                 应用外壳
├── latest.json                更新检查用的版本描述
├── android/assets/            打包进 APK 的前端副本（与 src/ 同步）
├── scripts/
│   ├── check-sources.mjs      音源自检
│   ├── push-to-github.sh      推送到 GitHub
│   └── push-to-github.bat
├── android/                   安卓工程（不用 Gradle）
│   ├── build-apk.sh           一条命令出 APK
│   ├── AndroidManifest.xml
│   ├── java/com/bmfreemusic/app/
│   │   ├── MainActivity.java   WebView 外壳 + 原生桥
│   │   ├── LocalServer.java    内置 HTTP 服务器
│   │   ├── PlaybackService.java 通知栏媒体控制
│   │   ├── Proxy.java          上游转发 + SSRF 防护
│   │   ├── Aggregator.java     聚合站 Java 实现
│   │   └── Json.java           极简 JSON
│   └── res/
├── Releases/                  发行包
├── assets/                    图标、赞助收款码
└── src/
    ├── css/
    │   ├── tokens.css         设计令牌（亮/暗两套）
    │   ├── base.css           Reset 与排版
    │   ├── layout.css         应用骨架
    │   ├── components.css     组件
    │   └── views.css          页面专属
    └── js/
        ├── app.js             入口：路由、播放条、快捷键
        ├── core/
        │   ├── store.js       状态 + 双通道持久化
        │   ├── player.js      播放内核
        │   ├── theme.js       主题
        │   ├── jobs.js        后台任务
        │   ├── playfail.js    失败标记
        │   ├── ranking.js     变体识别 + 去重 + 偏好源排序
        │   └── util.js
        ├── api/
        │   ├── gateway.js     走本地代理
        │   ├── sources.js     九个音源的适配
        │   ├── update.js      检查更新（代理 + 镜像）
        │   └── wiki.js        歌手简介
        ├── ui/
        │   ├── icons.js       Material Symbols
        │   ├── components.js  曲目行 / 磁贴 / 对话框
        │   ├── artistbio.js   简介弹窗
        │   ├── taskbar.js     顶部后台任务进度条
        │   ├── desklyrics.js  桌面歌词
        │   ├── splash.js      开屏页
        │   └── toast.js
        └── views/             九个页面 + 全屏播放
```

---

## 重新构建 APK

```bash
bash android/build-apk.sh
```

走 `aapt2 → javac → d8 → 打包 → zipalign → apksigner` 全手工链路，不需要 Gradle，也不需要 Android Studio。

| 组件 | 位置 |
|---|---|
| JDK 17 | `.buildenv/jdk-17.0.21+9`（305 MB，可删，重建时重新下载） |
| build-tools 34 | `%LOCALAPPDATA%\Android\Sdk\build-tools\34.0.0` |
| platforms/android-34 | `%LOCALAPPDATA%\Android\Sdk\platforms\android-34` |
| Python | 只用来往 APK 里注入 `classes.dex` |

签名密钥 `android/bmfm.keystore`（密码 `bmfm123456`，别名 `bmfm`），首次构建自动生成。覆盖安装必须用同一个密钥，**别删**。

---

## 移动端适配

手机上不是把桌面布局缩小，而是重新排了一遍。

| 问题 | 处理 |
|---|---|
| 5 列网格把标题压成一两个字 | ≤760px 改 3 列，专辑列隐藏、专辑名并进歌手行 |
| 封面被挤成竖条 | 固定 `40~44px` + `flex-basis` 锁死 |
| 播放条元素重叠 | 收起随机/循环/音量/全屏，只留上一首、播放、下一首、队列 |
| 全屏播放页被内容撑开滚动 | `overflow:hidden` + grid 三段分配，封面按 `min(78vw, 36vh, 380px)` 缩放 |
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

页面侧再补：`touch-action: manipulation`、`text-size-adjust: 100%`、`overscroll-behavior: none`，`viewport` 带 `user-scalable=no`。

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
| `Ctrl/⌘ + K` | 聚焦搜索 |
| `Esc` | 关闭浮层 |

安卓物理返回键：优先收浮层 → 关播放页 → 回上一页 → 双击退出。

---

## 音源自检

脚本需要一个提供 `/api/health` 和 `/api/raw` 的服务（APK 内置服务监听 `127.0.0.1:18321`，可用 `adb forward tcp:18321 tcp:18321` 转发到电脑后运行）。

```bash
BASE=http://127.0.0.1:18321 node scripts/check-sources.mjs 五月天
```

脚本检查六个常规音源的搜索，前四个还检查播放地址，只有网易云额外检查歌单和歌词。请查看各项输出，退出码为 0 仍可能有失败项。

聚合站单独验：

```bash
curl "http://127.0.0.1:18321/api/aggr/search?site=gequbao&kw=周杰伦&limit=3"
curl "http://127.0.0.1:18321/api/aggr/play?site=gequbao&id=4190"
```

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

网易云单曲链接会被迁移页拒绝。B 站链接可以识别，当前版本尚未实现歌单读取。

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

设置页可导出状态 JSON。导入只合并歌单、喜欢、设置和账号，已有同 ID 歌单会跳过。音频文件需要单独迁移。

---

## 赞助

首页 hero 下方有一条入口，点「赞助支持」进独立页面 `#/sponsor`。入口 10 秒后自动收起，点过就不再自动隐藏。

**无论你是否赞助，本播放器永远免费使用，开源万岁。**

---

## 源码检查记录

检查基于 **v1.2.2 · 26c202d**。本次只更新文档，以下问题仍存在于该版本。建议先修复会丢失搜索结果、播放错误曲目或影响数据恢复的问题。

### 离线复现

使用 Node.js 24.22.3 对 `src/js` 下 28 个 JS 文件和自检脚本执行 `node --check`，均通过语法检查。以下测试直接调用源码模块，用内存数据、模拟音频元素和模拟响应隔离设备与网络。A、B、C 表示不同曲目，队列测试关闭随机和循环。

| 问题 | 复现步骤与实际结果 | 原因与修复建议 |
|---|---|---|
| 搜索结果消失 | 只启用网易云和酷我，各返回一首不同的歌。让酷我晚 30 ms 返回，最终有两首。改成网易云晚 30 ms 返回，酷我的结果先显示又消失。 | [search.js L68–95](src/js/views/search.js#L68) 中网易云所在组调用 `apply(list, false)` 覆盖已有结果。只在搜索开始时清空列表，两组完成后都合并去重。 |
| 切歌失败后仍播放上一首 | 播放 A，再选择无法解析的 X。播放器显示 X 并进入错误状态，音频元素仍指向 A 且未暂停。 | [player.js L118–156](src/js/core/player.js#L118) 先更新当前曲目，解析成功后才替换音频。切歌时先停旧音频，失败时清除旧地址，避免点击播放又听到 A。 |
| 清空队列后又开始播放 | 启动 B 的加载，在解析完成前执行暂停和清空。等待加载结束，队列长度为 0，B 仍开始播放。 | [app.js L333–338](src/js/app.js#L333) 未使 [播放器](src/js/core/player.js#L118) 的加载请求失效。清空时递增请求序号，重置当前曲目、音频地址和待续播状态。 |
| 从空队列开始时首曲重复 | 向空队列追加 A、B，按播放后索引仍为 -1。按下一首又播放 A。 | [player.js L190–195](src/js/core/player.js#L190) 只在取曲时临时使用 0。[下一首](src/js/core/player.js#L249) 仍按 -1 加 1 计算。首次播放应同步保存索引并刷新高亮。 |
| 删除当前项后跳过下一首 | 播放 A、B、C 中的 A，再移除 A。队列指向 B，播放器仍为 A，按下一首直接播放 C。 | [store.js L427–436](src/js/core/store.js#L427) 仅调整索引，[移除按钮](src/js/app.js#L467) 未同步播放器。建议删除当前项时切到后继曲目，删空时停止。 |
| 备份导入遗漏数据 | 写入播放记录、队列、搜索历史和播放次数，导出后在空状态下合并导入，四项均为零或空列表。 | [设置页](src/js/views/settings.js#L746) 固定使用 [合并模式](src/js/core/store.js#L454)，只处理四类字段。建议保留合并功能，另提供完整恢复，并在覆盖前列出变化。 |
| 同一备份中的重复项未去重 | 在空状态导入含两个同 ID 歌单和两条相同喜欢记录的 JSON，两类记录都各保留两份。 | [store.js L459–466](src/js/core/store.js#L459) 只收集导入前的键。每添加一项就更新对应的集合。 |
| 损坏的歌单链接没有友好提示 | 调用 `parsePlaylistUrl('https://music.163.com/playlist/%')` 抛出 `URI malformed`。 | [util.js L253–258](src/js/core/util.js#L253) 的路径解码在异常处理之外，[迁移页](src/js/views/transfer.js#L104) 也在进入读取流程前调用解析器。捕获解码异常并提示重新复制链接。 |
| B 站迁移始终提示登录 | 用 `https://www.bilibili.com/audio/am12345` 可解析出 ID，但调用 `getPlaylist` 直接报需要登录。 | [sources.js L554–556](src/js/api/sources.js#L554) 无条件抛错，未检查账号。实现读取前应在[迁移页](src/js/views/transfer.js#L76) 标明暂不支持，避免用户反复登录。 |
| 自检全部失败仍返回成功 | 将脚本的所有请求模拟为 HTTP 200 和空对象，六个搜索都打印失败，进程退出码仍为 0。 | [check-sources.mjs L34](scripts/check-sources.mjs#L34) 仅打印失败，[主流程](scripts/check-sources.mjs#L205) 只统计异常且未使用计数。统一记录失败项，有失败时设置非零退出码。 |

### 源码可见，待设备验证

本次未编译或运行 Android 客户端，也未联网验证第三方音源。以下是建议在设备上执行的回归测试。

| 场景 | 代码依据与影响 | 验证及修复建议 |
|---|---|---|
| Android 下载取消或失败 | [app.js L555–573](src/js/app.js#L555) 调用原生方法后立即写索引。[MainActivity.java L394–420](android/java/com/bmfreemusic/app/MainActivity.java#L394) 异步提交任务，没有返回完成状态。[音乐库](src/js/views/library.js#L94) 将全部索引计为已下载。 | 取消一次下载后刷新音乐库。保存任务 ID，确认成功后再计入已下载，失败或取消时清理记录。 |
| Android 恢复旧配置 | [ConfigStore.java L106–155](android/java/com/bmfreemusic/app/ConfigStore.java#L106) 优先返回文件，只有无可用文件时才读取偏好存储。若文件写入失败但偏好存储更新成功，旧文件仍会优先返回。 | 用测试数据模拟旧文件可读、不可写且浏览器存储为空的重启。校验各副本并按有效的 `_savedAt` 选择最新状态。 |

---

## 已知限制

- 上游接口都是非公开的，随时可能变更；`check-sources.mjs` 就是为这种情况准备的。
- **维基百科在部分网络下不可达**，这时简介会显示百度百科的内容，来源标注在卡片底部。
- 咪咕只做搜索补全，音频地址需额外鉴权，播放自动降级。
- 聚合站依赖 HTML 解析，页面结构改动会导致失效——改 `android/java/com/bmfreemusic/app/Aggregator.java` 里的正则即可。
- 酷我部分曲目拿不到封面，显示占位图。
- B 站搜索偶尔返回 `-412 banned`，属于上游风控。
- 音乐版权归各平台所有，本项目只做聚合与播放，不存储任何音频文件。
