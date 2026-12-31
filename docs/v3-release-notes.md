# BM Free Music v3.0.0 测试候选版

- 曲库与备份。Android 和 Windows 接入 SQLite 曲库，提供每日备份、手动备份及恢复前保护快照。升级前可从「设置 → 数据」导出完整备份。
- 播放。新增播放布局、逐字歌词、歌词校准和本地语言版本导入。Windows 可在「设置 → 播放」开启三秒交叉淡化，且已移除桌面歌词。Android 提供原生播放内核和两种桌面小组件。
- 跨设备。WebDAV 同步默认关闭，启用时可先预览差异。支持局域网配对遥控、播放接力和 Android 向 Windows 传文件。私人音乐库可连接 OpenSubsonic 或 Jellyfin。
- 设置。赞助入口仅在设置页。音源统计包括洛雪解析链路，Windows 25 个、Android 28 个。Windows 检查更新使用桌面安装包。
- 兼容。候选包面向 Windows x64 与 Android 6.0 及以上。Android 10 模拟器已测，其他机型和车机宿主待验收。Android 启动失败页提供兼容模式，原生播放开关可在「设置 → 播放」切换。
- 安装。Android APK 使用调试签名，覆盖安装已在同签名调试包上验证。Windows 安装包未做 Authenticode 签名。正式签名升级、物理双机和规定的设备矩阵尚待验收。

## 当前测试产物

- [Android 调试 APK](../.buildenv/v3-candidate-cover/BMFreeMusic-3.0.0-android-debug.apk)（versionCode 300）
- [Windows x64 测试安装包](../.buildenv/v3-candidate-cover/windows/installer/BMFreeMusic-3.0.0-win-x64-setup.exe)
- [SHA-256 清单](../.buildenv/v3-candidate-cover/SHA256SUMS.txt)
- [逐项进度](v3-progress.md)与[验收记录](v3-validation.md)

当前结论为暂不可发布。正式签名覆盖升级、最新候选的窗口贯通和任务书要求的实机矩阵仍待验收。自动更新渠道继续指向已分发资产。
