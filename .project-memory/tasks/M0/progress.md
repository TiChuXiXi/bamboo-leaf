# M0 · 工程基础与技术集成 · 进度

## 当前状态

2026-12-03 已完成 M0。用户授权建立被 Git 忽略的项目 `runtime/`、安装本地依赖并开始 M0。本次生成 Windows release 和 NSIS 安装包，仓库尚无提交。[阶段交付报告](../../../docs/acceptance/M0.md)

## 实施与验证

- `runtime/` 内的 Node.js、pnpm、Rust、ripgrep、MinGit 与依赖缓存可用。已验证 Git 忽略、冻结安装和正常构建命令。已安装的 MSVC、Windows SDK 和 WebView2 作为系统前置复用。
- Windows 桌面验证通过原生目录选择、中文 GBK 文件读取、真实 Git 状态、两窗隔离和同根复用。Rust 5 项与 Vitest 3 项均通过。
- 空工作台 release 5 次启动中位数 1.73 秒、最慢 1.91 秒，稳定私有工作集 116.2 MiB，61.83 秒空闲平均占全机 CPU 0.065%。关闭后观察到的进程全部退出。当前测试在 HDD 上完成。
- 后续按 [M1 上下文](../M1/context.md)完善文件树、持久化编辑、搜索、文件监听和基础工作台体验。当前编辑是临时缓冲。NSIS 的安装、升级、卸载验证按产品化计划推进。

[阶段上下文与通过条件](context.md) · [任务索引](../index.md)
