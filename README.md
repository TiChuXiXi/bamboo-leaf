# BambooLeaf（BL）

面向 Windows 10/11 的本地代码与 Git 工作台。M6 的 0.2.3 是 Windows 10/11 x64 安装候选版。[预发行版下载](https://github.com/TiChuXiXi/bamboo-leaf/releases/tag/v0.2.3) · [Windows 用户指南](docs/WINDOWS_USER_GUIDE.md) · [M6 验收](docs/acceptance/M6.md) · [设计基线](docs/design/CODE_WORKSPACE_DESIGN.md)

## 搭建开发环境

Windows x64 需要 MSVC C++ Build Tools、Windows SDK 和 Microsoft Edge WebView2。初始化脚本使用 PowerShell、`curl.exe` 和 `tar.exe`。Node.js、pnpm、Rust、ripgrep、MinGit、包缓存及编译产物放在被 Git 忽略的 `runtime/`。pnpm 会在根目录创建 `node_modules/` 的工具入口。工作台优先使用系统 Git，便携 MinGit 用于本地开发回退。

```powershell
# 在项目根目录安装本地工具，再按锁文件安装依赖。
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/bootstrap.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 install
```

## 启动与验证

统一使用下表的项目脚本构建。Windows release 输出为 `runtime/cargo-target/release/BambooLeaf.exe`，桌面截图和回归日志放在 `runtime/artifacts`。

| 操作 | 命令 |
| --- | --- |
| 开发启动 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 dev` |
| 前端类型检查、Rust 格式与编译检查 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 check` |
| 前端和 Rust 测试 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 test` |
| Windows release 构建 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 build` |
| 启动已构建的 release | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 start` |
| 生成 NSIS 安装包 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 bundle` |
| 在 Windows 临时目录生成隔离测试样本 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/new-m0-fixtures.ps1` |
| 在交互式桌面验证原生目录选择与多窗口 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-m0-desktop.ps1` |
| 在交互式桌面复验 M1 工作流 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m1-desktop.mjs` |
| 复验 Git 专项日常闭环 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-git-ux-desktop.mjs g5` |
| 在交互式桌面复验 M2 Git 工作流 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m2-desktop.mjs` |
| 在交互式桌面复验 M3 历史与行归因（含 20,050 个提交） | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m3-desktop.mjs` |
| 在交互式桌面复验 M4 冲突、高级 Git、远程及按块暂存 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m4-desktop.mjs` |
| 在交互式桌面复验 M5 审阅、主题及文件预览 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m5-desktop.mjs` |
| 复验 M6 实际 NSIS 安装、升级、离线使用及卸载 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m6-installer.mjs` |
| 采集 M6 发行包启动、响应、内存、CPU 及忽略树样本 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m6-performance.mjs quick` |
| 采集 M6 发行包四小时混用样本 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m6-performance.mjs soak` |
| 复验 M0 资源基线 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/measure-m0.ps1` |

历史 M6 安装与性能复验使用临时安装位置和独立配置。将 `BAMBOOLEAF_M6_FIXTURES` 设置为 `runtime` 之外的历史夹具目录。目录包含当时的 `code-workspace-0.2.0-x64-setup.exe`、`upgrade-from-0.1.0-x64-setup.exe`，以及首次安装测试留存的 `installed-0.2.0` 性能夹具。边界测试直接使用当前 BambooLeaf release，原始性能样本仍写入 `runtime/artifacts/M6/`。桌面回归默认在系统临时目录创建 WebView2 测试配置。

开发版可执行文件为 `runtime/cargo-target/release/BambooLeaf.exe`。NSIS 打包沿用现有安装登记，供旧版升级使用。M0 资源基线写入 `runtime/m0-baseline.json`。将目录路径传给 release 可执行文件可直接打开项目。M1 支持懒加载文件树、多标签与分屏、按原编码保存、ripgrep 搜索和外部编辑冲突处理。最近项目、主题和布局存于 Windows 应用数据目录。[M0 依赖与 IPC 决定](docs/adr/0001-m0-foundation.md)

从左侧工具轨切换项目、变更、搜索和历史。Ctrl+P 打开文件名查找，Ctrl+Shift+F 打开项目全文搜索。版本历史支持拖动、收起、最大化和横跨工作区。打开已跟踪文本后，按住 Alt 点击行尾提交记录可定位到提交。编辑器更多菜单可打开文件历史和各行提交记录。

在「变更」中勾选文件、双击查看差异，再提交或提交并推送。Ctrl+K 打开提交区。「更多变更操作」可打开暂存区模式和变更审阅。顶栏分支按钮用于选择分支，「同步」用于获取、拉取和推送，Git 菜单提供版本标签、临时保存、冲突恢复及远程仓库设置。「查看 Git 差异块」可暂存或移出单个差异块。

[Git 专项重构验收](docs/acceptance/GIT_UX.md)

[桌面界面重构验收](docs/acceptance/UI_REDESIGN.md) · [协作规范](AGENTS.md) · [任务索引](.project-memory/tasks/index.md)
