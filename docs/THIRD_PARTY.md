# 第三方组件与安装包来源

## 随安装包分发

| 组件 | 取得方式和声明 |
| --- | --- |
| ripgrep 15.2.0 Windows MSVC x64 | 从上游 15.2.0 发布下载并由 `scripts/bootstrap.ps1` 校验固定 SHA-256。保留同一上游归档的 `COPYING`、`LICENSE-MIT` 和 `UNLICENSE`。已安装文件位于 `tools/ripgrep`。 [ripgrep 上游发布](https://github.com/BurntSushi/ripgrep/releases/tag/15.2.0) |
| Microsoft Edge WebView2 Evergreen Runtime | NSIS 封装微软独立安装程序。由微软维护并在缺失时由安装程序安装。 [WebView2 分发说明](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution) [Tauri Windows 安装说明](https://v2.tauri.app/distribute/windows-installer/#webview2-installation-options) |
| NSIS 与 Tauri NSIS 辅助插件 | 由锁定版本的 Tauri CLI / bundler 获取并校验。NSIS 作为构建工具生成安装程序。 [NSIS 许可](https://nsis.sourceforge.io/License) [Tauri 代码及许可](https://github.com/tauri-apps/tauri) |

## 使用及构建依赖

已安装工作台沿用系统 Git for Windows 及凭据管理器。MinGit 是本项目的开发回退工具。Node.js、pnpm、Rust、MSVC 和 Windows SDK 均属于开发运行链，不是工作台的用户依赖。 [Git for Windows 发布](https://github.com/git-for-windows/git/releases)

来源、完整版本及完整性信息见根目录 `pnpm-lock.yaml` 与 `src-tauri/Cargo.lock`。主要组件包括 Vue、Pinia、Naive UI、Lucide、CodeMirror、Lezer、Tauri、notify、encoding_rs、chardetng、image、zip、serde 及 pulldown-cmark。各组件使用上游许可，锁文件可用来定位对应版本的上游代码和声明。
