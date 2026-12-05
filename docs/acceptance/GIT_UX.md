# BambooLeaf Git 专项交互重构验收

范围见 [G0～G5 和 GUX-01～GUX-16](../design/BAMBOOLEAF_GIT_UX_REDESIGN.md#11-分阶段实施)。

## G0 · 基线

- 2026-12-05，Windows release、Git 2.49.0.windows.1。运行 `runtime/node-v22.23.2-win-x64/node.exe scripts/test-git-ux-desktop.mjs g0`，在系统临时目录创建一个工作树、bare remote 和第二个 clone。
- CLI 核对真实 worktree root、HEAD、5 个提交、3 个本地分支、3 个远程跟踪分支、远程 HEAD 与带注释的标签。页面 5 个 OID 顺序与相同范围的 `git log --topo-order` 一致，三父合并占用三条通道。基线的全仓库图没有复现错误单轨。原图的实际仓库及过滤条件未提供，不能确认其具体成因。路径过滤 `src/editor.txt` 在同一工作树只返回 3 个提交。该路径过滤及子目录隐式范围需要在界面标明边界。
- [工作台](../../src/App.vue)默认左栏延伸到历史底部。[历史](../../src/GitHistory.vue)引用树是平铺分组，稀疏图重算只看显式过滤。[本地历史服务](../../src-tauri/src/history.rs)默认读取本地分支、远程跟踪分支、标签及 HEAD，工作区子目录还会限定路径。[变更](../../src/GitPanel.vue)将 Index 与工作区并列暴露。[高级操作](../../src/GitAdvanced.vue)与顶栏菜单复用同一个通用窗口。
- 原始截图和 CLI 记录在本地 `runtime/artifacts/git-ux/g0/`。包括历史布局、筛选、分支菜单及远程窗口。

## G1 · 历史与筛选

- Windows release 构建与 `scripts/test-git-ux-desktop.mjs g1` 通过。CLI 与页面的全仓库提交集合及顺序一致，三父拓扑和单分支筛选都通过。作者、起始日、结束日、路径和提交说明联合查询命中相同的 Git OID。清除恢复 5 条，筛选另一分支后实际分支仍为 main。
- 新布局在工具轨右侧横跨整个主区，保留已打开文件。720×680 WebView 提供历史分栏切换，无全局横向滚动。提交文件与元数据可独立滚动并调整分割位置。
- 截图和证据位于 `runtime/artifacts/git-ux/g1/`。G5 补深分页、重命名以及布局恢复回归。

## G2 · 提交工作流

- Windows release 与 `scripts/test-git-ux-desktop.mjs g2` 通过。在真实仓库中勾选后 Index 仍为空；双击打开基于实际版本的差异。确认框提示未保存文件使用磁盘版本；确认期间外部修改同一文件后，写入被拒，HEAD 与 Index 保持原值。
- 重新确认后只提交所选文件，未选新增文件保持未跟踪，未保存编辑器内容仍可见。已有未选暂存或同文件混合暂存时，普通模式交由专业模式处理。专业模式按复核的 Index 提交，磁盘上的其余内容与未选新增文件保留。
- 普通模式通过临时 Index 生成候选树，在实际 Index 锁内重新生成及校验后提交。配置了可能改变候选内容的提交钩子的仓库通过专业模式继续使用现有 Git 钩子。截图位于 `runtime/artifacts/git-ux/g2/`。

## G3 · 分支与同步

- Windows release 与 `scripts/test-git-ux-desktop.mjs g3` 通过。分支选择器搜索真实分支并实际切换；新建的无关联分支先建立与 origin/main 的跟踪关系，Git CLI 读回关联成功。
- Push 更新 bare remote；第二个 clone 推入新的版本后，Fetch 只更新跟踪引用，Pull 确认后才移动本地 HEAD。创建分叉后，本地 HEAD 与服务器分支在拒绝拉取、拒绝推送后均保持原值。待推送历史只返回本地独有的真实提交。
- 单独的 Git 菜单、同步菜单与分支选择器截图，及 CLI ref 证据位于 `runtime/artifacts/git-ux/g3/`。

## G4 · 远程仓库配置

- Windows release 与 `scripts/test-git-ux-desktop.mjs g4` 通过。专用窗口只有本地配置，真实添加、编辑地址、重命名及删除后均用 Git CLI 核对。移除 origin 前确认框列出关联的本地分支，删除后 bare remote 上的所有 refs 和 OID 与操作前一致；同步会显示无远程状态。
- 多地址及独立推送地址为只读，取消操作后逐项配置与操作前一致。界面隐藏了隔离样本中的 URL 凭据。分支删除和带租约强推由具体目标分支进入，拉取策略位于拉取窗口。
- 远程配置、多地址及同步入口截图位于 `runtime/artifacts/git-ux/g4/`。
