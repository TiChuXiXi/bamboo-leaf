# Code Workspace 已验证教训

## 普通目录样本须放在源码 Git 工作树之外

M0 首次桌面测试把普通目录样本放在被 Git 忽略的 `runtime/fixtures/`，原生窗口成功打开目录，Git 仍找到了祖先仓库。改用 Windows 临时目录后，`git rev-parse --is-inside-work-tree` 对普通样本以 128 退出，独立 Git 样本仍输出真实暂存和未跟踪状态。以后同时验证两类目录时，先用 CLI 核对样本是否属于任何工作树。[M0 样本生成脚本](scripts/new-m0-fixtures.ps1)

## 第二个 clone 的字节断言需要固定换行配置

M2 的 Git 远程验证首次在 Windows 上比较 clone 工作树字节时遇到 LF 转为 CRLF。clone 在检出时继承宿主 Git 的 `core.autocrlf`。加入 `git -c core.autocrlf=false clone` 后，通过相同文件字节断言。需要验证精确内容的隔离样本应在首次检出时固定换行配置。[M2 Git 测试](src-tauri/src/git.rs) · [桌面用例](scripts/test-m2-desktop.mjs)

## 归因跳转需要使用该次提交中的文件路径

M3 首次桌面验证能定位重命名前的归因提交，但差异列表拿当前文件名筛选，漏掉了旧路径。传递 Git Blame 每条记录的 `filename` 后，按真实旧路径查到差异。回归用例先从现有文件点进旧提交，再核对其差异和根版本快照。[实现决定](docs/adr/0004-m3-history.md) · [Windows 用例](scripts/test-m3-desktop.mjs)

## 行尾装饰需要匹配当前标签的编辑器状态

M3 桌面验证中，外部修改和暂存触发标签读取新磁盘版本。旧 CodeMirror 视图在重新挂载前收到归因更新，把旧文档当成新编辑提交给标签，导致出现未保存标记并保留了旧正文。派发装饰前校验视图状态与标签状态一致后，原失败步骤通过。新增字符串显示为未提交，下一行仍正确归因，显示归因时保存也保留实际文件字节。[编辑器入口](src/EditorPane.vue) · [Windows 用例](scripts/test-m3-desktop.mjs)

以后按读者会搜索的模块、场景或故障现象记录：触发条件 → 实际后果 → 已核实原因 → 下次应做的检查 → 任务/测试证据链接。同一原因追加到原记录；需求变化归入[跨任务决定](.project-memory/memory.md)及对应任务。
