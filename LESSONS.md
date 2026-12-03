# Code Workspace 已验证教训

## 普通目录样本须放在源码 Git 工作树之外

M0 首次桌面测试把普通目录样本放在被 Git 忽略的 `runtime/fixtures/`，原生窗口成功打开目录，Git 仍找到了祖先仓库。改用 Windows 临时目录后，`git rev-parse --is-inside-work-tree` 对普通样本以 128 退出，独立 Git 样本仍输出真实暂存和未跟踪状态。以后同时验证两类目录时，先用 CLI 核对样本是否属于任何工作树。[M0 样本生成脚本](scripts/new-m0-fixtures.ps1)

## 第二个 clone 的字节断言需要固定换行配置

M2 的 Git 远程验证首次在 Windows 上比较 clone 工作树字节时遇到 LF 转为 CRLF。clone 在检出时继承宿主 Git 的 `core.autocrlf`。加入 `git -c core.autocrlf=false clone` 后，通过相同文件字节断言。需要验证精确内容的隔离样本应在首次检出时固定换行配置。[M2 Git 测试](src-tauri/src/git.rs) · [桌面用例](scripts/test-m2-desktop.mjs)

以后按读者会搜索的模块、场景或故障现象记录：触发条件 → 实际后果 → 已核实原因 → 下次应做的检查 → 任务/测试证据链接。同一原因追加到原记录；需求变化归入[跨任务决定](.project-memory/memory.md)及对应任务。
