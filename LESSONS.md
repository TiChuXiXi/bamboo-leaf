# BambooLeaf 已验证教训

## NSIS hook 的语言标识和源码编码需要在实际打包顺序中验证

Tauri 的 installer hook 在语言宏定义之前引入；直接使用尚未定义的语言常量会让中文 LangString 编译到错误的语言，生成空白页面。使用明确的 NSIS 语言 ID，并为中文 hook 保存 UTF-8 BOM；检查编译警告并核对实际安装窗口的控件文本。[安装 hook](src-tauri/installer-hooks.nsh)

## 普通目录样本须放在源码 Git 工作树之外

M0 首次桌面测试把普通目录样本放在被 Git 忽略的 `runtime/fixtures/`，原生窗口成功打开目录，Git 仍找到了祖先仓库。改用 Windows 临时目录后，`git rev-parse --is-inside-work-tree` 对普通样本以 128 退出，独立 Git 样本仍输出真实暂存和未跟踪状态。以后同时验证两类目录时，先用 CLI 核对样本是否属于任何工作树。[M0 样本生成脚本](scripts/new-m0-fixtures.ps1)

## 第二个 clone 的字节断言需要固定换行配置

M2 的 Git 远程验证首次在 Windows 上比较 clone 工作树字节时遇到 LF 转为 CRLF。clone 在检出时继承宿主 Git 的 `core.autocrlf`。加入 `git -c core.autocrlf=false clone` 后，通过相同文件字节断言。需要验证精确内容的隔离样本应在首次检出时固定换行配置。[M2 Git 测试](src-tauri/src/git.rs) · [桌面用例](scripts/test-m2-desktop.mjs)

## 归因跳转需要使用该次提交中的文件路径

M3 首次桌面验证能定位重命名前的归因提交，但差异列表拿当前文件名筛选，漏掉了旧路径。传递 Git Blame 每条记录的 `filename` 后，按真实旧路径查到差异。回归用例先从现有文件点进旧提交，再核对其差异和根版本快照。[实现决定](docs/adr/0004-m3-history.md) · [Windows 用例](scripts/test-m3-desktop.mjs)

## 行尾装饰需要匹配当前标签的编辑器状态

M3 桌面验证中，外部修改和暂存触发标签读取新磁盘版本。旧 CodeMirror 视图在重新挂载前收到归因更新，把旧文档当成新编辑提交给标签，导致出现未保存标记并保留了旧正文。派发装饰前校验视图状态与标签状态一致后，原失败步骤通过。新增字符串显示为未提交，下一行仍正确归因，显示归因时保存也保留实际文件字节。[编辑器入口](src/EditorPane.vue) · [Windows 用例](scripts/test-m3-desktop.mjs)

## 写入触发的 Git 刷新应保留最后可用状态

M4 合并已经在索引中产生三个真实阶段时，界面因写入后的多个 Git 读取同时竞争执行名额而丢掉状态，冲突入口暂时消失。将尺寸受控的读取放入异步队列并合并刷新后，Windows 用例可以从合并提示打开正确的三方、暂存合并结果并继续。以后验证写操作时同步检查其引发的刷新是否覆盖即时状态。[窗口 Git 任务](src-tauri/src/workspace.rs) · [Windows M4 用例](scripts/test-m4-desktop.mjs)

## 选用一侧后要验证 Git 中止操作还能恢复工作树

M4 的二进制冲突用例最初通过 `update-index --cacheinfo` 写入精确对象。对象和磁盘字节均正确，随后的 `merge --abort` 仍失败。改由 Git 正常暂存工作区并检查索引对象和模式后，原用例可以中止并恢复原提交。核对冲突解决时同时验证后续中止，避免只观察对象 ID。[冲突解决实现](src-tauri/src/git_resolution.rs) · [Windows M4 用例](scripts/test-m4-desktop.mjs)

## 在渲染器重新挂载期间保留比较标签配置

UI 重构回归在切到统一 Diff 后立即切走标签，回到原标签时意外恢复为双栏。切换模式会先释放旧 CodeMirror 视图，再异步挂载新视图。把布局模式和编码等偏好保存到标签，仅在视图存在时读取滚动位置。用快速切换用例覆盖释放与重建之间的时序。 [Diff 实现](src/GitDiff.vue) · [桌面专项](scripts/test-ui-redesign.mjs)

## 提交确认要重验实际 Git 树

同一文件在确认期间可以被外部程序再次修改，同时保持同一条 porcelain 状态。普通模式预先生成候选树，并在真实 Index 锁内用所选路径重新生成和比对。桌面测试用真实文件修改证明拒绝过期候选且保留 Index。[GUX-06、07](docs/acceptance/GIT_UX.md)

## 推送拒绝状态读取机器输出

Git 2.49 的 `push --porcelain` 在 stdout 的 ref 状态行报告 non-fast-forward，stderr 可能只有人类提示。按实际状态行区分拒绝、租约变化及一般远程失败，就能显示真实结果而不记入远程地址。[G3 验证](docs/acceptance/GIT_UX.md#g3--分支与同步)

## 列表滚轮要核对组件自己的事件处理和逐帧位移

Naive UI 虚拟列表先收到冒泡事件时会立即写入滚轮位移，窗口末端监听错过了这一段。快速输入时重复调用浏览器平滑滚动也可能丢掉尚未完成的位移。用真实 WebView2 滚轮采集首帧、中间位置和最终位移，并让 Canvas 与行共享滚动层。[滚轮复验](docs/acceptance/GIT_UX.md#2026-12-05-滚轮与历史图复验)

## 恢复尚未解决的草稿时保留原编辑基线

当草稿与磁盘发生冲突，恢复后的编辑器已经读到外部版本。如果下一次草稿写入时改用该版本作基线，下一次重开会误把外部内容当成可安全覆盖的基线。恢复期间保留原始版本标识，直到明确解决或写入成功。用强制退出、确认关闭和再次重开验证外部字节及草稿同时保留。[自动保存复验](docs/acceptance/GIT_UX.md#2026-12-05-工作台交互与自动保存复验)

## 悬浮回归要检查组件实际生成的弹层

历史提交行的提示移除后，引用树仍通过自己的 Naive UI Tooltip 在悬浮约 600 ms 后弹出 HEAD。Tooltip 实际生成的节点包含 `.n-tooltip`，原测试使用的类名会漏掉它。用可信鼠标输入停留超过组件延迟，并分别覆盖引用树、筛选、分支选择器和远程表。[桌面用例](scripts/test-git-ux-desktop.mjs)

## 顶栏兼容性要检查 HWND 样式与按钮命中

Tao 的无装饰选项会隐藏标准绘制区域，其顶层 HWND 样式仍可包含 `WS_CAPTION`。在 Windows 10 顶栏分支移除该标记后，验证初始和还原后的 HWND 样式，检查三个应用按钮中心的 Win32 命中结果。 [顶栏复验](docs/acceptance/UI_REDESIGN.md#2026-12-08-windows-10-单层顶栏)

以后按读者会搜索的模块、场景或故障现象记录：触发条件 → 实际后果 → 已核实原因 → 下次应做的检查 → 任务/测试证据链接。同一原因追加到原记录；需求变化归入[跨任务决定](.project-memory/memory.md)及对应任务。
