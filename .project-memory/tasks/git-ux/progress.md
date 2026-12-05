# Git 专项交互重构进度

- G0 已通过。Git 2.49.0.windows.1、Windows release、同一工作树与相同引用输入对照得到 5 条提交，页面顺序与完整 OID 一致。三父合并真实占用三条轨道。指定路径缩小提交可见范围。
- G1 从现有有界日志、虚拟列表、Canvas 和布局恢复入口接续。详见 [验收报告](../../../docs/acceptance/GIT_UX.md)。
- G1 Windows release、全仓库图、分支浏览与日期/作者/路径/消息组合查询通过。实现入口为 [历史](../../../src/GitHistory.vue)与 [Git 查询](../../../src-tauri/src/history.rs)。G2 接续。
- G2 真实桌面已复测普通勾选、磁盘版本过期、未保存提示、未选新增、混合暂存和专业 Index 提交。候选树预览沿窗口级 Tauri ACL 接入。G3 接续。
- G3 分支选择器与同步专用窗口通过 Windows 实测。确认 `push --porcelain` 的拒绝原因来自 stdout，分类后可明确提示分叉。G4 接续。
- G4 配置窗口增删改、重命名、多地址和凭据遮盖完成桌面实测，删除配置未修改 bare remote 的引用。G5 接续。
- G5 已通过 GUX-01～GUX-16，Windows release 通过 6 项前端、11 项 Rust 及 M2～M5 桌面回归。20,050 条历史压力样本首屏 576.0 ms、深页 493.4 ms、10 条 DOM 行，私有工作集 238.5/701.2 MiB。详见 [报告与截图](../../../docs/acceptance/GIT_UX.md#g5--回归与逐项验收)。
- 2026-12-05 复修滚轮。项目文件树、分支选择器、Git 变更文件、历史分支树、提交列表及详情文件六处通过 Windows release 帧采样。提交图同层滚动，M3 压力回归通过。[复验报告](../../../docs/acceptance/GIT_UX.md#2026-12-05-滚轮与历史图复验)
