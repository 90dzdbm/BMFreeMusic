# BM Free Music — Windows x86 桌面版

原生 WinForms 程序（纯 .NET Framework 4.7.2，x86 / 32 位）。
**不加载网页、不依赖 WebView2、不依赖浏览器**——界面全部自绘，音频由内置 NAudio 引擎解码播放。

## 运行

双击 `BMFreeMusic.exe` 即可，无需安装、无需管理员权限。

首次运行会在程序目录下创建 `data/state.json` 保存配置（主题、音源开关、收藏、歌单等）。
若程序目录不可写，会依次回退到 `%APPDATA%\BMFreeMusic` → `%LOCALAPPDATA%\BMFreeMusic` → `%TEMP%`。

## 目录内容

| 文件 | 说明 |
| --- | --- |
| `BMFreeMusic.exe` | 主程序（PE machine 0x014c，32 位 x86） |
| `NAudio.dll` | 音频解码与输出（NAudio 1.10.0） |
| `Newtonsoft.Json.dll` | JSON 序列化（Newtonsoft.Json 13.0.3） |
| `SHA256SUMS.txt` | 校验和 |
| `data/` | 运行时生成的状态目录 |

## 功能

- **九大音源聚合搜索**：网易云音乐、QQ 音乐、酷狗音乐、酷我音乐、咪咕音乐、哔哩哔哩、歌曲宝、下歌宝、歌曲海。搜索时 4 路并发，结果交错合并去重。
- **播放**：自动解析直链 → 下载 → NAudio 解码（MP3 直读 / FLAC、M4A 走 Media Foundation），支持进度跳转、音量、上一首/下一首、随机与循环。
- **歌词**：逐行解析 LRC，播放条实时显示当前一句。
- **歌单一键迁移**：粘贴网易云/QQ/酷狗/酷我/咪咕/B 站歌单链接，智能匹配同名歌曲并转移到本地歌单。
- **账号绑定**：为 6 个主流平台粘贴 Cookie 后即可获取带权限的内容。
- **外观**：Material 3 设计语言，跟随系统/浅色/深色三档主题，7 套强调色。
- **快捷键**：`空格` 播放/暂停，`F5` 聚焦搜索，`F7` 切换主题。

## 已知限制

- 咪咕音乐需要账号鉴权才能取播放直链，未绑定账号时该源只能搜索。
- B 站音源返回的是视频音频流，播放地址有时效性。
- 部分平台在未绑定账号时对高频请求有风控，建议在设置里减少启用的音源。

## 校验

```bash
sha256sum -c SHA256SUMS.txt
```

## 开源

项目地址：<https://github.com/90dzdbm/BMFreeMusic>
