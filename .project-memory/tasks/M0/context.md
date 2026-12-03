# M0 · 工程基础与技术集成

## 场景、目标与前置依赖

让已确定的 Windows + Tauri 2 / Rust / Vue 3 / TypeScript 技术栈真实可启动、可构建并可验证，为后续模块提供窗口、IPC、主题和任务基础。不重新选型或做视觉投票。无前序软件阶段；开始前核对用户正式指令、实际仓库状态、Windows 工具链和 Git/WebView2/ripgrep 可用性。Git 已单独初始化。用户于 2026-12-03 授权建立项目根的 `runtime/`、加入 Git 忽略、安装项目依赖并开始 M0。已安装的 MSVC、SDK 和 WebView2 作为 Windows 系统前置复用。

## 主要任务和交付物

| 开发任务 | 模块与真实交付/检查 |
| --- | --- |
| 核对工具链，建立最小工程和依赖锁定 | Windows 能启动 Tauri，Rust/前端编译通过；记录依赖版本、锁文件、真实构建/检查命令及环境。 |
| 接通首个项目窗口与类型化 IPC | WS/GIT：能打开最小普通目录与真实仓库，服务能返回仓库识别；核对窗口、项目及权限边界。 |
| 集成已确认前端、编辑器和本地命令工具 | Naive UI、CodeMirror 6、Git、ripgrep 骨架；演示真实最小读/编辑、IPC 和真实 Git 状态，不靠静态数据。 |
| 验证 Git 和编码基础 | GIT/ENC/FS：真实机器输出、中文路径、UTF-8 和 GBK 样本往返。 |
| 建立主题变量和适配边界 | THEME：ThemeManager/Design Tokens 初稿，业务界面不硬编码，全功能主题留后续。 |
| 建立 Windows 验证和基准入口 | 可再生隔离 Git 仓库/字节样本、最小自动化，空应用 release 基线及完整进程树记录含 WebView2；不记作最终指标达成。 |
| 完善工程文档与依赖决定 | README 链接原基线，记录真实启动/构建/测试、依赖和接口 ADR、报告与未实现项，交付可启动程序、源码与锁文件。 |

## 通过条件与验收追踪

[设计 §9 M0](../../../docs/design/CODE_WORKSPACE_DESIGN.md#m0工程基础与技术集成可行性)无独立验收编号。必须在目标 Windows 上真正运行，Rust/前端编译及最小集成通过，有可复测资源基线，正式选型未变化。基础证据关联 WS-01、GIT-01/02、ENC-01～03、THEME-01/05 及 PERF-01～04 的相关场景作为后续入口，不等于通过完整 ID。记录到实际阶段报告，遵循[设计 §12.3](../../../docs/design/CODE_WORKSPACE_DESIGN.md#123-每阶段交付报告模板)。

[当前进度](progress.md) · [索引](../index.md) · [模块索引](../../../CONTEXT.md#模块索引) · [原验收 ID](../M6/context.md#验收编号索引) · [技术与架构](../../../docs/design/CODE_WORKSPACE_DESIGN.md#3-确定的技术选型) · [性能口径](../../memory.md#d-07-资源策略和正式性能目标)。工具链精确版本、schema 和构建入口待真实集成；不是换栈理由。
