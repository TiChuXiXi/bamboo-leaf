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

## G5 · 回归与逐项验收

环境为 Windows 11 x64 build 26300、Intel Core i9-12900、31.7 GiB RAM、系统 WebView2、Git for Windows 2.49.0.windows.1。使用 Windows release、系统临时工作树、bare remote、第二个 clone 及 M3 压力仓库。桌面回归的应用设置与 WebView2 配置均隔离。

| 编号 | 结果 | 实测证据 |
| --- | --- | --- |
| GUX-01 | 通过 | G1/G5 验证新版横跨布局、调高及最大化/恢复，720×680 下无全局横向滚动，打开历史不改变活动文件。 |
| GUX-02 | 通过 | G1/G3 核对本地分支、按远程和斜杠层级组织的分支、标签与远程 HEAD 别名。筛选 feature/editor 时 CLI 仍显示实际分支 main。 |
| GUX-03 | 通过 | G0/G1 在同仓库及同范围对照完整 OID 顺序与真实父节点。分支筛选呈线性，三父合并图显示多条轨道。M3 检查真实连续分页和深页定位，图模型测试检查页边界及被筛掉的父节点。 |
| GUX-04 | 通过 | G1/M3 核对日期时间、作者、引用、短编号与详情完整编号。文件列表和提交元数据可独立调节。合并可切父版本，双击实际变更打开对应 Diff。复制入口使用完整 OID。 |
| GUX-05 | 通过 | G1 联合使用作者、起止日期、路径、说明并与同条件 CLI 比对。清除后恢复结果。M3 验证跟随重命名、哈希定位和空结果，G5 复开项目验证筛选展开状态。 |
| GUX-06 | 通过 | G2 勾选后 Index 未写入。确认期间同文件发生外部修改时拒绝旧候选，HEAD 与 Index 前后核对一致。重新确认只提交本次所选路径。 |
| GUX-07 | 通过 | G2 对照已有未选暂存、同文件混合暂存、未选新文件和未保存缓冲。M2/M4 检查两类 Diff、整文件暂存及按块暂存、取消暂存。 |
| GUX-08 | 通过 | G3 搜索并真实切换 feature/editor、回到 main，再为无关联的新分支设置跟踪关系。G5 通过分支菜单浏览历史，CLI 仍显示 main。 |
| GUX-09 | 通过 | G3/G5 在 bare remote 与两个工作树验证明确目标的获取、拉取和推送，另测无远程、未关联、分叉和未提交文件。M4 验证真实冲突、回环 HTTP 认证失败及取消。 |
| GUX-10 | 通过 | G2 校验提交成功且推送失败后本地提交仍在。G3 在拒绝非快进拉取和推送后核对本地与服务器 OID。M4 验证过期租约被拒及冲突继续/中止。 |
| GUX-11 | 通过 | G4/G5 核对远程真实增、改、重命名与删。复杂地址配置逐项保留，凭据不显示。删除本地配置后重新核对 bare remote 的所有 refs 和 OID。 |
| GUX-12 | 通过 | 分支、提交、临时保存、版本标签和冲突均有各自入口。G3 核对独立同步与 Git 菜单，M4 验证原生高级操作。 |
| GUX-13 | 通过 | Windows 截图核对「获取远程信息」「拉取更新」「推送提交」等文案。Rebase 和带租约操作保留在明确的专业上下文。 |
| GUX-14 | 通过 | G5 通过 Ctrl+K、停靠和筛选恢复。M2～M5 通过 Diff、Blame、审阅、三方冲突、主题、普通目录及 release 退出回归。加载沿用现有主题与局部 Loading。 |
| GUX-15 | 通过 | M3 压力样本包含 20,050 条真实提交和 5,000 个受跟踪文件。首屏、续页、深页和实际 WebView2 进程数据见下表。 |
| GUX-16 | 通过 | G5 同一隔离样本中完成选择跟踪文件和明确选中的新增文件 → Diff → 本地提交 → 推送 → 第二个 clone 提交 → 获取 → 拉取 → 分支浏览 → 远程配置。 |

### 运行结果

- [原始日志](../../runtime/artifacts/git-ux/g5/test-results.txt) · [压力样本 JSON](../../runtime/artifacts/git-ux/g5/performance.json)。`project.ps1 check` 通过，`project.ps1 test` 通过 6 项前端与 11 项 Rust 测试，`project.ps1 build` 成功生成 [Windows release](../../runtime/cargo-target/release/BambooLeaf.exe)。
- Windows 桌面回归运行 `test-git-ux-desktop.mjs g2/g3/g5` 与原 M2～M5 脚本。G4 配置增删改也在 G5 闭环复验。测试脚本各自使用隔离的应用设置目录，避免并行写入同一份最近项目索引。
- [G5 日常闭环 CLI](../../runtime/artifacts/git-ux/g5/daily-cli.txt) · [真实提交顺序及父节点](../../runtime/artifacts/git-ux/g5/git-cli.txt) · [同步与分叉 CLI](../../runtime/artifacts/git-ux/g3/sync-cli.txt)

### 轻量性能采样

| 20,050 条真实提交压力工作区 | 实测 |
| --- | --- |
| 首批历史渲染 | 576.0 ms |
| 跳转到第 20,000 条 | 493.4 ms |
| 深页时列表内实际 DOM 行 | 10 |
| 单压力工作区含 WebView2 私有工作集 | 238.5 MiB |
| 三项目进程树去重后的私有工作集 | 701.2 MiB |

采样覆盖真实 Windows 交互与应用进程树。与 [M3 记录](M3.md)的宿主及 WebView2 条件有差异，首屏和深页响应低于原记录，私有工作集高于原记录的 185.6/511.5 MiB，两项均在本轮适用的 500 MB/1 GB 预算内。完整的安装、长时和实机验收延续 [M6](M6.md) 的口径。

### 截图

- [改造前工作台](../../runtime/artifacts/git-ux/g0/history.png) · [改造后工作台 1920×1032](../../runtime/artifacts/git-ux/g5/workbench-1920.png) · [窄窗口](../../runtime/artifacts/git-ux/g5/history-narrow.png)
- [真实拓扑与详情](../../runtime/artifacts/git-ux/g5/history.png) · [组合筛选](../../runtime/artifacts/git-ux/g5/history-filters.png)
- [按文件提交](../../runtime/artifacts/git-ux/g2/ordinary-commit.png) · [专业暂存](../../runtime/artifacts/git-ux/g2/professional-index.png)
- [分支选择器](../../runtime/artifacts/git-ux/g3/branch-selector.png) · [同步菜单](../../runtime/artifacts/git-ux/g3/sync-menu.png) · [Git 菜单](../../runtime/artifacts/git-ux/g3/git-menu.png)
- [远程仓库设置](../../runtime/artifacts/git-ux/g5/remote-settings.png) · [多地址与凭据遮盖](../../runtime/artifacts/git-ux/g5/remote-multiple-urls.png)

复杂暂存及可能修改候选树的提交钩子通过专业暂存模式继续处理。多地址和独立推送地址可在远程配置中查看，编辑时保留原配置。命令语义依据 [Git log](https://git-scm.com/docs/git-log)、[Git commit](https://git-scm.com/docs/git-commit)、[Git pull](https://git-scm.com/docs/git-pull)和 [Git remote](https://git-scm.com/docs/git-remote)。

## 2026-12-05 滚轮与历史图复验

项目文件树和顶栏分支列表由虚拟列表组件直接写入整段滚轮位移。历史列表的旧处理每次输入都重启浏览器平滑滚动，快速输入可能只保留已走过的距离。现在列表在捕获阶段接管纵向滚轮，下一动画帧出发，连续输入累加目标，反向输入以当时可见位置为基准。提交图与列表共用滚动层，移过整行时按需重绘。

Windows release、1500×900 WebView2、460 个跟踪文件、100 个变更、192 条提交及 101 个本地分支。测试通过 WebView2 输入协议发送可信滚轮事件。单次输入 120 CSS px，快速输入四次合计 300 CSS px。

| 滚动区域 | 首次移动，旧 → 新（ms） | 单次可见位置数，旧 → 新 | 连续滚轮最终位移，旧 → 新（px） |
| --- | --- | --- | --- |
| 项目文件树 | 6 → 18 | 1 → 8 | 300 → 300 |
| 顶栏分支列表 | 5 → 19 | 1 → 8 | 300 → 300 |
| Git 变更文件 | 32 → 15 | 12 → 8 | 110 → 300 |
| 历史分支树 | 34 → 17 | 12 → 8 | 108 → 300 |
| 历史提交列表 | 47 → 24 | 12 → 8 | 87 → 300 |
| 提交详情文件 | 33 → 16 | 12 → 8 | 138 → 300 |

六处列表都完整走完了连续滚轮输入。项目文件树、顶栏分支列表、变更列表、历史分支树和提交列表也验证了滑动途中反向。提交图与行的位置对齐，系统启用减少动态效果时直接滚动。M3 的 20,050 条提交回归通过，深页保持 10 个提交行 DOM，重命名历史、归因、真实三父提交和分页继续通过。类型与格式检查、6 项前端和 11 项 Rust 测试通过。

[前后采样](../../runtime/artifacts/wheel-scroll/measurements.json) · [桌面回归日志](../../runtime/artifacts/wheel-scroll/desktop.txt) · [滚轮测试](../../scripts/test-wheel-desktop.mjs)

## 2026-12-05 历史排序与悬浮复验

提交时间按秒级 Git 提交者时间从新到旧排序，排序在过滤完成后、分页前执行。相同秒级时间保留 Git 拓扑顺序。提交图读取真实完整父对象 ID，在时钟偏差使父提交排在子提交上方时依旧连接对应行。提交标题、引用和哈希上取消悬浮提示，完整提交信息仍可通过选中行查看。此前的拓扑优先顺序会成组输出不同分支上的提交。[Git 提交排序规则](https://git-scm.com/docs/git-log#_commit_ordering)

Windows release 用分支时间交错且含三父合并的真实仓库校验顺序、行悬浮和父子连接，并逐条对照 Git CLI。20,050 条真实提交校验跨页排序和深页加载。首屏 754.0 ms，深页 678.2 ms，最高 10 个可见提交行 DOM。G5、原六处滚轮以及 7 项前端、11 项 Rust 测试通过。轻量排序索引有 32 MiB 上限，超出时引导收窄范围。

[提交历史截图](../../runtime/artifacts/git-ux/chronology/history.png) · [Git CLI 样本](../../runtime/artifacts/git-ux/chronology/git-cli.txt)

## 2026-12-05 工作台交互与自动保存复验

滚轮由同一套处理驱动实际滚动容器。第一次输入立即产生小步位移，余量逐帧推进，连续滚轮累加，反向以当前可见位置为准。覆盖编辑器单栏与分屏、Diff、文件树、搜索、Git 列表、设置窗口与标签栏。鼠标拖动滚动条仍直接跟随指针，系统减少动态效果时滚轮直接到达。

以 Windows 优化构建及实际 WebView2 鼠标事件验证。隔离 Git 仓库内有 460 个跟踪文件、100 个未提交改动、192 条提交、101 个分支，以及 280 行的宽文本。一次 120 CSS px 输入中，主编辑器在事件处理期间先移动 19 px，随后出现 9 个位置并到达 120 px。一次采样中，纵向和横向的 300 px 输入均完整走完，最后一次输入后分别约 84 ms 和 83 ms 到达目标附近。文件树、分支、变更、历史分支、提交与详情也完整走完 300 px。项目搜索、文件查找、标签、Diff 以及设置验证了各自滚动区域。

隔离工作区默认横跨侧栏和编辑器。纵横分割线为 1 CSS px，项目树滚动条轨道与侧栏分割线间距为 0 CSS px。真实鼠标将历史栏由约 329 px 拉到 239 px，编辑器选区没有改变。点关闭后历史高度为 0，编辑器接收让出的空间，焦点回到左侧历史入口。空编辑区的两个入口分别打开实际文件查找和项目搜索。右键在非活动文件标签生效，取消批量关闭保留 20 个标签及未落盘内容，右侧分屏指向所点标签。

窗口边框使用 Win32 的完整客户区重绘处理尺寸改变。通过原生 HWND 连续缩放 20 次，从 1136 px 缩到 976 px 再复原，缩放后最小化、最大化、关闭和顶部缩放命中通过。保留缩放后的原生截图。自动化覆盖尺寸和重绘后的状态，显示器上拖动瞬间的合成效果仍需现场检查。[Win32 WM_NCCALCSIZE](https://learn.microsoft.com/en-us/windows/win32/winmsg/wm-nccalcsize)

普通文本默认自动保存。真实 Git 仓库内，UTF-16LE 的 BOM 和 CRLF 完整保留，单次编辑约 871 ms 落盘，Git Index 保持原样。连续输入期间至少保存一次，最终写入最新编辑。混合换行无法原样安全写入时保留恢复草稿。测试只强制结束隔离应用进程，重开和再次确认关闭后都能恢复冲突草稿，外部磁盘版本保持原字节。正常关闭前完成可安全保存的编辑。实际断电时，首次文件或草稿写入完成之前的新输入仍有丢失风险。每个项目的恢复数据上限为 32 MiB。

[打开历史](../../runtime/artifacts/workbench-scroll/history-docked.png) · [关闭后](../../runtime/artifacts/workbench-scroll/history-closed.png) · [空编辑区](../../runtime/artifacts/workbench-scroll/editor-empty.png) · [文件标签右键菜单](../../runtime/artifacts/workbench-scroll/file-tab-menu.png) · [原生缩放后](../../runtime/artifacts/workbench-scroll/resized-window.png)

最终构建通过 G2 文件勾选与暂存区提交、G5 日常 Git、M3 的 20,050 条历史与归因，以及类型检查、7 项前端和 11 项 Rust 测试。G2 在确认期间修改真实工作树，拒绝过期候选，并保留了编辑器草稿。M3 首批 764.6 ms，跳至第 20,000 条约 669.6 ms，最高保留 10 个提交行 DOM。

[回归日志](../../runtime/artifacts/workbench-scroll/desktop-tests.txt) · [滚动采样与尺寸记录](../../runtime/artifacts/workbench-scroll/measurements.json) · [自动保存记录](../../runtime/artifacts/workbench-scroll/autosave.json) · [滚轮与布局复验脚本](../../scripts/test-wheel-desktop.mjs) · [自动保存复验脚本](../../scripts/test-autosave-desktop.mjs) · [Windows 版本](../../runtime/cargo-target/release/BambooLeaf.exe)

## 2026-12-05 Git 悬浮弹层复验

旧 Windows release 复现了历史引用树的 HEAD 悬浮弹层。历史分支树、仓库标题、分支选择器、远程地址表取消了重复的自动提示。仓库引用保留完整辅助名称，分支选择器在选中后显示完整名称。跟随重命名的启用条件改为行内提示，选中远程后可以主动展开完整地址。

通过原构建目录的 Windows release。在隔离的真实 Git 仓库中，向 WebView2 发出鼠标移动并停留 800 ms，验证提交标题、HEAD 行、历史仓库标题、跟随重命名、分支行及标题和远程地址均无 Tooltip。完整分支名、远程地址展开、历史组合筛选和窄窗口回归通过。类型检查、7 项前端测试和 11 项 Rust 测试通过。可执行文件修改时间为北京时间 15:23:22，SHA-256 为 `66A301212687A90BCFBFF6A9887C06FE709FF826467DD360DB6354229168971F`。

[HEAD 悬浮截图](../../runtime/artifacts/git-ux/hover/history-head-hover.png) · [分支选择器截图](../../runtime/artifacts/git-ux/hover/branch-picker-hover.png) · [完整远程地址](../../runtime/artifacts/git-ux/hover/remote-addresses.png) · [Windows 版本](../../runtime/cargo-target/release/BambooLeaf.exe)

## 2026-12-05 Diff 完整上下文复验

双栏和统一视图都完整显示未修改的行。隔离 Git 仓库中的文件包含 160 行连续未修改内容。旧版双栏渲染出两条折叠提示。新版在历史对比和工作区对比中分别切换双栏与统一视图，四种场景均可以滚动查看未修改段的中间内容，未出现折叠提示。

原构建目录的 Windows release 通过类型检查、7 项前端测试和 11 项 Rust 测试。程序构建时间为北京时间 15:36:46。

[双栏截图](../../runtime/artifacts/git-ux/diff-unfold/history-side-context.png) · [统一截图](../../runtime/artifacts/git-ux/diff-unfold/history-unified-context.png) · [Windows 版本](../../runtime/cargo-target/release/BambooLeaf.exe)

## 2026-12-05 差异重复定位复验

旧版跳到唯一差异后会禁用两个箭头，滚到未修改区域后仍无法用箭头定位。新版只在没有差异时禁用箭头。到了第一处或最后一处，继续向同一方向点击会重新定位该处。

在真实 Git 测试仓库中，历史对比验证单处差异，工作区对比验证两处间距较大的差异。双栏和统一视图均通过先跳转、滚离、再次跳转的重复验证，首尾差异也可反复到达。7 项前端和 11 项 Rust 测试通过，Windows release 从原构建目录生成，时间为北京时间 15:42:05。首次测试的定位断言通过，测试工具直接关闭窗口时等待超时。复验在关闭 Diff 标签后正常退出。

[双栏复验截图](../../runtime/artifacts/git-ux/diff-navigation/history-side-context.png) · [统一复验截图](../../runtime/artifacts/git-ux/diff-navigation/history-unified-context.png) · [Windows 版本](../../runtime/cargo-target/release/BambooLeaf.exe)

## 2026-12-05 交互式代码地图复验

编辑器用实际字符、缩进及语法颜色绘制文件缩略图。半透明亮色遮罩随编辑区可见行范围变化，可从任意抓取位置拖动。滚轮沿用编辑区滚动逻辑，独立的亮线跟随光标。双栏对比的右侧地图连接共用的滚动区。长文档按可用显示高度采样，窄编辑区隐藏地图。

旧版缺少可操作的视口，未通过新增用例。新版在隔离的真实 Git 仓库中打开 460 行 TypeScript 文件。Windows WebView2 通过真实字符绘制、遮罩尺寸、按住拖动、位置同步和滚轮断言。拖动期间光标行保持原位置，移动光标后单独高亮新行。浅色、深色、窄窗收起与宽窗恢复均通过，修改测试文件后也验证了双栏 Diff 的共用视口。 [复验脚本](../../scripts/test-git-ux-desktop.mjs)

差异重复定位和完整上下文的专项回归也通过，覆盖历史与工作区对比的双栏和统一视图。类型检查、7 项前端测试和 11 项 Rust 测试通过。标准构建目录的可执行文件修改时间为北京时间 15:59:55。 [浅色编辑器](../../runtime/artifacts/git-ux/code-map/editor-light.png) · [深色编辑器](../../runtime/artifacts/git-ux/code-map/editor-dark.png) · [双栏对比](../../runtime/artifacts/git-ux/code-map/diff-dark.png) · [Windows 版本](../../runtime/cargo-target/release/BambooLeaf.exe)

## 2026-12-05 行尾提交记录与选区复验

行尾只显示已确认的作者、时间和完整提交摘要。记录在编辑区的独立滚动层绘制，与源码垂直居中。开启代码换行也不增高当前源代码行。超出可见宽度的部分可以横向滚动查看。空行、加载中或无已确认提交的行不显示记录。行尾默认不响应点击，按住 Alt 才可以定位该行提交。

Windows WebView2 在真实 Git 仓库中验证超过 1024 字符的提交摘要可以横向看到末尾，换行模式下代码行高度保持一致。普通点击未打开历史，Alt 点击定位到 CLI 对照的完整提交 ID。深色主题下双击选中单词，跨行选择在光标所在的结束行也有可见背景。7 项前端与 11 项 Rust 测试通过。标准构建目录的可执行文件修改时间为北京时间 16:19:33。 [复验脚本](../../scripts/test-git-ux-desktop.mjs)

M3 桌面回归通过，覆盖三位真实作者、暂存与未保存行、重命名、文件快照及合并父提交。20,050 条历史的首屏耗时 674.8 ms，跳到第 20,000 条耗时 753.5 ms，最多保留 10 个提交行 DOM。 [M3 回归脚本](../../scripts/test-m3-desktop.mjs)

[长记录末尾](../../runtime/artifacts/git-ux/line-commit/full-record-end.png) · [双击选词](../../runtime/artifacts/git-ux/line-commit/dark-word-selection.png) · [跨行选区](../../runtime/artifacts/git-ux/line-commit/dark-multiline-selection.png) · [Alt 点击定位](../../runtime/artifacts/git-ux/line-commit/alt-commit-history.png) · [Windows 版本](../../runtime/cargo-target/release/BambooLeaf.exe)

## 2026-12-07 工作区变更持续刷新复验

后台文件通知触发的 Git 状态查询原先使用手动刷新按钮的忙碌状态。连续写入时按钮反复显示转圈。现在仅点击「刷新 Git」时显示加载动画。文件通知安静 225 ms 后合并查询，连续通知最多延后 750 ms；同一仓库已完成的查询与下一次自动查询至少间隔 750 ms。切换仓库和操作后的状态查询也静默更新。

Windows release 用隔离 Git 仓库复现连续写入忽略文件。修复前观察到刷新按钮启动 10 次。修复后自动刷新期间按钮启动 0 次，持续写入及 20 次密集写入后新增文件均进入变更清单，切换显示忽略项也静默更新。手动刷新启动 1 次并在查询结束后停止。标准 Windows release 构建和 7 项前端测试通过；M2 在真实 Git 仓库中的 Diff、提交、推送到隔离远程及外部暂存变更复验通过。 [复验脚本](../../scripts/test-git-refresh-desktop.mjs) · [刷新日志](../../runtime/artifacts/git-refresh-desktop.log) · [M2 日志](../../runtime/artifacts/git-refresh-m2-desktop.log)

## 2026-12-07 顶栏 Git 工具与变更面板对齐复验

顶栏把分支选择器、同步和 Git 菜单放在项目选择器右侧。变更面板保留切换实际 Git 仓库的下拉框，移除下方的分支、短提交号、上游和同步数摘要。仓库选择框和筛选框共用同宽的右侧操作列。

标准 Windows release 在 1660×960 和 680×500（150% 界面缩放）下通过检查。两条输入框右边缘误差小于 1 px，项目、分支、同步、Git、搜索和设置的点击区域互不覆盖。隔离仓库验证同步与 Git 菜单可打开，从 Git 菜单打开历史，从已移动的分支选择器切换真实 Git 分支。刷新专项回归通过。完整 G3 连续同步尝试中，紧接上一步操作时命中旧快照保护，未完成整条额外回归。本轮只调整布局。 [宽窗口](../../runtime/artifacts/git-ux/toolbar-git/toolbar-wide.png) · [窄窗口](../../runtime/artifacts/git-ux/toolbar-git/toolbar-compact.png) · [运行日志](../../runtime/artifacts/git-toolbar-desktop.log)

## 2026-12-07 变更文件状态配色复验

工作区变更列表移除右侧状态图标和文字，修改文件名为蓝色、新增为红色、删除为灰色。文件路径保持原文字色，文件行的无障碍名称包含状态和暂存说明。专业模式仍按暂存与未暂存分组，保留原操作入口。

Windows release 在浅色和深色主题下均核对实际 Git 变更、未跟踪文件、已暂存新增与工作树删除。一个文件同时具有已暂存修改和未暂存删除时，在普通清单标为删除，专业模式的两行分别显示各层状态。M2 的 Diff、暂存、提交、隔离远程推送及外部暂存复验均通过。 [浅色截图](../../runtime/artifacts/git-ux/file-status/file-status-light.png) · [深色截图](../../runtime/artifacts/git-ux/file-status/file-status-dark.png) · [运行日志](../../runtime/artifacts/git-file-status-desktop.log)

## 2026-12-07 紧凑分支树与三轨道提交布局复验

版本历史左侧分支树行高 20 px，缩进 14 px。移除顶部独立的当前分支文字，实际检出的分支在原树节点显示勾选图标和主题强调色。默认展开当前分支的上级目录，保留搜索、按分支筛选和定位。游离 HEAD 仍可用定位按钮和历史引用选项查看。

拓扑画布与提交行共用滚动层。提交说明至少预留三轨道（36 px），按每行实际节点和边的最远轨道扩展。窗口空间不足时保留说明和固定列，沿用绘图轨道上限。真实五父合并夹具中，仅实际超出三轨道的行让位，五轨道行测得 60 px，编号列对齐。8 项前端测试和 G1 作者、日期、文件路径及提交搜索组合回归通过。 [实测截图](../../runtime/artifacts/git-ux/compact-history/three-and-five-lanes.png) · [Git 对照](../../runtime/artifacts/git-ux/compact-history/git-cli.txt) · [运行日志](../../runtime/artifacts/git-compact-history-desktop.log)

## 2026-12-07 分支与标签计数初始化复验

启动时当前分支与引用列表分别返回。独立的检出状态在真实引用节点入树前触发一次目录展开，Naive UI 记录了无法结束的动画快照，导致计数一直停在空树的 0。版本历史现在等实际引用快照返回后渲染分支树，异步引用更新直接绘制，无需等待展开动画。

受影响的实际工作区以只读 Git 命令核对 9 个本地分支、13 个远程跟踪引用和 1 个标签。旧版在独立应用配置中可重现三个 0，修复后以相同启动顺序显示 9、13、1。隔离测试仓库使用真实搜索、外部切换带一级目录的分支，旧版失败，修正版通过。紧凑分支树、真实五父合并和游离 HEAD 的 Windows 专项复验也通过。 [计数截图](../../runtime/artifacts/history-ref-count-corrected.png) · [隔离回归日志](../../runtime/artifacts/history-ref-count-fixture.log)

## 2026-12-08 变更文件名下划线

旧版变更列表把文件名和路径绘制在 1 倍行高的省略号裁切区域内。文件名保留真实下划线，字形底部被裁掉。新版将列表文字行高设为 1.4 倍，文件按钮随两行内容增高。

`scripts/project.ps1 build` 已更新标准 Windows Release。隔离 Git 仓库的 `file-status` 用例在旧版暖色主题复现 1 倍行高，修复后在暖色、浅色、深色验证改动和未跟踪的 SQL 文件名、两行高度、状态色及暂存分组。 [修复前](../../runtime/artifacts/git-ux/file-status/underscore-baseline-warm.png) · [修复后](../../runtime/artifacts/git-ux/file-status/file-status-warm.png)

## 2026-12-08 版本历史筛选与拓扑复验

分支与标签单击只选中，双击或 Enter 筛选。当前检出定位只展开和选中对应树节点，游离 HEAD 独立列出。引用下拉移除，当前筛选显示为可关闭标签。提交搜索左缘与时间列文字对齐。提交行取消横向分隔线，长引用名称省略时仍显示图标和准确数量。拓扑按真实父子关系绘制，优先延续第一父轨道并以曲线绘制合流，列表继续按提交时间降序。

- Windows 11 26300、Git 2.49.0.windows.1。标准 `scripts/project.ps1 check`、`test`、`build` 通过，8 项前端和 11 项 Rust 测试通过。
- `test-git-ux-desktop.mjs g1` 通过。真实鼠标验证悬浮、单击选中、双击分支与标签、关闭筛选标签并保留提交搜索。提交 ID 与 Git CLI 一致，720 px 窗口无横向溢出。 [筛选截图](../../runtime/artifacts/git-ux/g1/history-branch-filter.png)
- `test-git-ux-desktop.mjs compact-history` 通过。五父合并对应行占 60 px，普通行预留 36 px，提交编号对齐。长名称省略后仍显示 3 个分支，游离 HEAD 可用 Enter 筛选。深色主题在 150% 设备缩放下验证 Canvas 像素和绘制尺寸。 [浅色图](../../runtime/artifacts/git-ux/compact-history/three-and-five-lanes.png) · [深色图](../../runtime/artifacts/git-ux/compact-history/three-and-five-lanes-dark.png)
- `test-m3-desktop.mjs` 通过。20,050 条真实提交连续分页并跳到第 20,000 条，首屏 941 ms，深页跳转 1147 ms，跳转后渲染 9 行。大仓窗口和三窗口完整进程树私有工作集为 226.2 MiB、629.4 MiB。文件历史、Blame 与合并父提交比较通过。 [运行日志](../../runtime/artifacts/history-review-m3.log)

## 2026-12-08 拓扑直线复验

根据用户补充的参考图，拓扑同轨用竖线，分叉、合流及跨轨连接用直斜线，分页及筛选边界继续用虚线。标准 Windows Release 构建、类型检查和 8 项前端测试通过。隔离真实 Git 仓库的 `compact-history` 通过五父合并、深色 150% 设备缩放及游离 HEAD 检查。 [直线截图](../../runtime/artifacts/git-ux/compact-history/three-and-five-lanes.png) · [运行日志](../../runtime/artifacts/history-straight-desktop.log)

## 2026-12-08 拓扑端点对齐

跨轨斜线以相邻行的节点中心高度为端点。同行进方向的分支轨道分别保留到真实共同父提交，再在该节点中心汇合。视口首尾依旧裁剪，斜线跟随提交行滚动。

标准 Windows Release 构建和类型检查通过。9 项前端测试通过，其中新增回归直接断言分叉、汇合的 Canvas 直线坐标。真实五父合并和 150% 设备缩放通过，20,050 条提交的分页与第 20,000 条跳转通过，跳转后渲染 9 行。该次采样首屏 855 ms，深页 769 ms，大仓窗口和三窗口进程树私有工作集为 258.3 MiB、686.5 MiB。 [实测截图](../../runtime/artifacts/git-ux/compact-history/three-and-five-lanes.png) · [桌面日志](../../runtime/artifacts/history-node-alignment-desktop.log) · [大仓日志](../../runtime/artifacts/history-node-alignment-m3.log)

## 2026-12-08 合并轨道与间距复验

当合并节点的父提交已经沿左轨显示时，返回路径沿合并节点所在轨道向下，在父节点中心汇合。额外路径从右侧分出。轨道中心间距由 12 调为 17 CSS px，三轨与五轨分别为 51 px 和 85 px。

- Windows 11 26300，标准 Release 构建、类型检查和 10 项前端测试通过。新增回归覆盖已存在左父轨的双亲合并，旧实现的节点轨道为 0、1、1、0，修正后为 0、1、2、0。
- 截图对应的四条真实提交以独立应用配置只读打开，画布像素测得轨道 0、1、2、0，轨距 17 px。 [四行实测图](../../runtime/artifacts/history-left-join.png)
- 隔离仓库验证五父合并、51/85 px 实际留宽、深色 150% 缩放与游离 HEAD。并行运行时一次悬浮断言失败，独立复跑通过。 [桌面日志](../../runtime/artifacts/history-lane-spacing-desktop.log)
- 20,050 条历史分页与第 20,000 条跳转通过。首屏 766 ms，深页 762 ms，跳转后渲染 9 行。大仓窗口和三窗口完整进程树私有工作集分别为 246.3 MiB、683.9 MiB。 [大仓日志](../../runtime/artifacts/history-lane-spacing-m3.log)

## 2026-12-08 完整历史轨道收拢

合流后立即收拢空轨，延续路径保持左右顺序和颜色，共同父提交的连线仍接圆点中心。中心间距为 17 CSS px。

- Windows 11 26300 标准 Release、类型检查和 11 项前端测试通过。连续合并单测覆盖前一处分支释放轨道后，下一处合并及其父路径的节点和线段坐标。
- 在独立应用配置中只读加载截图对应仓库的全部 422 条提交。对照参考图的 12 个节点逐一测量轨道，并分别检验前一个合并后的中轨直线、`update` 的回收斜线及共同父节点的汇合线。 [完整历史截图](../../runtime/artifacts/history-complete-lanes.png) · [像素测量](../../runtime/artifacts/history-complete-lanes.log)
- 五父合并、深色 150% 缩放和 20,050 条提交分页通过。大仓首屏 757 ms，深页 762 ms，跳转后渲染 9 行。大仓窗口私有工作集 231.4 MiB，三窗口完整进程树 667.4 MiB。 [桌面日志](../../runtime/artifacts/history-packed-lanes-desktop.log) · [大仓日志](../../runtime/artifacts/history-packed-lanes-m3.log)

## 2026-12-08 提交圆点统一尺寸

全部提交圆点沿用普通节点的 3.5 CSS px 半径。节点坐标、轨距及连线布局继续通过原有回归。

Windows Release 构建、类型检查和 11 项前端测试通过。绘图回归在旧实现复现了 4.4 与 3.5 CSS px 的半径差异。只读加载完整 422 条提交，WebView2 的 Canvas 实测全部半径均为 3.5 CSS px。 [截图](../../runtime/artifacts/history-uniform-nodes.png) · [测量日志](../../runtime/artifacts/history-uniform-nodes.log)

## 2026-12-08 多分支拓扑排序复验

本机服务沿真实第一父链确定支路顺序，再把各行的提交与经过线一起排布。Canvas 按相邻行的实际轨道绘制，分页和直接跳转使用同一份全局顺序。保留 17 px 轨距、7 px 节点及原有时间顺序。 [公开布局思路参考](https://github.com/JetBrains/intellij-community/blob/master/platform/vcs-log/graph/src/com/intellij/vcs/log/graph/impl/permanent/GraphLayoutBuilder.kt)

- 标准 Windows Release、类型检查、5 项前端及 13 项 Rust 测试通过。新增原生回归核对多路径同列排序、直接跳页、异序父节点及筛选边界。
- 在未筛选的 422 条真实记录中，通过 Canvas 逐点对照七月参考段的 31 个节点和 138 段连线，以及四月参考段的 12 个节点和 37 段连线。 [七月实测](../../runtime/artifacts/history-ranked-july.png) · [四月实测](../../runtime/artifacts/history-ranked-april.png) · [测量日志](../../runtime/artifacts/history-ranked-reference.log)
- 五父合并、150% 缩放、分支与标签筛选、720 px 窄窗均通过。20,050 条提交分页及第 20,000 条跳转通过，首屏 941 ms，深页 954 ms，跳转后渲染 9 行。大仓窗口和三窗口完整进程树私有工作集为 249.2 MiB、668.4 MiB。 [桌面日志](../../runtime/artifacts/history-ranked-desktop.log) · [筛选日志](../../runtime/artifacts/history-ranked-filter.log) · [大仓日志](../../runtime/artifacts/history-ranked-m3.log)

## 2026-12-08 十月主轨与长边箭头复验

按第一张参考图，所选或当前分支的第一父链优先排入左轨。长边在两端显示延续箭头，释放中段轨道。短线与上箭头汇入同一提交时，短线走内侧，箭头占旁轨。

- 使用未筛选的 422 条真实记录，只读对照十月段 31 个节点、65 段可见线和两处上箭头。复验七月段 31 个节点、138 段连线，以及四月段 12 个节点、37 段连线。 [十月实测图](../../runtime/artifacts/history-priority-october.png) · [测量日志](../../runtime/artifacts/history-priority-reference.log)
- Windows Release 构建、类型检查、5 项前端与 16 项 Rust 测试通过。五父合并、150% 缩放、筛选和窄窗通过。 [桌面日志](../../runtime/artifacts/history-priority-desktop.log) · [筛选日志](../../runtime/artifacts/history-priority-filter.log)
- 20,050 条提交分页和第 20,000 条跳转通过。此次首屏 855 ms，深页 776 ms，跳转后仅渲染 9 行。大仓窗口与三窗口完整进程树的私有工作集分别为 254.9 MiB 和 681.2 MiB。 [大仓日志](../../runtime/artifacts/history-priority-m3.log)

## 2026-12-08 拓扑箭头跳转复验

长边箭头绑定当前历史快照中的真实端点，鼠标点击或键盘激活后选中该提交，转移焦点并读取详情。目标跨页时在当前筛选中加载目标附近的记录，并核对完整提交 ID。

- Windows Release 构建、类型检查、6 项前端与 16 项 Rust 测试通过。原生回归检查两端完整对象 ID 和序号，Canvas 回归覆盖页尾和裁剪后的点击区域。
- 在截图对应的真实仓库中，鼠标沿上箭头跳到另一端，键盘沿下箭头返回。已核对选中行、焦点、真实提交详情与筛选。 [目标行截图](../../runtime/artifacts/history-arrow-target.png) · [桌面日志](../../runtime/artifacts/history-arrow-navigation-live.log)
- 20,050 条真提交历史中，鼠标和键盘从两个方向跨越 20,049 行到达目标，连续分页及序号跳转复验通过。首屏 764 ms，序号深页 1159 ms，深页渲染 9 行。大仓窗口和三窗口进程树私有工作集为 237.9 MiB 和 662.4 MiB。 [大仓日志](../../runtime/artifacts/history-arrow-navigation-m3.log)

## 2026-12-08 十月下箭头与旁轨复验

下箭头让出终止行的提交轨道，多个箭头保持相对顺序，其他经过线继续沿各自轨道。参考段第一处箭头沿右轨竖直向下，第二处从 `9d17efbe` 的节点中心斜向右轨，`133421b8` 及其后续提交沿左轨排布。

- Windows Release、类型检查、6 项前端和 17 项 Rust 测试通过。新增原生回归在旧版复现下一提交被挤入右轨，修正后核对箭头真实目标和跨页线段。
- 在 423 条未筛选的真实提交中完成对照。参考段 10 个节点、14 段可见线和 2 个箭头符合预期，两个箭头分别点击选中 `54ae01dd`、`d3904e93`。此前十月、七月、四月的 74 个对照节点和 240 段可见线也通过。 [实测图](../../runtime/artifacts/history-downward-upper-october.png) · [测量日志](../../runtime/artifacts/history-downward-reference.log)
- 20,050 条提交分页与第 20,000 条跳转通过，双向箭头用鼠标和键盘跨越 20,049 行通过。首屏 669 ms，深页 665 ms，深页渲染 9 行。大仓和三窗口完整进程树的私有工作集分别为 250.3 MiB 和 684.0 MiB。 [大仓日志](../../runtime/artifacts/history-downward-m3.log)

## 2026-12-08 箭头跳转后的双向分页

相邻页目标接到已载入的范围，远距离跳转同时保留目标上方的上下文。向上滚动读取较新的页，拼接时保留视口锚点与所选提交。前端保留最多 8,192 行元数据，滚动视口仍虚拟渲染。

- Windows Release 构建、类型检查、6 项前端测试和 17 项 Rust 测试通过。
- WebView2 在真实仓库只加载 `1–128` 后单击 `d3904e93` 的箭头。旧版落在 `143–270` 顶部，向上无法滚动。新版接成 `1–256`，滚回第一条提交后详情仍显示 `d3904e93`。 [实测日志](../../runtime/artifacts/history-arrow-scroll-live.log)
- 20,050 条历史的桌面回归通过。先跨 20,049 行跳到旧提交，再用滚轮加载较新的 128 条记录，校验页缝相邻提交、视口位置和所选详情，再用键盘沿反向箭头返回。首屏 777 ms，深页 859 ms，深页渲染 8 行。大仓窗口与三窗口进程树私有工作集为 242.8 MiB、636.7 MiB。 [大仓日志](../../runtime/artifacts/history-arrow-scroll-m3.log)
