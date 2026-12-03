# Code Workspace 已验证教训

## 普通目录样本须放在源码 Git 工作树之外

M0 首次桌面测试把普通目录样本放在被 Git 忽略的 `runtime/fixtures/`，原生窗口成功打开目录，Git 仍找到了祖先仓库。改用 Windows 临时目录后，`git rev-parse --is-inside-work-tree` 对普通样本以 128 退出，独立 Git 样本仍输出真实暂存和未跟踪状态。以后同时验证两类目录时，先用 CLI 核对样本是否属于任何工作树。[M0 样本生成脚本](scripts/new-m0-fixtures.ps1)

以后按读者会搜索的模块、场景或故障现象记录：触发条件 → 实际后果 → 已核实原因 → 下次应做的检查 → 任务/测试证据链接。同一原因追加到原记录；需求变化归入[跨任务决定](.project-memory/memory.md)及对应任务。
