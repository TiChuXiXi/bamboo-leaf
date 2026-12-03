# 代码工作台

面向 Windows 10/11 的本地代码与 Git 工作台。M6 的 0.2.0 是 Windows 安装候选版。[预发行版下载](https://github.com/TiChuXiXi/bamboo-leaf/releases/tag/v0.2.0) · [Windows 用户指南](docs/WINDOWS_USER_GUIDE.md) · [M6 验收](docs/acceptance/M6.md) · [设计基线](docs/design/CODE_WORKSPACE_DESIGN.md)

## 搭建开发环境

Windows x64 需要 MSVC C++ Build Tools、Windows SDK 和 Microsoft Edge WebView2。初始化脚本使用 PowerShell、`curl.exe` 和 `tar.exe`。Node.js、pnpm、Rust、ripgrep、MinGit、包缓存及编译产物放在被 Git 忽略的 `runtime/`。pnpm 会在根目录创建 `node_modules/` 的工具入口。工作台优先使用系统 Git，便携 MinGit 用于本地开发回退。

```powershell
# 在项目根目录安装本地工具，再按锁文件安装依赖。
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/bootstrap.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 install
```

## 启动与验证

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
| 在交互式桌面复验 M2 Git 工作流 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m2-desktop.mjs` |
| 在交互式桌面复验 M3 历史与行归因（含 20,050 个提交） | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m3-desktop.mjs` |
| 在交互式桌面复验 M4 冲突、高级 Git、远程及按块暂存 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m4-desktop.mjs` |
| 在交互式桌面复验 M5 审阅、主题及文件预览 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m5-desktop.mjs` |
| 复验 M6 实际 NSIS 安装、升级、离线使用及卸载 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m6-installer.mjs` |
| 采集 M6 发行包启动、响应、内存、CPU 及忽略树样本 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m6-performance.mjs quick` |
| 采集 M6 发行包四小时混用样本 | `runtime/node-v22.23.2-win-x64/node.exe scripts/test-m6-performance.mjs soak` |
| 复验 M0 资源基线 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/measure-m0.ps1` |

M6 自动验收使用临时安装位置和独立配置。在运行安装测试前，把 0.2.0 安装包放到 `runtime/artifacts/M6/code-workspace-0.2.0-x64-setup.exe`，把由 M5 基线封装的 0.1.0 安装包放到同目录的 `upgrade-from-0.1.0-x64-setup.exe`。脚本检查已存在的正常安装并避免覆盖。首次安装测试会从安装位置复制用于性能和边界测试的精确候选版程序。原始性能样本以 JSONL 记录在同一产物目录。

release 产物路径为 `runtime/cargo-target/release/code-workspace.exe`，M0 资源基线写入 `runtime/m0-baseline.json`。将目录路径传给 release 可执行文件可直接打开项目。M1 支持懒加载文件树、多标签与分屏、按原编码保存、ripgrep 搜索和外部编辑冲突处理。最近项目、主题和布局存于 Windows 应用数据目录。[M0 依赖与 IPC 决定](docs/adr/0001-m0-foundation.md)

有仓库时可从标题栏打开「Git 历史」，按分支、作者、日期、提交说明、Hash 或路径筛选。打开已跟踪文本后，行尾归因可定位到提交及实际改动。编辑器中的「文件历史」和「逐行归因」可查看重命名前的提交与文件版本。

从「高级 Git」发起高级操作或处理进行中的操作。打开冲突文件可比较 Base、当前侧和对方侧。修改普通文本后，可从 Diff 的「查看 Git 差异块」暂存或取消暂存单个块。

[协作规范](AGENTS.md) · [任务索引](.project-memory/tasks/index.md)
