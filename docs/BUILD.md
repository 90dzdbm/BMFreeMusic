# 开发与构建

共享前端在 `src/`。Android 入口在 `android/java/com/bmfreemusic/app/`，原生播放代码在 `android/media3/`。Windows 主进程在 `windows/main/`，桥接在 `windows/preload/`。

## 环境

- Windows x64，Node.js 20 或更新版本，npm。Windows 安装程序构建使用系统 .NET Framework 的 `csc.exe`。
- Android 构建使用 JDK 17、Android SDK Platform 36 和 Build Tools。设置 `JAVA_HOME` 及 `ANDROID_HOME`，或在 Android 工程本地设置 SDK 路径。
- Gradle Wrapper 首次运行会下载 Gradle 8.11.1。Android 的前端兼容包和二维码模块复用 Windows 子工程中的 npm 依赖。

## 运行与打包

在仓库根目录执行下列命令。

```powershell
npm --prefix windows ci
npm --prefix windows start
npm --prefix windows run package
npm --prefix windows run installer
```

Windows 可运行目录位于 `windows/out/BMFreeMusic-win32-x64/`。安装包生成在 `windows/.build/`，并复制到 `Releases/`。详细配置、沙箱和排错见 [Windows 工程说明](../windows/README.md)。

```powershell
Set-Location android
.\gradlew.bat assembleDebug
.\gradlew.bat assembleRelease
```

Android 构建产物在 `android/build/outputs/apk/`。调试包用于开发，发行包需要维护者使用既有证书签名。仓库中的 `android/sign-release.ps1` 可以用 `-Configure` 初始化本机凭据，再在后续构建后执行同一个脚本自动签名。原签名和凭据由维护者在本机提供。

## 测试

```powershell
node --test tests/verify-3.0.0.mjs
node tests/run-v3-offline.mjs
npm --prefix windows run typecheck
npm --prefix windows run test:unit
npm --prefix windows run test:e2e
```

E2E 会启用真实 Electron 窗口。Android WebView 回归可在启用调试的应用上经 ADB 转发 DevTools 后运行 `node tests/verify-v3-android-webview.mjs <本地端口>`。

## 发布流程

1. 核对 Android Manifest 的版本号、Windows 包与安装程序版本，以及更新日志。
2. 构建 Windows 安装包和 Android APK，验证 APK 证书、包名、版本号和各产物的 SHA-256。
3. 推送源码和相应的 `vX.Y.Z` 标签。在 GitHub Releases 从该标签创建发行版，上传两端安装包、更新记录和校验清单。
4. 等 GitHub 附件可下载后更新根目录 `latest.json`，分别核查 Android 与 Windows 的下载链接、文件大小和 SHA-256。

签名冲突时请先核对证书。Windows 打包目录被占用时，请先退出正在从该目录运行的实例。Electron 开发态启动即退出时，检查环境是否设置了 `ELECTRON_RUN_AS_NODE`。
