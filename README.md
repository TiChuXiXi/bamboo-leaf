# 代码工作台

面向 Windows 10/11 的本地代码与 Git 工作台。M2 已交付暂存与未暂存 Diff、提交和基本分支及远程同步。[M2 交付报告](docs/acceptance/M2.md) · [V1.0 设计基线](docs/design/CODE_WORKSPACE_DESIGN.md)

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
| 在交互式桌面采集 release 资源 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/measure-m0.ps1` |

release 产物路径为 `runtime/cargo-target/release/code-workspace.exe`，资源采集结果写入 `runtime/m0-baseline.json`。将目录路径传给 release 可执行文件可直接打开项目。M1 支持懒加载文件树、多标签与分屏、按原编码保存、ripgrep 搜索和外部编辑冲突处理。最近项目、主题和布局存于 Windows 应用数据目录。[M0 依赖与 IPC 决定](docs/adr/0001-m0-foundation.md)

[协作规范](AGENTS.md) · [任务索引](.project-memory/tasks/index.md)
