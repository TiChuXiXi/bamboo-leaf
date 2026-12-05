# Git 专项交互重构

2026-12-05 用户确认重构真实 Git 工作流并授权 G0～G5 实施。完整范围与验收条件见 [专项规范](../../../docs/design/BAMBOOLEAF_GIT_UX_REDESIGN.md)。

常用路径为文件勾选提交、分支选择、同步与远程配置。保留专业暂存、过滤搜索、差异、行归因、冲突、审阅及既有主题。Git 状态与结果由 Rust 和真实 Git 提供。高级操作进入分支、提交或独立任务窗口。

测试只操作独立工作树、本地 bare remote 和第二个 clone。逐项证据见 [验收报告](../../../docs/acceptance/GIT_UX.md)。
