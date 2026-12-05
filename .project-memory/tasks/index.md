# BambooLeaf 任务索引

**M5 已通过。** [M5 阶段交付报告](../../docs/acceptance/M5.md)记录 Windows release、变更审阅、主题恢复、文件预览、回归和资源采样。每阶段验收后独立提交。下一阶段为 M6。

**Git 专项重构已通过 GUX-01～GUX-16。** 从 [G0～G5 任务](git-ux/context.md)和 [GUX 验收](../../docs/acceptance/GIT_UX.md)接续。

## 接续路径

1. [项目上下文](../../CONTEXT.md)找业务术语、[模块索引](../../CONTEXT.md#模块索引)和设计章入口；[协作规范](../../AGENTS.md)给本项目编码及证据要求。
2. 按下表点进阶段的 context 和 progress，核实本轮范围、前置依赖、真实代码/Git 状态、已有证据和下一条工作；按需查[跨任务决定](../memory.md)、[教训](../../LESSONS.md)和[设计基线](../../docs/design/CODE_WORKSPACE_DESIGN.md)，不逐次阅读全量历史。
3. 由模块缩写或原始 ID 到[原编号验收索引](M6/context.md#验收编号索引)和基线，回到相关阶段；进度状态只随真实实施、验证或用户确认更新。实际报告与源码入口在存在后回填，不创建示例索引冒充事实。

## 阶段任务

| 任务与上下文 | 进度 | 模块、业务别名与依赖 | 当前状态 |
| --- | --- | --- | --- |
| [Git 专项交互重构](git-ux/context.md) | [G0～G5 进度](git-ux/progress.md) | LOG、CHG、REF、ADV、UI；GUX-01～GUX-16 | G0～G5 已完成（2026-12-05） |
| [项目记忆初始化](project-memory-init/context.md) | [实际进度与检查](project-memory-init/progress.md) | Project Agent v3.5、设计索引、项目规范、Git 初始化；不是软件阶段 | 已完成（2026-12-03） |
| [M0 工程基础与技术集成](M0/context.md) | [M0 进度](M0/progress.md) | Windows 运行链、IPC、WS/GIT/ENC/THEME 骨架、性能采集；无前序软件阶段 | 已完成（2026-12-03） |
| [M1 基础工作台与轻量编辑器](M1/context.md) | [M1 进度](M1/progress.md) | WS、FS、ED、ENC、SRCH、WATCH、THEME；依赖 M0 | 已完成（2026-12-03） |
| [M2 Git 工作区、Diff 与基本远程](M2/context.md) | [M2 进度](M2/progress.md) | GIT、CHG、DIFF、REF、WATCH、FS、ENC；依赖 M1 | 已完成（2026-12-03） |
| [M3 Git 历史图、文件历史与行级 Blame](M3/context.md) | [M3 进度](M3/progress.md) | LOG、HIST、BLAME、DIFF、REF、WATCH；依赖 M2；**P0 首个 IDEA 核心替代试用版本** | 已完成（2026-12-03） |
| [M4 完整 Git 日常管理与冲突处理](M4/context.md) | [M4 进度](M4/progress.md) | ADV、REF、CHG、DIFF、Stash、Tag、三方冲突；依赖 M3 | 已完成（2026-12-03） |
| [M5 Codex 变更审阅与个性化](M5/context.md) | [M5 进度](M5/progress.md) | REV、THEME、ED 预览、APP 设置；依赖 M4 与此前 Git、WATCH、主题骨架 | 已完成（2026-12-03） |
| [M6 Windows 产品化、性能优化及最终验收](M6/context.md) | [M6 进度](M6/progress.md) | APP、全部 P0/P1、PERF、SAFE、Windows E2E、UAT；依赖 M5；**V1.0 最终验收** | 0.2.0 候选版实施与验收中 |

所有软件阶段统一交付可启动程序或适用的实际构建、真实功能、源码/锁文件、验证与报告、缺陷及下阶段影响。按[设计 §9](../../docs/design/CODE_WORKSPACE_DESIGN.md#9-分阶段任务与阶段交付标准)和[§12.3](../../docs/design/CODE_WORKSPACE_DESIGN.md#123-每阶段交付报告模板)保存阶段证据；实际报告存于 `docs/acceptance/`。
