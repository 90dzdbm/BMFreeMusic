# BM Free Music — v1.1.0 → v1.2.1 更新总结

> 时间跨度：2026-11-14 → 2026-11-20
> 上一版：v1.1.0（commit `ad37626`）　本版：v1.2.1（versionCode 121）

---

## v1.2.0 — 大功能版（用户提出的 11 条需求逐条落地）

### 1. 绑定账户时跳转真正的登录界面
- **问题**：原先点「网页登录」跳的都是平台首页，进去还要自己再找登录按钮。
- **修复**：`MainActivity.java` 的 `LOGIN_URLS` 改成各平台真实登录页——QQ `y.qq.com/portal/profile.html`、酷狗 `m.kugou.com/user/login`、酷我 `www.kuwo.cn/login`、咪咕 `music.migu.cn/v3/personal/login`；网易云、B 站不变。
- **踩过的坑**：`y.qq.com/portal/login.html` 是 404，`passport.kugou.com` 是 403，都不能用。

### 2. 百科只走百度百科
- **背景**：维基百科（zh/en/wikidata/各镜像）在本机网络**全部超时**，留着只会让每次查歌手简介都先白等 9 秒。
- **修复**：`src/js/api/wiki.js` 全文重写，删掉 `wikiBio`/`wikiSummary`，只保留 `baiduBio(name)`，走百度百科 openapi `BaikeLemmaCardApi?scope=103&format=json&appid=379020&bk_key=<name>&bk_length=600`，字段过 `stripHTML` 清洗（国籍字段带 `<a>` 标签）。

### 3. 放弃网页端
- 删除 `server/`、`start.bat`、`sw.js`、`manifest.webmanifest`、`package.json`。
- `index.html` 去掉 manifest 引用，`app.js` 去掉 Service Worker 注册块，README 重写。
- 项目正式变成**纯 APK 应用**。

### 4. 偏好平台 + 偏好曲风
- `store.js` 的 settings 新增 `prefSources: []`、`prefGenres: []`；新增导出 `GENRES`（14 项：华语流行/欧美流行/日语/韩语/摇滚/民谣/电子/说唱/古风/爵士/R&B/动漫/粤语/纯音乐，每项 `{key,name,q}`）。
- 设置页新增两行 chip 选择器（`#prefSourceChips`、`#prefGenreChips`）。
- `searchAll` 把偏好源排前（交错合并先出）；`findAlternatives` 偏好源排前并 `+0.08` 加权（同分或略低时优先，但压不过明显更准的匹配）。
- 「随便听听」池子不足 8 首时，从偏好曲风随机挑一个 `.q` 当关键词，无偏好才回落「热歌」。

### 5. 启动检查更新
- 新增 `src/js/api/update.js`：依次试公共 GitHub 加速代理 → 直连 raw → github raw，取 `latest.json` 比对 `versionCode`。
- 新增根目录 `latest.json`（version / versionCode / apk / size / sha256 / notes）。
- 弹窗带版本徽章、体积、更新说明，动作「以后再说」「立即更新」。
- 原生侧新增 `ApkProvider.java`（极简 ContentProvider，`AUTHORITY="com.bmfreemusic.app.apk"`，`content://com.bmfreemusic.app.apk/update.apk`）——因为 targetSdk 34 下 `file://` 会 FileUriExposedException，引 AndroidX FileProvider 太重。
- `MainActivity.updateApk(url, filename)`：后台线程下载到 `getCacheDir()/update.apk`，每 5% 回报进度，完成后 `ACTION_VIEW` + `FLAG_GRANT_READ_URI_PERMISSION` 拉起安装器。

### 6. 设置开关卡顿
- `store.setSettings` 改成逐 key `JSON.stringify` 比对，无变化直接 return，有变化走 debounce 400ms 的 `save()` 而不是立即 `flush()`。
- `applyTheme` 加同值短路，切换 `data-theme` 期间给 `<html>` 挂 `.no-transition`，两帧后移除（几百个元素同时跑颜色过渡就是肉眼可见的卡）。
- 新增 `html.no-transition *{transition:none!important;animation-duration:0s!important}`。

### 7. 动画生硬
- `tokens.css` 补 `--ease-emphasized-decel`（cubic-bezier(0.05,0.7,0.1,1)）与 `--ease-emphasized-accel`。
- `view-in` 位移 10px→5px + scale(.998)，时长 320→260ms；`view-in-right/left` 18px→10px、300→240ms。
- `.track` row-in 220ms，`delay: calc(min(var(--i,0),14) * 12ms)`——原来 16ms 无上限，50 行时最后一行要等 800ms。
- `.tile` 240ms / `min(--i,14)*16ms`。统一用 decel 曲线。

### 8. 启动检查账户登录状态
- `app.js` 的 `checkBoundAccounts()` 遍历已绑定账号调 `verifyAccount(key, cookie)`，把失效的弹窗提醒重新登录。启动 6 秒后跑。
- 注意 `verifyAccount` 返回 `{ok:true,...}` / `{ok:false,error}`，**不是 `valid` 字段**。

### 9. 下载过的歌优先本地
- `LocalServer.java` 新增 `/api/local` 路由：从 `Environment.getExternalStoragePublicDirectory(DIRECTORY_MUSIC)` 取文件，支持 `Range: bytes=`（start-end 与 -suffix 两种），返回 206 + `Content-Range`。
- `resolveTrack` 开头先查 `store.settings.downloads`，本地文件 `quickAudioCheck` 通过就用本地，失败自动回落在线音源。

### 10. 音乐库新增「我下载的」
- `library.js` 的 tab 白名单加 `'downloads'`，新增 chip 与区块，顶部提示「共 N 首已下载 · 播放时优先使用本地文件，不联网」。

### 11.（暂缓执行）
- 「我决定前不要上传」——这条是硬约束，直到 v1.2.2 才解除。

---

## v1.2.1 — 稳定性版（用户真机反馈驱动）

### 华为 mate40e「界面滑不动」——根因定位
- **根因**：`.app { height: 100dvh; }`。`dvh` 是 Chrome 108 才引入的单位，华为 WebView 不认识 → 整条声明被丢弃 → `.app` 高度退回 auto → `.shell` 撑不出高度 → `body { overflow: hidden }` 锁死 → 手指怎么划都没反应。**与手势/touch-action 无关**，排查方向一开始就跑偏了。
- **修复**：新增 `fixAppHeight()`（`window.innerHeight || document.documentElement.clientHeight` 写入 `--app-h`，监听 resize / orientationchange / visualViewport.resize），CSS 改 `height: var(--app-h, 100vh)`；补 `html/body { height: 100% }`、`.main { min-height: 0 }`；`max-height: min(86dvh,800px)` 加 vh 兜底；删掉两处 `-webkit-overflow-scrolling: touch`（部分安卓 WebView 上会让滚动容器失效）。

### 老手机性能优化
- 全屏播放页 `filter: blur(64px) saturate(1.6)` → `blur(28px) saturate(1.35)`；`.scrim` 去掉 `backdrop-filter: blur(2px)`。
- `.track` 加 `content-visibility: auto` + `contain-intrinsic-size: auto 60px`。
- 新增 `detectLowEnd()`（`hardwareConcurrency<=4 || deviceMemory<=3` → html 加 `.low-end`），低端机关掉入场动画、隐藏 `.nowplaying__bg`、去 box-shadow。

### 版本号修正
- 关于页还写着 v1.1.0 → 同步为 v1.2.1；`Manifest` versionCode 120→121。
- 用户明确约束：**版本号永远是 1.x.0**。

---

## 附：同期的其它修复（跨版本）

| 类别 | 内容 |
|---|---|
| 封面失效 | `Proxy.java` 先 `conn.disconnect()` 再 `getContentType()`，断开后 header 失效返回 null → 改为 disconnect 之前读取。QQ 封面 `y.gtimg.cn/music/photo_new/T002R300x300M000<albummid>.jpg`、酷狗 `imge.kugou.com/stdmusic/240/<album_id>.jpg`、咪咕走 `imgItems`（03→02→[0]）。**酷我 `web_albumpic_short` 为空且路径带随机 hash，无法用 id 拼封面，只能占位图** |
| 换源验证 | `quickAudioCheck(url, timeout)` 用 `Range: bytes=0-1` 探活并校验 content-type 含 `/audio|octet-stream|mpegurl|mp4|video/`；`resolveTrack` 三级降级（原源 → 聚合站 → 其它常规源），每一级返回前都验 |
| 系统返回键 | `onKeyDown` 里 `evaluateJavascript` 是异步的、拿不到返回值 → 前端每 400ms 把 `computeCanBack()` 结果推给原生 `setCanGoBack`。消费顺序：qr-zoom → 播放页 → .scrim → 队列抽屉 → history.back() |
| 数据持久化 | localStorage + SharedPreferences 双写，启动比 `_savedAt` 时间戳取新。**根因是 WebView localStorage 按 origin 隔离，端口随机等于每次换新站点** |
| 歌单体检 | `playfail.js` 记录失败曲目，歌单页加「检查可用性」按钮，`pMap(...,3)` 并发探测，结果渲染为 `.health-banner` +「一键移除」 |
| 迁移提速 | `CONCURRENCY=4`、`MAX_SOURCES=4`，聚合站优先；`findBestMatch` 命中 ≥0.9 提前 break，最终 ≥0.62 才采用；`runTransferJob` 不碰 DOM |
| 歌词显示 | 全屏播放页打开时先 `renderLyric(player.lyric)`；`player._loadLyric` 的 catch 分支也要 emit 空歌词（原来静默导致永远停在「…」） |
| 全屏页尺寸 | 移动端 `np-art min(78vw,36vh,380px)`、`np-info justify-content:flex-start`、`np-lyrics flex:1` |
| WebView 尺寸 | `setSupportZoom(false)`、`setDisplayZoomControls(false)`、`setTextZoom(100)`、**`setLoadWithOverviewMode(false)`**（true 会为「一屏显示」整体缩小，是界面偏小的元凶）、`setOverScrollMode(NEVER)`；viewport 加 `user-scalable=no`；CSS `touch-action:manipulation` |
| 搜索提速 | `search.js` 拆 FAST=['netease','qq'] 与 slowList 两波并发，`apply(partial, append)` 按 key 去重 |
| 自动播放拦截 | `player` 加 `_waitingGesture`；`app.js` 的 `initGestureResume()` 监听 pointerdown→click/keydown，120ms 后若仍被拦则 resume |
| 下载功能 | `downloadTrack(track)` → `window.BMFMAndroid.download(url, filename)` 走 DownloadManager 存 `DIRECTORY_MUSIC`；Manifest 加 `WRITE_EXTERNAL_STORAGE` maxSdkVersion=28 |
| 桌面歌词（本轮新增） | 见 v1.2.2 之后继续演进 |
| 构建脚本 | `build-apk.sh` 被 python 写成 CRLF 导致 `aapt2 link` 续行反斜杠失效 → 统一 LF；javac 失败检测从「class 总数 <10」改成逐源文件校验对应 class 是否生成（LyricsService 编译失败时 APK 照样打出来且用旧 dex） |
