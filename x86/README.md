# BM Free Music — Windows x86 桌面版

版本：**1.2.2** ｜ 架构：**32 位 x86 (i386)** ｜ 端口：**18321**

## 运行

1. 解压 `BMFreeMusic-x86-1.2.2.zip` 到任意目录（路径含中文/空格均可）。
2. 双击 `BMFreeMusic.exe`。
3. 程序会在本机 `http://127.0.0.1:18321/` 启动内置服务，并以「应用窗口」模式打开界面。

命令行参数：

| 参数 | 作用 |
|---|---|
| `--check` | 自检（健康检查 / 静态资源 / 聚合站点 / 桥脚本），打印结果后退出 |
| `--serve` | 只启动内置 HTTP 服务，不打开界面 |

## 界面窗口

- **优先使用 WebView2** 嵌入。若系统未安装 **x86 版** WebView2 Runtime，程序会自动回退：
  启动系统已安装的 Edge / Chrome，以 `--app=http://127.0.0.1:18321/` 的无地址栏应用窗口打开（使用独立 profile，不干扰日常浏览）。
- 两种方式下界面功能完全一致，主题、播放、搜索、聚合音源、歌单迁移均可用。

## 数据存放位置

| 内容 | 路径 |
|---|---|
| 设置 / 歌单 / 账号等状态 | `%APPDATA%\BMFreeMusic\state.json`（不可写时依次退回 `%LOCALAPPDATA%\BMFreeMusic\`、程序目录 `data\`） |
| 浏览器 profile | `%LOCALAPPDATA%\BMFreeMusic\browser`（不可写时退回 `profiles\browser`） |
| WebView2 profile | `%LOCALAPPDATA%\BMFreeMusic\webview`（不可写时退回 `profiles\webview`） |
| 下载目录 | `%USERPROFILE%\Downloads\BMFreeMusic` |
| 错误日志 | 程序同目录 `bmfree.log` |

## 目录结构

```
BMFreeMusic.exe                 主程序（x86）
Microsoft.Web.WebView2.*.dll    WebView2 SDK（用于内嵌窗口）
WebView2Loader.dll              WebView2 本机加载库 (x86)
SHA256SUMS.txt                  校验和
web/                            前端资源（index.html + src/ + assets/）
```

## 校验

```bash
sha256sum BMFreeMusic.exe web/index.html   # 对照 SHA256SUMS.txt
```

## 已知限制

- 端口固定 18321：浏览器端 localStorage 按 origin 隔离，更换端口会导致本地数据不可见。
- 账号绑定在桌面版请使用「粘贴 Cookie」方式（网页登录按钮需原生环境）。
- 桌面歌词悬浮窗属于 Android 特性，桌面版不提供。

源码见仓库 `desktop/src/`，构建脚本 `desktop/build-desktop.sh`。
