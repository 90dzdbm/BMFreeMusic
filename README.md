<p align="center">
  <img src="assets/icon-180.png" alt="BM Free Music 应用图标" width="92">
</p>

<h1 align="center">BM Free Music</h1>

<p align="center"><strong>一次搜索，听你想听的那一首。</strong></p>

<p align="center">
  面向 Android 和 Windows 的音乐播放器。把不同平台的搜索结果按歌曲整理，<br>
  在同一个播放器里找歌、读歌词、管理自己的音乐库。
</p>

<p align="center">
  <a href="https://github.com/90dzdbm/BMFreeMusic/releases/latest"><img alt="最新发行版" src="https://img.shields.io/github/v/release/90dzdbm/BMFreeMusic?style=flat-square&amp;color=5677b8"></a>
  <a href="https://github.com/90dzdbm/BMFreeMusic/releases"><img alt="发行版下载量" src="https://img.shields.io/github/downloads/90dzdbm/BMFreeMusic/total?style=flat-square&amp;color=5677b8"></a>
  <a href="https://github.com/90dzdbm/BMFreeMusic/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/90dzdbm/BMFreeMusic?style=flat-square&amp;color=5677b8"></a>
  <br>
  <a href="https://github.com/90dzdbm/BMFreeMusic/commits/main/"><img alt="最近提交" src="https://img.shields.io/github/last-commit/90dzdbm/BMFreeMusic?style=flat-square&amp;color=5677b8"></a>
  <a href="https://github.com/90dzdbm/BMFreeMusic/issues"><img alt="开放问题" src="https://img.shields.io/github/issues/90dzdbm/BMFreeMusic?style=flat-square&amp;color=5677b8"></a>
</p>

<p align="center">
  <a href="#下载安装"><strong>下载 Android / Windows</strong></a> ·
  <a href="#界面展示">界面展示</a> ·
  <a href="#常见问题">常见问题</a> ·
  <a href="#开发与构建">开发与构建</a> ·
  <a href="README_EN.md">English</a>
</p>

<p align="center">
  <img src="docs/images/banner.png" alt="BM Free Music 的 Windows 和 Android 实际界面" width="960">
</p>

## 下载安装

| 平台 | 系统 | 安装文件 | 下载 |
| --- | --- | --- | --- |
| Android | Android 6.0 及以上 | APK | [打开最新发行版](https://github.com/90dzdbm/BMFreeMusic/releases/latest) |
| Windows | Windows 10 / 11，x64 | EXE 安装程序 | [打开最新发行版](https://github.com/90dzdbm/BMFreeMusic/releases/latest) |

打开发行页面的 **Assets**，按系统选择文件。也可在[全部发行版](https://github.com/90dzdbm/BMFreeMusic/releases)查找旧版本。安装包文件名随版本变化。

- **Android** 下载 APK 后打开，按系统提示允许当前应用安装。覆盖安装需要相同签名且版本号允许升级。
- **Windows** 下载以 `-win-x64-setup.exe` 结尾的安装包，运行后选定安装目录。
- **校验文件** 如果发行页面附有 SHA-256 清单，可在 Windows 用 `Get-FileHash -Algorithm SHA256 <文件路径>` 计算并比对。

下文展示仓库中的 **v3.0.0**。安装包的可用版本以 Releases 页面为准。

## 为什么用 BM Free Music

- **一首歌，一行结果。** 多平台结果按歌名和歌手归在一起，来源在行内可选。搜索会区分原唱、翻唱、伴奏和现场等版本，具体区分取决于上游元数据。
- **让可用性检查提前。** v3.0.0 的预检失败后会继续检测备用源，优先试启用的 B 站和洛雪链路。跨库换源比对歌名、歌手和时长，播放成功后还会记住该曲最近使用的音源。
- **认真听，也可以认真读。** 全屏播放器提供多种封面与歌词布局，支持手动读词、点句跳转、切回当前句。逐字高亮取决于歌词是否包含字词时间戳。
- **曲库跟着你走。** 收藏、歌单和最近播放可在本机管理。需要跨设备时，可以导出备份，或主动启用 WebDAV 同步。

## 界面展示

### Windows

<p align="center"><img src="docs/images/preview-desktop.png" alt="Windows 发现、聚合搜索、全屏播放、歌词、音乐库和深色设置" width="960"></p>

### Android

<p align="center"><img src="docs/images/preview-mobile.png" alt="Android 发现、搜索、播放、歌词、音乐库、设置和深色界面" width="840"></p>

## 功能

| 用途 | 功能 |
| --- | --- |
| 搜索和迁移 | 多平台搜索、分组展示、来源筛选和偏好排序。导入支持的歌单链接或分享文字，可选择智能换源或保留原版本。 |
| 播放与外观 | 封面和歌词布局、浅色与深色主题、强调色、减动效选项、独立播放队列。 |
| 歌词 | 同步滚动、逐字高亮、原文与译文显示、逐曲时间校准，支持导入带时间戳的本地译文和罗马音。 |
| 音乐库 | 收藏、歌单、最近播放、本地文件、SQLite 曲库、每日和手动备份、合并导入或完整恢复。 |
| 跨设备 | 可选 WebDAV 同步，支持预览差异。Android 和 Windows 提供局域网配对、手机遥控电脑、播放接力与向电脑传文件。 |
| 私人库 | 连接自身有权访问的 OpenSubsonic 或 Jellyfin 服务，在应用内浏览、搜索和播放。 |

## 平台支持

| Android | Windows |
| --- | --- |
| Media3 播放、媒体通知栏、两种桌面小组件、WebView 兼容启动入口 | x64 桌面程序、托盘播放、系统媒体控制、自选下载路径、可选三秒交叉淡化 |

平台的音源与系统集成有所不同。Android 可使用部分 Windows 端不提供的网页聚合来源。Android Auto 宿主发现和实机连播仍待验证。

截图来自 v3.0.0 开发构建和 Android 模拟器。曲目与封面为演示内容。

## 快速上手

1. 打开「搜索」，输入歌名或歌手。展开一条结果即可查看可选来源。
2. 在「设置 → 音源」调整来源、预检模式与洛雪链路。播放条可进入全屏播放器，队列在主界面单独打开。
3. 在「音乐库」查看收藏和最近播放，通过歌单迁移导入支持的链接。需要搬迁设备时，先在「设置 → 数据」导出备份。

## 常见问题

<details>
<summary>如何安装更新并保留已有数据？</summary>

从 [Releases](https://github.com/90dzdbm/BMFreeMusic/releases/latest) 选对应平台安装包，或者在设置中检查更新。升级前可导出备份。Android 若提示签名冲突，请保留旧应用和数据，先核对下载渠道与签名。

</details>

<details>
<summary>打开应用后显示空白怎么办？</summary>

Android 若出现启动诊断页，可以从该页尝试兼容模式。Windows 启动诊断见 [桌面版说明](windows/README.md#六启动排错)。反馈时请附版本、系统、Android WebView 版本（适用时）和启动现象。

</details>

<details>
<summary>为什么部分歌曲暂时无法播放？</summary>

可用性受上游接口、网络、账号权限和版本匹配限制。只有试听片段时，应用可能尝试其他已启用来源。若暂时找不到相符曲目，可稍后重试或手动选择结果中的来源。

</details>

<details>
<summary>怎样备份和还原歌单？</summary>

打开「设置 → 数据」导出备份。导入时先看预览，再选择合并或完整恢复。下载的音频文件需单独转移。若使用 WebDAV，还可以先预览两端差异再同步。

</details>

<details>
<summary>哪些歌单链接可以导入？</summary>

把支持平台的歌单链接或整段分享文字粘贴到歌单迁移页。网易云和 QQ 歌单也可用 `netease:歌单ID` 或 `qq:歌单ID`。B 站收藏夹使用数字 fid，需要绑定对应账号。B 站音频歌单和合集链接暂不支持。

</details>

<details>
<summary>如何提交可复现的问题或查看旧版本？</summary>

在 [Issues](https://github.com/90dzdbm/BMFreeMusic/issues) 附上版本、系统、复现步骤、预期和实际结果。分享日志或截图前请移除 Cookie、服务器凭据和个人路径。历史记录见 [CHANGELOG.md](CHANGELOG.md)。

</details>

## 近期更新

GitHub 最新正式发行版可在 [Releases](https://github.com/90dzdbm/BMFreeMusic/releases/latest) 查看。v2.3.0 修复了备份队列索引、暂停后误恢复和歌词手动滚动等问题。仓库 v3.0.0 的主要变化如下。

- 曲库接入 SQLite，增加每日备份、手动备份及恢复前快照。
- 全屏播放器新增布局、逐字歌词和逐曲校准。Android 加入 Media3 与桌面组件。
- 预检失败后自动验证备用音源，优先 B 站与洛雪，并核对歌曲身份。
- 新增可选的 WebDAV 同步、局域网配对与私人音乐库。

[查看完整更新日志](CHANGELOG.md)

## 后续方向

继续验证 Android 真机、弱网和跨设备协作场景，并根据使用反馈改善播放与同步稳定性。详见 [ROADMAP.md](ROADMAP.md)。

## 开发与构建

项目共用 `src/` 前端，Android 宿主位于 `android/`，Windows Electron 宿主位于 `windows/`。

```powershell
npm --prefix windows ci
npm --prefix windows start
```

Android SDK、Gradle、Windows 打包、测试和签名流程见 [构建指南](docs/BUILD.md)。

## 参与贡献

欢迎报告问题、补充真机测试、改进文档或提交修复。可先在 [Issues](https://github.com/90dzdbm/BMFreeMusic/issues) 描述现象，也可以通过 [Pull Requests](https://github.com/90dzdbm/BMFreeMusic/pulls) 提交改动，并注明验证范围。

## 致谢

感谢 [洛雪音乐](https://github.com/lyswhut/lx-music-desktop) 生态的贡献者，以及 [Electron](https://github.com/electron/electron)、[AndroidX Media3](https://github.com/androidx/media) 和 [sql.js](https://github.com/sql-js/sql.js) 的维护者。

## 隐私与版权

应用在设备上保存曲库、设置和播放记录。搜索、播放和歌词功能会向相应内容服务请求数据，使用平台登录时请求可能携带本机保存的会话 Cookie。WebDAV 和私人音乐库需要主动配置，数据会发送到所选服务；局域网协作需要配对。导出的备份应由使用者妥善保存。

本仓库不分发音乐音频。第三方音乐、封面和歌词的权利归各自权利人，使用时请遵循服务条款并取得所需授权。软件免费使用，赞助入口位于设置页。

## 许可证

仓库目前未声明统一的项目许可证。第三方组件依其各自许可证使用。

## Star History

[![BMFreeMusic Star History](https://api.star-history.com/svg?repos=90dzdbm/BMFreeMusic&type=Date)](https://www.star-history.com/#90dzdbm/BMFreeMusic&Date)

<p align="center"><a href="https://github.com/90dzdbm/BMFreeMusic">BM Free Music on GitHub</a></p>
