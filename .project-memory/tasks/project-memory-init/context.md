# 项目记忆初始化 · 任务上下文

## 场景与目标

用户已完成 Code Workspace 的产品与工程规划，希望新 Codex 会话在不知道此前对话时，仍能从可持续的项目记忆理解为何做、做哪些、边界何在、做到哪和下一步如何验收。授权只包括初始化项目记忆、任务/索引和必要协作规范；软件正式开发仍需用户另行下令。

## 已确认取舍与依据

- 用户在 2026-12-03「初始化 Code Workspace 项目记忆」任务确认：使用当前已安装的 Project Agent（project-memory-setup），保留原设计、忠实提炼、不能另起记忆系统，技术栈和验收阈值不重新决定。设计、计划、实现、实测和用户验收必须分别标记。
- V1.0 [设计正文](../../../docs/design/CODE_WORKSPACE_DESIGN.md)是首要基线；[§3 技术选型](../../../docs/design/CODE_WORKSPACE_DESIGN.md#3-确定的技术选型)、[§9 开发阶段](../../../docs/design/CODE_WORKSPACE_DESIGN.md#9-分阶段任务与阶段交付标准)、[§10 验收 ID](../../../docs/design/CODE_WORKSPACE_DESIGN.md#102-最终验收矩阵)和[§13 最终目的](../../../docs/design/CODE_WORKSPACE_DESIGN.md#13-最终目的)为长期记录来源。
- 采用 v3.5 原生 Markdown 生命周期：根目录协作规范、上下文、教训；.project-memory 下跨任务决定和任务索引；可续接任务各有 context/progress。记录随实际认知及证据就地更新，不安装旧版脚本或建立第二套系统。
- 用户在同轮追加「初始化git仓库」；只初始化根目录本地 Git，不代为暂存、提交或配置远程。不扩大为 M0 工程初始化。

## 依据与入口

[仓库上下文](../../../CONTEXT.md) · [项目规范](../../../AGENTS.md) · [跨任务决定](../../memory.md) · [任务索引](../index.md) · [实际进度](progress.md)。依赖锁定、真实源码入口、Windows 测试及性能需要 M0 和后续阶段证据，本轮不能确认。
