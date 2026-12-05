# Git 专项交互重构进度

- G0 已通过。Git 2.49.0.windows.1、Windows release、同一工作树与相同引用输入对照得到 5 条提交，页面顺序与完整 OID 一致。三父合并真实占用三条轨道。指定路径缩小提交可见范围。
- G1 从现有有界日志、虚拟列表、Canvas 和布局恢复入口接续。详见 [验收报告](../../../docs/acceptance/GIT_UX.md)。
- G1 Windows release、全仓库图、分支浏览与日期/作者/路径/消息组合查询通过。实现入口为 [历史](../../../src/GitHistory.vue)与 [Git 查询](../../../src-tauri/src/history.rs)。G2 接续。
