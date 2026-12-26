# BM Free Music v2.1.2（Android / Windows）

本发行版只提供最新版本安装包。

## 统一版本：2.1.2

- 安装包：`BMFreeMusic-2.1.2.apk`
- versionCode：232，versionName：2.1.2
- Windows 安装包：`BMFreeMusic-2.1.2-win-x64-setup.exe`
- Windows 安装器、应用内版本、更新清单及安装包文件名均为 2.1.2。
- 恢复启动时的“正在检查更新”进度提示。
- 修复赞助页面文案与聚合音源数量显示。
- 使用与 Android 2.1.1 相同的签名证书，可直接覆盖安装。

## Windows 2.1.2

- 支持自定义安装位置，默认安装到当前用户目录。
- 保留启动失败时的提示、兼容模式重试与诊断日志。
- 更新检查统一读取最新的 `latest.json`，Windows 与 Android 已分版本。
- 安装界面可选择安装位置；静默安装可使用 `--silent --dir=<目录>`。

## 校验

见本发行版的 `SHA256SUMS-2.1.2.txt`；GitHub 发行页同时展示每个附件的 SHA-256。

## 注意

- Windows 安装包未做商业代码签名，首次运行可能出现 SmartScreen 提示。
- 网络音乐平台可能要求登录、会员或版权许可；登录凭证仅保存在本地。
