# BM Free Music — 项目完整上下文（供其他模型重建本项目）

> 本文件是给「换一个模型、只读这份文件」用的完整规格。读完即可在不询问原作者的情况下重建 BMFreeMusic 项目。
> 仓库：https://github.com/90dzdbm/BMFreeMusic （public，main 分支）
> 当前版本：**1.2.2**（versionCode 161），commit `db2076a`（标签 `v1.2.2` → `6a9b46a`）

---

## 0. 一句话需求（最初的完整提示词）

> 「帮我制作一个安装网络播放器，设计语言模仿谷歌系软件，支持亮色和暗色主题，播放源来自网络各知名音乐站，也可以绑定各大音乐平台的账号，支持外部歌单一键转移，这个项目所有的文件都放在工作区下的 BMFreeMusic。」

拆解为 7 条硬需求：
1. 网络音乐播放器（不是本地播放器）
2. 视觉语言模仿 Google 系软件 → Material 3 设计令牌
3. 亮色 + 暗色双主题（跟随系统 + 可手动切换）
4. 播放源来自各知名音乐站 → 多平台聚合
5. 可绑定各大音乐平台账号（Cookie 登录）
6. 外部歌单一键转移（换源迁移）
7. 全部文件放在 `BMFreeMusic/` 目录下

后续演进到 Android APK 形态（WebView 外壳 + 内置 HTTP 服务器），加了桌面歌词、开屏页、检查更新、赞助页、聚合站兜底等。

---

## 1. 技术选型与总原则

| 决策 | 选择 | 原因 |
|---|---|---|
| 前端 | **纯静态 ES Module，无构建步骤** | 改一行刷新即生效；APK 侧直接把 `src/` 打进 assets，不用打包器 |
| 后端 | Node `http` 服务器（浏览器版）/ Java `LocalServer`（APK 版） | 只做静态托管 + 反代，不需要框架 |
| 反代必要性 | 所有平台接口都有 CORS / Referer 校验，浏览器直连必失败 | 所以必须本地代理 |
| UI 体系 | 手写 Material 3 令牌（CSS 变量），**不用 color-mix** | 老版本 Android WebView 不支持 `color-mix`，派生色必须显式写死 |
| 依赖 | **零第三方依赖**，连 `package.json` 都不需要 | APK 用原生 `aapt2/javac/d8/apksigner` 全手工链路，不走 Gradle |
| 图标 | 内联 SVG（Material Symbols 风格路径） | 避免字体/图标文件依赖，离线可用 |

---

## 2. 目录结构（当前仓库真实状态，92 个受版本控制的文件）

```
BMFreeMusic/
├── index.html                 应用外壳（顶栏 / 导航轨 / 播放条 / 队列抽屉 / modal 宿主 / audio 元素）
├── manifest.webmanifest       PWA 清单（standalone，theme_color #0b57d0）
├── sw.js                      Service Worker（只缓存外壳）
├── latest.json                更新检查用的版本描述
├── README.md                  用户向文档（12 KB）
├── 更新.txt                   空文件，本地草稿，**永不入库**（.gitignore 第 39 行）
├── assets/
│   ├── icon-192/512/180/32.png, icon-maskable-512.png, favicon.ico
│   ├── icon-source.jpg        图标原图（爱因斯坦照片）
│   └── sponsor-alipay.jpg / sponsor-wechat.jpg   赞助收款码
├── screenshots/               12 张 README 用截图
├── scripts/
│   ├── check-sources.mjs      音源自检（需本地服务在 5173）
│   ├── push-to-github.sh      推送脚本（部署密钥 or GITHUB_TOKEN）
│   └── push-to-github.bat
├── android/                   安卓工程（无 Gradle）
│   ├── build-apk.sh           一条命令出 APK
│   ├── AndroidManifest.xml    package=com.bmfreemusic.app, versionCode=161, versionName=1.2.2
│   ├── bmfm.keystore          签名密钥（密码 <LOCAL_SIGNING_PASSWORD>，别名 bmfm）—— 已入库
│   ├── res/                   mipmap 各级图标 + values/strings.xml
│   ├── test/TestAgg.java
│   └── java/com/bmfreemusic/app/
│       ├── MainActivity.java    WebView 外壳 + 全部 @JavascriptInterface 原生桥
│       ├── LocalServer.java     内置 HTTP 服务器（静态 + /api/raw + /api/stream + /api/img + /api/media + /api/local + /api/aggr/*）
│       ├── PlaybackService.java 通知栏媒体控制（前台服务）
│       ├── Proxy.java           上游转发 + SSRF 防护
│       ├── Aggregator.java      聚合站（歌曲宝/下歌宝/歌曲海）Java 实现
│       ├── ConfigStore.java     配置文件多路径读写
│       ├── ApkProvider.java     content://com.bmfreemusic.app.apk/update.apk
│       ├── LyricsService.java   桌面歌词悬浮窗服务
│       └── Json.java            极简 JSON 解析
├── Releases/
│   ├── BMFreeMusic-1.2.2.apk        634828 字节
│   ├── BMFreeMusic-1.2.2-source.zip 124 files
│   ├── SHA256SUMS.txt
│   └── release-notes.md
├── docs/
│   ├── CHANGELOG-1.1.0-to-1.2.1.md
│   └── PROJECT-CONTEXT.md           （本文件）
└── src/
    ├── css/
    │   ├── tokens.css      设计令牌（亮/暗两套 + 7 套强调色）
    │   ├── base.css        Reset、排版、滚动条、骨架屏、reduced-motion
    │   ├── layout.css      顶栏 / 导航轨 / 主区 / 播放条 / 队列抽屉 + 响应式断点
    │   ├── components.css  按钮 / 卡片 / 磁贴 / 曲目行 / 开关 / 滑块 / 对话框 / 任务条 …
    │   └── views.css       页面专属（hero / 播放页 / 迁移向导 / 设置项 / 歌词 …）
    └── js/
        ├── app.js          入口：路由、播放条、队列、快捷键、本地文件、事件委托
        ├── core/
        │   ├── store.js    状态 + 双通道持久化（localStorage ↔ 原生）
        │   ├── player.js   播放内核（<audio> 封装）
        │   ├── theme.js    亮/暗/跟随系统 + 强调色
        │   ├── ranking.js  变体版本识别 + 去重 + 偏好源排序
        │   ├── jobs.js     后台任务中心
        │   ├── playfail.js 播放失败标记
        │   └── util.js     工具函数（相似度、URL 解析、并发控制…）
        ├── api/
        │   ├── gateway.js  走本地代理的 fetch 封装
        │   ├── sources.js  九个音源适配
        │   ├── update.js   检查更新（代理 + 镜像）
        │   └── wiki.js     歌手简介（百度百科）
        ├── ui/
        │   ├── icons.js       内联 SVG 图标表 + hydrateIcons
        │   ├── components.js  曲目行 / 磁贴 / 对话框 / 菜单 / 列表注册表
        │   ├── toast.js       通知条
        │   ├── taskbar.js     顶部后台任务进度条
        │   ├── desklyrics.js  桌面歌词（原生桥 + 浏览器降级）
        │   ├── splash.js      开屏页
        │   └── artistbio.js   歌手简介弹窗
        └── views/
            ├── discover.js  首页
            ├── search.js    搜索
            ├── library.js   音乐库
            ├── playlist.js  歌单（在线 / 本地 / 喜欢）
            ├── transfer.js  歌单一键迁移（三步向导）
            ├── accounts.js  账号绑定
            ├── settings.js  设置（五页二级菜单）
            ├── sponsor.js   赞助页
            └── nowplaying.js 全屏播放页（覆盖层，非路由）
```

---

## 3. 设计语言（Material 3 / Google 系）

### 3.1 令牌
`src/css/tokens.css` 定义全部变量，**切换主题只换令牌，不改组件**。

- 亮色块：`:root, [data-theme="light"]`；暗色块：`[data-theme="dark"]`
- 语义令牌：`--primary` `--on-primary` `--surface` `--surface-1..3` `--on-surface` `--outline` `--outline-variant` `--error` `--success` `--shadow-1..3` `--skeleton` `--scrollbar`
- 强调色 7 套（`data-accent` 属性）：blue `#0b57d0` / red `#d93025` / green `#1e8e3e` / purple `#7627bb` / orange `#e8710a` / teal `#007b83` / pink `#d01884`
  每套必须显式给出：`--accent-strong` `--accent-hover` `--accent-soft` `--accent-container` `--accent-on-container` `--accent-dark-container` `--accent-dark-soft` `--accent-tint` `--accent-tint-strong`
- 形状圆角 4→999px；间距 4px 基准；字体栈 Google Sans / Product Sans / Roboto / PingFang SC / Microsoft YaHei
- 缓动：`--ease-emphasized: cubic-bezier(0.05, 0.7, 0.1, 1)`
- 高度 z 分层

### 3.2 关键布局规则
- 顶栏 64px；导航轨 92px（宽屏）/ 底部栏（≤620px）；主区 max-width 1560px
- 播放条 88px：`.playbar__now` 300px、`.transport__play` 48px 实心圆、`#seek` 进度条、tabular-nums
- 断点：1180 / 980 / 820 / 620px
- **任务条必须插在 `.app` 的第一个子元素**（普通 flex 列子项），绝不能用 `position:fixed; top:0`，否则压住顶栏（这是 v1.3.0 的真实 bug）

---

## 4. 路由表

`src/js/app.js` → `parseHash()`：

| hash | view | params |
|---|---|---|
| `#/discover` | discover | — |
| `#/search?q=xxx` | search | q |
| `#/library?tab=liked\|playlists\|recent` | library | tab |
| `#/playlist/<source>/<id>` | playlist | source, id |
| `#/local/<id>` | playlist | local |
| `#/liked` | playlist | liked=true |
| `#/recent` | library | tab=recent |
| `#/accounts` | accounts | — |
| `#/transfer` | transfer | — |
| `#/settings` | settings | page=''（一级目录） |
| `#/settings/<appearance\|audio\|playback\|data\|about>` | settings | page |
| `#/sponsor` | sponsor | — |

导航轨 6 项：发现 / 搜索 / 音乐库 / 迁移 / 账号 / 设置。

---

## 5. 九个音源

`src/js/core/store.js` 的 `SOURCES`：

| key | 名称 | 色值 | logo | 备注 |
|---|---|---|---|---|
| netease | 网易云音乐 | #c20c0c | 网 | |
| qq | QQ 音乐 | #1aab5a | Q | |
| kugou | 酷狗音乐 | #1e6fff | 酷 | |
| kuwo | 酷我音乐 | #ff7500 | K | |
| migu | 咪咕音乐 | #e6005c | 咪 | 播放走兜底 |
| bilibili | 哔哩哔哩音频 | #ff6699 | B | 走 dash 音频 |
| gequbao | 歌曲宝 | #31c27c | 宝 | aggregator |
| xiagebao | 下歌宝 | #0aa1ed | 下 | aggregator |
| gequhai | 歌曲海 | #2b6cb0 | 海 | aggregator |
| local | 本地文件 | #0b57d0 | 本 | 不算平台 |

`BINDABLE_SOURCES` = 全部去掉 local 与 aggregator。
`DEFAULT_STATE.settings.enabledSources` 默认启用前 9 个（不含 local）。

### 5.1 各平台实际接口（`src/js/api/sources.js`）

**网易云** `netease`
- 搜索：`POST https://music.163.com/api/cloudsearch/pc`，body `s=<kw>&type=1&limit=&offset=&total=true`，cookie `appver=2.0.2; os=pc`
- 歌单：`https://music.163.com/api/v6/playlist/detail?id=<id>&n=1000&s=8`；返回 trackIds 多于 tracks 时，用 `/api/song/detail?ids=[...]` 每 400 个一批补齐并按 ids 顺序重排
- 播放：`POST /api/song/enhance/player/url/v1?ids=[id]&level=<standard|higher|exhigh|lossless>&encodeType=flac`，失败退到 `https://music.163.com/song/media/outer/url?id=<id>.mp3`
- 歌词：`/api/song/lyric?id=&lv=1&kv=1&tv=-1`

**QQ 音乐** `qq`
- 搜索：`https://c.y.qq.com/soso/fcgi-bin/client_search_cp?...&new_json=1&w=<kw>`
- 歌单：`https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?...&disstid=<id>`
- 播放：`POST https://u.y.qq.com/cgi-bin/musicu.fcg`，`req_0.module='vkey.GetVkeyServer'`、`method='CgiGetVkeyServer'`、param `{guid,songmid:[mid],songtype:[0],uin:'0',loginflag:1,platform:'20'}` → `sip[0] + midurlinfo[0].purl`
- 歌词：`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=&format=json&nobase64=1&g_tk=5381`

**酷狗** `kugou`
- 搜索：`https://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=&page=&pagesize=&showtype=1`
- 歌单：`.../api/v3/special/song?specialid=`
- 播放：`https://www.kugou.com/yy/index.php?r=play/getdata&hash=&album_id=&mid=`
- 歌词：`krcs.kugou.com/search` → `lyrics.kugou.com/download`

**酷我** `kuwo`
- 搜索：`http://search.kuwo.cn/r.s?all=&ft=music&itemset=web_2013&client=kt&pn=&rn=&rformat=json&encoding=utf8`（用 `looseJSON` 容错解析）
- 歌单：`http://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=`
- 播放：`https://antiserver.kuwo.cn/anti.s?type=convert_url&format=mp3&response=url&rid=MUSIC_<rid>`
- 歌词：`https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=`

**咪咕** `migu`
- 搜索：`https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?isCorrect=1&text=&pageNo=&pageSize=&searchSwitch={"song":1,...}`
- 歌单：`https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/query_playlist_detail.do?playlistId=`
- 播放：**故意抛错**「咪咕音频地址需要鉴权，已自动尝试其它音源」→ 走兜底

**哔哩哔哩** `bilibili`
- 搜索：`https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=`
- 播放：`/x/web-interface/view?bvid=` → cid → `/x/player/playurl?...&fnval=16&fourk=1`，取 `dash.audio[]` 中码率最高的一条
- 歌词：无

### 5.2 统一数据模型

Track：`{ key:"src:id", id, source, name, artist, album, duration(ms), cover, extra }`
歌单对象：`{ id, source, name, desc, cover, creator, trackCount, tracks:[Track] }`

> **坑（v1.5.0 修）**：`getPlaylist()` 返回的是**歌单对象**不是数组。早期版本误写成 `for (const t of list)` 导致 `list is not iterable`，同时打断歌单页 / 首页榜单 / 歌单迁移三条路。正确实现：取 `pl.tracks` 后按 `t.key || t.source:t.id` 去重，再 `{...pl, tracks: out, trackCount: pl.trackCount || out.length}`。

### 5.3 搜索合并策略
`searchAll(keyword, {sources, limit, page})`：并发上限 4，单源失败静默，按轮询桶交错合并（先回先显示，不等最慢的）。
`apply()` 后调用 `dedupeAndRank(results, prefSources)`（`src/js/core/ranking.js`）：
- `variantInfo()` 识别 Live / Remaster / 伴奏 / 纯音乐 / 现场 等变体标记
- 原曲排前，变体排后；完全相同的 key 丢弃
- `prefSources` 命中的源在同分时优先

### 5.4 播放失败降级链（README 里的规则，代码也要一致）

```
主音源解析失败
  ↓
① 聚合站：歌曲宝 → 下歌宝 → 歌曲海
   score = 歌名相似度×0.65 + 歌手相似度×0.35，≥0.62 才采用，命中 0.88 提前收手
  ↓
② 常规源：网易云 / QQ / 酷狗 / 酷我 / B站，同源最多 2 候选，总共 6
  ↓
③ 全挂才报错
```
每个候选 URL 先 `Range: bytes=0-1` 探一次，确认 `Content-Type: audio/*` 才使用。
相似度算法在 `src/js/core/util.js`：`similarity(a,b)` —— 完全相同=1，互相包含=0.9，否则 bigram Dice `2*inter/(gx.size+gy.size)`；`normalize()` 小写、去空格与括号标点。

---

## 6. 账号绑定

`src/js/views/accounts.js`。每平台给「网页登录」（APK 内 `openLogin` 直接打开官网，登录后自动抓 Cookie）与「粘贴 Cookie」两条路。

| 平台 | 需要的 Cookie |
|---|---|
| 网易云 | `MUSIC_U` + `__csrf` |
| QQ 音乐 | `uin` + `qm_keyst` |
| 酷狗 | `KuGoo` + `token` |
| 酷我 | `kw_token` |
| 咪咕 | `uid` + `token` |
| B站 | `SESSDATA` |

校验接口：
- 网易云 `POST https://music.163.com/api/nuser/account/get`
- B站 `https://api.bilibili.com/x/web-interface/nav`（看 `data.isLogin`）
- 酷狗 `https://www.kugou.com/yy/index.php?r=user/get_user_info`
- QQ 用正则 `uin=\d+` 且含 `qm_keyst=`
- 酷我 / 咪咕 做长度校验

页面必须明示：Cookie 只存本地 localStorage（或原生 ConfigStore），只经 127.0.0.1 代理转发。

---

## 7. 歌单一键迁移（三步向导）

`src/js/views/transfer.js`
1. **粘贴链接** → `parsePlaylistUrl(raw)` 识别平台 → `getPlaylist(source, id)`
2. **预览与匹配** → 选目标歌单名、模式 `rematch`（智能换源，推荐）/ `keep`（原样保留）→ 显示预览列表
3. **写入歌单** → `runTransfer()`：并发 3，逐首在所有启用源搜索，按 `0.65×歌名 + 0.35×歌手 ≥ 0.62` 换源；日志 `✔ 歌名 → 平台` / `✘ 歌名 未找到可替代音源，保留原样`；同名歌单则合并，否则新建；结束显示成功/未匹配/保留三项统计

`parsePlaylistUrl`（`src/js/core/util.js`）要能认：
- 网易云 `music.163.com` `?id=` / `/playlist/`
- QQ `y.qq.com` `?id=` / `?dissid=` / `/playsquare/` / `/taoge/`
- 酷狗 `specialid` / `/special/single/` / `/plist/list/`
- 酷我 `pid` / `/playlist_detail/`
- 咪咕 `/v3/music/playlist/`
- B站 `fid` / `sid`
- 裸数字 → 网易云；`platform:id` 语法

---

## 8. 设置页（五页二级菜单）

`src/js/views/settings.js`，`PAGES`：

| 一级项 | key | 内容 |
|---|---|---|
| 外观 | appearance | 主题（亮/暗/跟随系统）、强调色 7 选、动画开关、开屏页（启用/选择媒体/时长 1–10s/静音）、播放器样式、全屏播放页样式（blur/gradient/plain）、播放页歌词字号 12–28px、桌面歌词开关 + **颜色** + **透明度(10–100%)** + **可拖动开关** |
| 音源 | audio | 启用源勾选（至少留 1 个）、首选音质、每源返回条数、**偏好音源 prefSources**、**偏好曲风 prefGenres** |
| 播放 | playback | 自动下一首、随机、音量 |
| 数据 | data | 导出 JSON / 导入 JSON / 清空最近播放 / 重置所有数据、配置文件路径显示 |
| 关于 | about | 版本号、GitHub 仓库链接、代理状态检测、配置文件路径 |

`DEFAULT_STATE.settings` 全量字段：

```js
theme:'system', accent:'blue', quality:'standard', volume:0.8, muted:false,
repeat:'off', shuffle:false,
enabledSources:['netease','qq','kugou','kuwo','migu','bilibili','gequbao','xiagebao','gequhai'],
autoNext:true, searchLimit:30, proxyPrefix:'/api',
apiBases:{netease:'',qq:'',kugou:'',kuwo:'',migu:'',bilibili:''},
showLyrics:true, animations:true,
prefSources:[], prefGenres:[], downloads:[], lastUpdateCheck:0,
npStyle:'blur', npFontSize:16,
deskLyrics:false, deskLyricsColor:'#ffffff', deskLyricsAlpha:0.9, deskLyricsDraggable:false,
splashEnabled:false, splashMedia:'', splashType:'image', splashDuration:2.5, splashMuted:true,
playerStyle:'classic'
```

---

## 9. 播放器内核

`src/js/core/player.js`（`export const player = new Player()`）
- 状态机 `idle | loading | playing | paused | error`
- 事件总线 `on/emit`，事件名：`track, state, time, duration, lyric, error, buffering, queue, queueindex, volume, repeat, shuffle, fallback, blocked, ended`
- 方法：`playTrack(track,{queue,index})` `playList(tracks,startIndex)` `toggle()` `pause()` `resume()` `next(manual)` `prev()` `jumpTo(index)` `seek(ms)` `setVolume(v)` `toggleMute()` `setRepeat(mode)` `cycleRepeat()` `toggleShuffle()` `currentLyricIndex()`
- `_resolveToken` 防止过期请求覆盖新曲；`_handleEnded` 尊重 `autoNext` 与 `repeat`
- `_updateMediaSession()` 设置 MediaMetadata + play/pause/prev/next/seekto（配合通知栏）
- 歌词解析 `parseLrc()`：正则 `\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]`，按时间排序

---

## 10. 快捷键（`initHotkeys()`）

| 键 | 作用 |
|---|---|
| Ctrl/⌘+K | 聚焦搜索框 |
| 空格 | 播放 / 暂停 |
| ← / → | ±5 秒 |
| ↑ / ↓ | 音量 ±5% |
| F | 全屏播放页 |
| M | 静音 |
| S | 随机 |
| R | 循环模式 |
| Q | 播放队列 |
| Shift+N / Shift+P | 下一首 / 上一首 |
| Esc | 关闭播放页 / 队列 |

输入框聚焦时全部快捷键失效。

---

## 11. 本地代理协议

### 浏览器版（Node，端口 5173）
`POST /api/raw` `{url, referer, cookie, method, body, headers}` → 转发并回传上游状态与 Content-Type
`GET /api/stream?u=...&ref=...` → Range 透传（206 / accept-ranges: bytes）
`GET /api/img?u=...&ref=...` → 图片代理，内存缓存 1 小时
`GET /api/health` → `{ok:true, app, version, node, uptime}`

安全：`assertSafeTarget()` 只允许 http(s)，并拦截 localhost / 127. / 10. / 192.168. / 169.254. / 172.16-31 / ::1 / fd.. / fe80: 等内网地址（SSRF 防护）。

### APK 版（Java `LocalServer.java`）
同上，另加：`/api/media?f=`（本地媒体 Range）、`/api/local`（下载过的歌优先本地）、`/api/aggr/sites` `/api/aggr/search` `/api/aggr/play`（三个聚合站）。

---

## 12. 原生桥（MainActivity.java 的 @JavascriptInterface）

| 方法 | 用途 |
|---|---|
| `available()` / `platform()` | 环境探测 |
| `openLogin(url)` | 打开平台官网登录 |
| `toast(msg)` | 原生 Toast |
| `setCanGoBack(bool)` | 返回键交给 WebView |
| `loadStore()` / `saveStore(json)` / `clearStore()` | 双通道持久化 |
| `saveMedia(filename, mime, base64)` / `mediaUrl(name)` | 开屏媒体存取 |
| `canDrawOverlay()` / `requestOverlayPermission()` | 悬浮窗权限 |
| `enableDeskLyrics()` / `disableDeskLyrics()` / `updateDeskLyrics(current)` / `deskLyricsReady()` | 桌面歌词 |
| `setDeskLyricsStyle(color, alpha)` | 歌词颜色 + 透明度 |
| `setDeskLyricsDraggable(bool)` | 是否可拖动（= 是否接收触摸） |
| `configPath()` | 配置文件位置 |
| `updatePlayback(...)` / `hidePlayback()` | 通知栏播放控制 |
| `download(url, name)` | 系统 DownloadManager 下载 |
| `updateApk(url)` | 拉起安装器 |

**双通道持久化**：`ConfigStore.java` 写入路径优先级
1. `Environment.getExternalStorageDirectory()/BMFreeMusic/bmfm_config.json`
2. `Environment.getExternalStoragePublicDirectory(DIRECTORY_DOCUMENTS)/BMFreeMusic/`
3. `ctx.getExternalFilesDir(null)/BMFreeMusic/`
4. `ctx.getFilesDir()/BMFreeMusic/`
5. SharedPreferences(`bmfm_store` / `state_json`) 兜底

写入只落第一个可写路径；读取按序扫描，取 `lastModified` 最新的一份。`mediaDir()` / `mediaFile(name)` / `saveMedia(filename, mime, byte[])` 存为 `splash_<ts>.<ext>`。

---

## 13. 桌面歌词（LyricsService.java）

- Service + `WindowManager` 悬浮窗，`TYPE_APPLICATION_OVERLAY`
- 根视图是**单个 TextView**：无背景、只有 `setShadowLayer(dp(6),0,dp(1),Color.argb(220,0,0,0))` 保证浅色壁纸可读；空歌词显示 "♪"
- **只显示当前一句**（`updateDeskLyrics(current)` 不再传 next）
- **默认不接收触摸**：窗口 flags 带 `FLAG_NOT_TOUCHABLE`，绝不挡下层应用点击
- **可拖动是独立开关**：因为「可拖动」和「可触摸」在 Android 上是同一件事，`setTouchable(boolean)` 运行时增删 `FLAG_NOT_TOUCHABLE`；开=可拖但会挡点击，关=不挡点击
- 拖动位移超过 `ViewConfiguration.getScaledTouchSlop()` 才算拖动；抬手把位置存 SharedPreferences(`bmfm_lyrics`, key x/y)，下次启动恢复
- **软件在前台时隐藏**：`LyricsService.appForeground` 默认 true；`MainActivity.onResume()` → `notifyForeground(this, true)`，`onStop()` → `notifyForeground(this, false)`（**必须在 onStop，不是 onPause** —— onPause 会被新窗口/软键盘触发）；前台时 `root.setVisibility(View.GONE)`
- **崩溃防护（v1.4.0 修复的全部要点）**：
  - 去掉 `FLAG_LAYOUT_NO_LIMITS`，宽度用 `WRAP_CONTENT` + `Gravity.TOP|START`（部分 ROM 对 NO_LIMITS 直接崩）
  - 所有 `addView` / `updateViewLayout` / `removeView` 一律 `mainHandler.post` 到主线程
  - `attach` / `detach` 用 `synchronized(lock)` 串行化，避免 "View not attached" 竞态
  - 每次操作前检查 `root.getWindowToken() != null`
  - 全部 try/catch，失败时彻底清空 root/tvCurrent 状态重来
  - `Settings.ActionManageOverlayPermissionIntent` 在 android-34 不存在 → 用 `new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:"+pkg))` + `FLAG_ACTIVITY_NEW_TASK`

---

## 14. 检查更新（src/js/api/update.js）

顺序：**PROXIES（9 条前缀代理）→ 直连 raw → github raw → MIRRORS（3 条镜像）**

PROXIES：`gh-proxy.com` → `githubproxy.cc` → `ghproxy.net` → `ghfast.top` → `gh.llkk.cc` → `hub.gitmirror.com` → `gh.akams.cn` → `ghproxy.cn` → `ghproxy.cc`
MIRRORS：`bgithub.xyz/${REPO}/raw/${BRANCH}/latest.json` → `gitclone.com/github.com/${REPO}/raw/...` → `raw.gitmirror.com/${REPO}/${BRANCH}/latest.json`

`pingProxy(base, timeout=4000)`：对代理根路径发 HEAD，`status < 500 || status === 405` 视为可达；**先 ping 再取 latest.json**，不通立刻换下一个。`checkUpdate({silent, onStep})` 的 onStep 把「正在连接加速代理 gh-proxy.com」「代理不可用，尝试直连 GitHub」等实时显示在顶部任务条上。

`latest.json` 格式：
```json
{"version":"1.2.2","versionCode":161,"size":634828,"sha256":"f2302497...","url":"...","notes":"..."}
```
版本号三处必须同步：`android/AndroidManifest.xml`、`src/js/views/settings.js`、`src/js/api/update.js`（CURRENT_CODE / CURRENT_NAME）。

**本机实测（2026-11-20）**：githubproxy.cc / gh-proxy.com / ghproxy.net 取 raw 正确（200）；ghfast.top / gh.llkk.cc / hub.gitmirror.com / gh.akams.cn / bgithub.xyz / gitclone.com / raw.gitmirror.com 连不上（000）。注意：**latest.json 必须已推到远端**，否则所有代理都 404 —— v1.2.2 之前就踩过这个坑（当时 origin/main 里没有 latest.json）。

---

## 15. 构建与发布

### 构建 APK
```bash
bash android/build-apk.sh
```
链路：`aapt2 → javac → d8 → 打包 → zipalign → apksigner`，无 Gradle、无 Android Studio。
依赖：`.buildenv/jdk-17.0.21+9`、`%LOCALAPPDATA%\Android\Sdk\build-tools\34.0.0`、`%LOCALAPPDATA%\Android\Sdk\platforms\android-34`、Python（只用来注入 classes.dex）。

**构建脚本的三个坑**：
1. 脚本文件必须是 **LF 行尾**（CRLF 会让 `aapt2 link` 的续行反斜杠失效，报 `missing required flag -o`）
2. javac 的输出不能被 `| grep -v ... || true` 吞掉，否则编译失败也会打出 APK（旧 dex）
3. 校验方式要**逐源文件检查对应 class 是否存在**（`rel` 去掉 `java/` 和 `build/gen/` 前缀 → `build/classes/<rel>.class`），缺一个就 `exit 1`；只比对 class 总数 <10 会漏判

### 签名
`android/bmfm.keystore`，密码 `<LOCAL_SIGNING_PASSWORD>`，别名 `bmfm`。
证书 SHA-256：`ad2733836cb5d022dc6a2536ab1c2c1e2d6010ecdadab2938d555f76fb25547b`
DN=`CN=BM Free Music, OU=App, O=BM, L=Beijing, ST=Beijing, C=CN`
**必须入库**（.gitignore 用 `!android/bmfm.keystore` 放行），否则换机后无法覆盖安装。

### 推送
```bash
GIT_SSH_COMMAND="ssh -i ~/.ssh/bmfm_deploy -o IdentitiesOnly=yes" git push origin main
```
部署密钥：`~/.ssh/bmfm_deploy`（ed25519，注释 `bmfm-deploy@90dzdbm`），公钥
`ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPD18VuwTdSQfunqPILY+24LzzXSyi5WDykZhjq1gyKN bmfm-deploy@90dzdbm`
仓库 `git@github.com:90dzdbm/BMFreeMusic.git`，public，main。
不带 `IdentitiesOnly=yes` 会 `Permission denied (publickey)`。
也可 `GITHUB_TOKEN=ghp_xxx bash scripts/push-to-github.sh`。

**GitHub Release 由用户自己上传**，助手只负责打包（用户 2026-11-20 明确要求）。

### 版本历史（标签）
- v1.1.0 / v1.2.0 / v1.2.1：早期功能成型
- v1.2.2（code 161）：桌面歌词触摸穿透 + 样式可调、代理扩充、歌单解析修复 —— **上一发行版**（2026-11-20），GitHub 上的旧 release
- 开发中用过 v1.3.0 / v1.4.0 / v1.5.0 / v1.6.0 编号，后统一回退到 1.2.2 对外发布
- **v2.0.0（code 200，2026-12-26）—— 当前发行版，重大更新**：继 v1.2.2 之后的首个正式版本。界面整体重做（Apple HIG 风格）、搜索一首歌一行多平台来源、试听片段自动换源、新增 Hi 歌曲音源、外语歌词 Bing 自动翻译、歌词拖到中央点击跳转、动效放慢、修复 v1.2.2 问题清单 16 项。未 push 前远端 latest.json 还是旧值。

### Releases 目录
只保留当前版本：`BMFreeMusic-2.0.0.apk`、`BMFreeMusic-2.0.0-source.zip`、`SHA256SUMS-2.0.0.txt`、`release-notes.md`。
sha256：
- apk `168b00262704f218dda6740e871d4ca35dbb2c02a7f9b872d0558b2b718b86b4`（655312 字节）
- source.zip `d360098381bcb82300151779a187d25ec4d51db9a54d7a419c720999665c1e28`（1968255 字节，111 个文件，由 `git archive --format=zip -o Releases/BMFreeMusic-2.0.0-source.zip HEAD` 生成，不含 apk/zip/keystore 之外的忽略项）
- 旧版本（1.2.2–1.5.0）的二进制产物在本地已被清掉，只存在于 GitHub 旧 release 上。

---

## 16. .gitignore 关键条目

```
.buildenv/
android/build/
android/assets/
*.apk
*.idsig
*.keystore
!android/bmfm.keystore     ← 必须放行
_shot/
node_modules/
Releases/*.apk
Releases/*.zip
新版本改进建议.txt
更新.txt                     ← 用户硬性要求：永不入库
```

> `更新.txt` 曾被一个提交带进远端（`e6d8a99`），内容是空文件。后经 `mv .git 备份 → git init 重建 → force push` 修正（`git filter-branch` 报 "not a git repository" 失败）。现在它为空文件且被 gitignore，`git ls-files | grep 更新` 无输出。

---

## 17. 历史 bug 清单（重建时不要重犯）

| 版本 | 问题 | 根因 | 修法 |
|---|---|---|---|
| v1.3.0 | 顶部进度条压住搜索栏 | `.taskbar` 用 `position:fixed; top:0`，与 64px 顶栏完全重叠 | 改成 `.app` 首个 flex 子项 + `max-height` 过渡 |
| v1.3.0 | 桌面歌词偶发崩溃 | 非主线程操作窗口 / NO_LIMITS / attach 竞态 / android-34 无该 Intent | 整文件重写，见 §13 |
| v1.4.0 | 「解析歌单」报 `list is not iterable` | `getPlaylist` 把歌单**对象**当数组迭代 | 见 §5.2 |
| v1.4.0 | 桌面歌词挡住下层应用点击 | 悬浮窗默认接收触摸 | 默认加 `FLAG_NOT_TOUCHABLE`，可拖动拆成独立开关 |
| v1.4.0 | 检查更新拿不到 latest.json | 远端仓库里没有 latest.json | 已随 v1.2.2 推上远端 |
| — | 换机后装不上/装成两个应用 | 历史 versionCode 偏低 + 密钥未入库 | versionCode 提到 161，密钥入库 |

---

## 18. 验证手段（无真机时的探针法）

- **headless Edge 探针**：必须带 `--user-data-dir=/tmp/edgep1`（否则进程挂住不返回）；页面放项目根 `_shot/` 下用相对路径引 index.html；探针页与被测页面同源才能读 `contentDocument`；结果在 timeout 内用 `grep -o "<title>[^<]*</title>"` 抓
- **Node 单测**：临时 `_t.mjs` 注入假 impl 跑真实模块路径，测完删除
- **音源自检**：`node scripts/check-sources.mjs 周杰伦`（需本地服务在 5173）
- **APK 校验**：`aapt2 dump badging BMFreeMusic.apk` 看 `versionCode` / `versionName`

---

## 19. 给下一个模型的注意

1. **改代码用 grep 先确认真实文本再替换**，python 字符串 replace 的锚点必须核对（历史多次因锚点错导致静默失败）。
2. **改完必须回归歌单解析**（v1.3.0 就是只测了设置/播放/搜索，漏了歌单页与迁移页）。
3. **不要擅自 push 到 GitHub**（除用户明确许可）。
4. **不要上传 `更新.txt` 和 `新版本改进建议.txt`**。
5. **不要代发 GitHub Release**，用户自己上传。
6. **APK 侧禁用 `color-mix`、`FLAG_LAYOUT_NO_LIMITS`、`Settings.ActionManageOverlayPermissionIntent`**。
7. **禁用 `setLoadWithOverviewMode(true)`**（会让 WebView 整体缩小）；配套 `setUseWideViewPort(false)`、`setTextZoom(100)`、`setSupportZoom(false)`。
8. 新增功能记得三处同步版本号：`AndroidManifest.xml` / `settings.js` / `update.js`。
