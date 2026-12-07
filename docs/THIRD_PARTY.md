# 第三方组件与安装包来源

## 随安装包分发

| 组件 | 取得方式和声明 |
| --- | --- |
| ripgrep 15.2.0 Windows MSVC x64 | 从上游 15.2.0 发布下载并由 `scripts/bootstrap.ps1` 校验固定 SHA-256。保留同一上游归档的 `COPYING`、`LICENSE-MIT` 和 `UNLICENSE`。已安装文件位于 `tools/ripgrep`。 [ripgrep 上游发布](https://github.com/BurntSushi/ripgrep/releases/tag/15.2.0) |
| Microsoft Edge WebView2 Evergreen Runtime | 安装器会检查本机运行时，缺少时从微软下载并安装。 [WebView2 分发说明](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution) [Tauri Windows 安装说明](https://v2.tauri.app/distribute/windows-installer/#webview2-installation-options) |
| NSIS 与 Tauri NSIS 辅助插件 | 由锁定版本的 Tauri CLI / bundler 获取并校验。NSIS 作为构建工具生成安装程序。 [NSIS 许可](https://nsis.sourceforge.io/License) [Tauri 代码及许可](https://github.com/tauri-apps/tauri) |

## 使用及构建依赖

已安装工作台沿用系统 Git for Windows 及凭据管理器。MinGit 是本项目的开发回退工具。Node.js、pnpm、Rust、MSVC 和 Windows SDK 均属于开发运行链，不是工作台的用户依赖。 [Git for Windows 发布](https://github.com/git-for-windows/git/releases)

来源、完整版本及完整性信息见根目录 `pnpm-lock.yaml` 与 `src-tauri/Cargo.lock`。主要组件包括 Vue、Pinia、Naive UI、Lucide、CodeMirror、Lezer、Tauri、notify、encoding_rs、chardetng、image、zip、serde 及 pulldown-cmark。各组件使用上游许可，锁文件可用来定位对应版本的上游代码和声明。

## Tauri NSIS 安装模板

`src-tauri/installer-template.nsi` 和 `src-tauri/installer-upgrade-page.nsh` 基于 Tauri CLI 2.13.0 的 NSIS 模板，按 MIT 许可证使用。 [上游模板](https://github.com/tauri-apps/tauri/tree/9379ff12ec0d87b969bb3e845acc5e34f19f5b31/crates/tauri-bundler/src/bundle/windows/nsis) · [上游许可](https://github.com/tauri-apps/tauri/blob/9379ff12ec0d87b969bb3e845acc5e34f19f5b31/LICENSE-MIT)

> MIT License
>
> Copyright (c) 2017 - Present Tauri Apps Contributors
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.
