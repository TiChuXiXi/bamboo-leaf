# BambooLeaf 项目上下文

## 项目与当前阶段

**BambooLeaf**（简称 **BL**）是 Windows 10/11 上个人自用的本地桌面代码工作台。Codex 等外部 AI Agent 主要负责编码，用户主要查看、少量编辑、审阅变更、追溯历史及管理 Git。重型 IDEA 在该使用方式下资源开销不划算，编译、运行、调试等能力已很少用；单独文本编辑器或 Git 客户端又无法顺畅完成整条工作流。设计记载的 IDEA 约 4–5 GB 是用户观察的背景，不是通用比较基准。

最终目的是**打造一个面向个人 AI 辅助开发工作流、低资源占用、可高度定制的 Windows 本地代码工作台，使用户无需再为了阅读编辑代码、审阅变更和管理 Git 版本而打开重型 IDEA**。重点是本地 NTFS 和常见 Windows 路径；网络盘可明确降级，不作为 V1.0 强制性能场景。既能服务 Java/Spring Boot、Vue 等代码项目和多仓库父目录，也能打开无 Git 的目录。依据：[设计 §1](docs/design/CODE_WORKSPACE_DESIGN.md#1-项目背景价值与最终目标)、[§2](docs/design/CODE_WORKSPACE_DESIGN.md#2-产品边界原则与优先级)、[§13](docs/design/CODE_WORKSPACE_DESIGN.md#13-最终目的)。

- **已确认的设计：** 产品规划、总体架构、16 个模块的详细设计、技术选型、分阶段计划和验收标准均以 V1.0 设计为基线。
- **实际开发。** M0 为 `951edb8`，M1 为 `c391ee8`，M2 为 `cdd71ef`，M3 为 `0fcb7d7`，M4 为 `1b038f1`。M5 接入真实 Git 审阅、可持久化外观、安全预览和本地诊断。查看[启动与构建](README.md)、[任务索引](.project-memory/tasks/index.md)及 [M5 交付报告](docs/acceptance/M5.md)。

2026-12-05 的 [Git 专项重构](.project-memory/tasks/git-ux/context.md)以 [GUX 规范](docs/design/BAMBOOLEAF_GIT_UX_REDESIGN.md)和 [GUX 验收](docs/acceptance/GIT_UX.md)为准。普通提交由 [候选树与 Index 服务](src-tauri/src/git.rs)保护；[历史](src/GitHistory.vue)、[分支选择器](src/GitBranches.vue)、[同步](src/GitSync.vue)与[远程配置](src/GitRemotes.vue)提供各自入口。

## 领域语言

| 名称、别名 | 项目语义 |
| --- | --- |
| 工作区 / 项目窗口 / Workspace | 所选目录加独立窗口会话；规范化实际路径用于去重。同一根复用窗口；不同根可并行，即使指向同一 Git 仓库。 |
| 仓库 / Worktree / common Git dir | 工作区根、Git 工作树根、工作树专用 Git 目录和共享 Git 目录不是一回事；仓库范围可大于所开子目录；同一工作区也可有多个仓库。 |
| 编辑器 Dirty / Git Modified | Dirty 是未保存缓冲；Git Modified 是磁盘相对 Git 版本有差异。Index 是暂存区，Working Tree 是磁盘，HEAD 是当前 Git 基线；同一文件可同时有两种 Git 差异。 |
| 外部 Agent / Codex 审阅 | Agent 在应用外修改文件；审阅范围由 Git 状态、快照或所选提交决定，不代表能判断改动作者或 Agent 的真实任务边界。 |
| Blame / 拓扑 | Blame 是给定版本的行级归因，未保存无法可靠映射时标记未保存/待确认；拓扑基于真实提交和父节点，图上通道颜色不等于永久分支标识。 |
| P0 / P1 / P2 | M3 是 P0 首个日常试用里程碑；M6 验收完整 P0+P1 的 V1.0；P2 不纳入 V1.0。 |

## 已确认的技术栈与证据

选型及用途以[设计 §3](docs/design/CODE_WORKSPACE_DESIGN.md#3-确定的技术选型)与[长期决定](.project-memory/memory.md#d-02-技术选型已确认)为准。[M0 ADR](docs/adr/0001-m0-foundation.md)记录实际工具链与接入范围。[前端锁文件](pnpm-lock.yaml)和 [Rust 锁文件](src-tauri/Cargo.lock)列出依赖版本。

| 技术与适用范围 | 目的与限制 |
| --- | --- |
| Tauri 2 + Windows WebView2；Rust | 单核心协调多窗口、IPC 和发行；Rust 负责本地文件、Git、任务、监听、搜索和配置。不能仅统计 Rust 进程作性能证明。 |
| Vue 3 + TypeScript；Vite；pnpm；Pinia | 类型化前端与构建、统一依赖锁定、轻量 UI 状态；不把全文、无限历史或无限搜索结果放进全局 Store。 |
| Naive UI；Naive UI Split；Lucide | 确定的通用组件库，Split 优先；统一功能图标，文件类型资源许可须明确。不引入第二套完整 UI 库。 |
| CodeMirror 6；@codemirror/merge | 编辑、标签/分屏状态、按需加载语言、双栏或统一差异交互；Git 版本及差异语义不由展示库推导。 |
| Git for Windows CLI | 真实仓库状态和操作的事实来源，复用已有配置、凭据和 hooks 语义；机器输出、隔离与并发约束。 |
| ripgrep；notify | ripgrep 负责结构化调用的全文搜索，文件名索引单独有限维护；notify 提供原生事件，聚合/补查/降级由应用负责。 |
| encoding_rs + chardetng | 文本映射和启发式检测；BOM/UTF-16 明确处理，不能将推测当作确定或隐式有损转换。 |
| 虚拟列表 + Canvas | 分页的真实 Git 历史，只绘制可见行和必要拓扑边界，禁止全量 DOM。 |
| 自研 ThemeManager + Design Tokens；版本化 JSON | 自有主题格式，适配 UI、编辑器和图形；用户设置/主题/状态/恢复放应用用户目录，无数据库。 |
| Tauri NSIS；Rust cargo test、Vitest、Windows 桌面自动化/人工验证 | 真实 Windows 安装、卸载及依赖检查；测试含真文件系统/Git、release 性能与用户验收，测试入口见 [README](README.md#启动与验证)。 |

## 已确认的架构与实现边界

- **设计架构。** 一个 Tauri/Rust 核心协调多个 Vue 工作台窗口。每个窗口隔离项目根、标签、布局、仓库选择、Git 筛选和请求；核心共享最近项目、全局配置/主题资源、Git 发现及总任务预算。规范化路径去重；不同窗口对同一 Worktree 的写入共享串行，涉及 refs 再以共同 Git 目录协调。
- **调用与事实流。** Vue 管交互与显示，类型化 IPC 命令/事件带作用域、请求和版本；Rust 校验身份、资源范围和真实路径，再由应用服务调度文件系统、文本编码、Git、搜索、监听、任务、配置等基础设施。磁盘字节和 Git CLI 为事实来源；脏缓冲、用户配置和审阅元数据与 Git 状态分开。IPC 返回结构化错误和分页/分批数据，旧请求不覆盖新界面。设计接口名是示意，不是已存在的 API。
- **更新与资源流。** 外部事件先过滤、合并，然后更新文件树/文档和增量索引，同时使 Git 状态、Diff、历史、Blame、审阅按受影响范围失效，按需在有界可取消任务中重取。缓存有字节/数量预算，脏文档另行保护；关闭标签、面板和窗口释放所属资源，末窗退出。
- **安全边界。** 本地目录和 Git 操作边界分别校验；访问工作区外的仓库范围须明确提示。禁止任意 Shell/路径能力，保护链接、配置和资源路径；预览、主题包、Git 文本均是不可信数据。用户主动触发的 Git 操作走系统 Git 与现有认证，不自动执行项目或记录凭据。
- **M0 实现入口。** [Vue 启动](src/main.ts)、[界面](src/App.vue)、[工作区状态](src/workspace-store.ts)、[类型化 IPC](src/ipc.ts)、[Rust 启动](src-tauri/src/main.rs)、[窗口与路径作用域](src-tauri/src/workspace.rs)、[CLI 探测](src-tauri/src/local_tools.rs)、[编码](src-tauri/src/encoding.rs)、[主题](src/theme.ts)与 [CodeMirror](src/editor.ts)。

出处：[设计 §4](docs/design/CODE_WORKSPACE_DESIGN.md#4-总体架构与工程结构)、[§7](docs/design/CODE_WORKSPACE_DESIGN.md#7-本地数据接口与状态模型)、[§8](docs/design/CODE_WORKSPACE_DESIGN.md#8-性能稳定性与数据安全)；具体安全和主题约束见[跨任务决定](.project-memory/memory.md)。

- **工作台交互。** [工作区布局和文件标签菜单](src/App.vue)、[通用滚轮](src/smooth-scroll.ts)、[Windows 窗口框架](src-tauri/src/window_frame.rs)、[自动保存与草稿复验](docs/acceptance/GIT_UX.md#2026-12-05-工作台交互与自动保存复验)。
- **M1 实现入口。** [文件树](src/file-tree.ts)、[标签文档控制](src/documents.ts)、[分屏视图](src/EditorPane.vue)、[搜索界面](src/SearchPanel.vue)、[原生目录与保存](src-tauri/src/files.rs)、[监听](src-tauri/src/watch.rs)、[搜索服务](src-tauri/src/search.rs)、[布局](src-tauri/src/settings.rs)、[草稿恢复](src-tauri/src/drafts.rs)与 [M1 验收](docs/acceptance/M1.md)。

- **M2 实现入口。** [Git 仓库、状态与原生写入](src-tauri/src/git.rs)、[Git 与 ripgrep 进程](src-tauri/src/local_tools.rs)、[Git 窗口状态](src/git-workspace.ts)、[变更面板](src/GitPanel.vue)、[只读 Diff](src/GitDiff.vue)、[隔离桌面验收](scripts/test-m2-desktop.mjs)与 [M2 实现决定](docs/adr/0003-m2-git.md)。

- **M3 实现入口。** [Git 历史与行归因读取](src-tauri/src/history.rs)、[历史与提交详情](src/GitHistory.vue)、[Canvas 通道与父节点](src/history-graph.ts)、[行归因缓存](src/blame.ts)、[Windows 压力用例](scripts/test-m3-desktop.mjs)及 [M3 实现决定](docs/adr/0004-m3-history.md)。

- **M4 实现入口。** [高级操作与远程保护](src-tauri/src/advanced_git.rs)、[真实冲突阶段与补丁](src-tauri/src/git_resolution.rs)、[Git 操作专用窗口](src/GitAdvanced.vue)、[三方冲突](src/GitConflict.vue)、[共享 Diff](src/GitDiff.vue)、[Windows 验证](scripts/test-m4-desktop.mjs)及 [M4 实现决定](docs/adr/0005-m4-advanced-git.md)。
- **M5 实现入口。** [审阅版本与标记](src-tauri/src/review.rs)、[审阅面板](src/GitReview.vue)、[主题与资源配置](src-tauri/src/appearance.rs)、[主题适配器](src/theme.ts)、[工作台设置](src/AppearanceSettings.vue)、[安全预览](src-tauri/src/preview.rs)、[Windows 验证](scripts/test-m5-desktop.mjs)及 [M5 实现决定](docs/adr/0006-m5-review-appearance.md)。

## 模块索引

下表记录正式模块目标。M0 已接入的基础能力见上文实现入口。阶段分配按[设计 §9](docs/design/CODE_WORKSPACE_DESIGN.md#9-分阶段任务与阶段交付标准)，拆阶段验收以[任务记录](.project-memory/tasks/index.md#阶段任务)为准；ID 全集与验证路径见[验收编号索引](.project-memory/tasks/M6/context.md#验收编号索引)。

| 模块 / 设计入口 | 目标、职责、关系与边界 | 阶段与验收 ID |
| --- | --- | --- |
| [§6.1 工作区 / WS](docs/design/CODE_WORKSPACE_DESIGN.md#61-app-生命周期与工作区管理ws) | 打开目录、最近项目、恢复现场、一根一窗；路径规范化交给文件服务，Git 发现有限且独立。无 Git 不影响编辑/搜索；子目录只缩小文件树，不悄悄缩小仓库范围。 | M0 骨架、M1 基础、M2 仓库联动；WS-01～05 |
| [§6.2 文件树 / FS](docs/design/CODE_WORKSPACE_DESIGN.md#62-文件资源管理器fs) | 懒加载、定位和真实文件操作；接收 watcher/Git 状态并协调 ED 脏标签。稳定排序、分段/虚拟、链接防循环、回收站优先、覆盖须确认；显示规则不等于搜索规则。 | M1，M2 Git 标识；FS-01～04 |
| [§6.3 编辑器 / ED](docs/design/CODE_WORKSPACE_DESIGN.md#63-代码编辑与文档生命周期ed) | CodeMirror 文本/标签/分屏、查找替换及恢复；依赖 FS、ENC、WATCH、THEME。活跃视图有界，大文件降级，外部冲突与失败保护脏文档；二进制不按文本写。 | M1，M5 预览；ED-01～06 |
| [§6.4 编码 / ENC](docs/design/CODE_WORKSPACE_DESIGN.md#64-文本编码bom-与换行enc) | 保存原字节语义，检测/手选编码、独立 BOM/EOL、只读重载与显式转换。ED/DIFF/HIST 统一解码，SRCH 存在旧编码和偏移约束；混合 EOL 无法保留时先提示。 | M0 字节验证、M1 核心、M2 历史/Diff 编码联动；ENC-01～05 |
| [§6.5 搜索 / SRCH](docs/design/CODE_WORKSPACE_DESIGN.md#65-搜索与快速导航srch) | 文件名模糊、全文搜索与快速入口；使用 FS/WATCH 增量、ripgrep、ED 跳转和 ENC 坐标转换。按范围/忽略/旧编码检索并流式取消，不做语义索引；首版批量写入非必做。 | M1；SRCH-01～04 |
| [§6.6 外部变更 / WATCH](docs/design/CODE_WORKSPACE_DESIGN.md#66-文件监听与外部-agent-协作watch) | 事件驱动 FS、ED、Git 和缓存失效；聚合批量改动，区分自写与外部真实写，处理 Worktree 与共享元数据，失败有界回查，不覆盖未保存文本。 | M1 文件、M2 Git 工作区、M3 Git 历史；WATCH-01～04 |
| [§6.7 仓库服务 / GIT](docs/design/CODE_WORKSPACE_DESIGN.md#67-git-基础设施与仓库服务git) | 发现/验证 Git、结构化运行和解析、错误分型、有界读和受控写；为 CHG/REF/DIFF/LOG/HIST/ADV/REV 提供真实结果。无 Git 降级，不改用户全局配置或自建认证。 | M0 真实 CLI 集成、M2 主链路；GIT-01～04 |
| [§6.8 变更与提交 / CHG](docs/design/CODE_WORKSPACE_DESIGN.md#68-git-工作区暂存区与提交chg) | 分离两类暂存状态、Diff、真实 Stage/Unstage/Commit/Amend 与 Commit and Push；依赖 GIT/DIFF/REF、ED 提示磁盘语义。保护预先已暂存内容；失败不可冒充成功。 | M2，M4 差异块暂存；CHG-01～06 |
| [§6.9 差异 / DIFF](docs/design/CODE_WORKSPACE_DESIGN.md#69-diff-文件差异对比diff) | 双栏/统一、按工作区/历史矩阵对比；依赖 GIT 真实版本与 ENC 解码，被 CHG/LOG/HIST/REV 使用。历史只读、二进制/大文件降级、父提交明确且计算可取消。 | M2 工作区、M3 历史，M4/M5 复用；DIFF-01～04 |
| [§6.10 分支远程标签 / REF](docs/design/CODE_WORKSPACE_DESIGN.md#610-git-分支远程与标签ref) | 本地/远程 refs、upstream、同步、Tag 管理，为 LOG/ADV 提供引用；无 upstream 不替用户选目标，Fetch 信息不冒充服务器实时状态；危险操作确认，不自动 stash/reset。 | M2 基础、M3 历史引用、M4 完整；REF-01～04 |
| [§6.11 历史拓扑 / LOG](docs/design/CODE_WORKSPACE_DESIGN.md#611-git-历史与提交拓扑log) | 分页历史图、筛选、提交/文件详情、真实父节点；依赖 GIT/REF/WATCH/DIFF，接收 HIST/BLAME 定位。Canvas 可见行绘制，分页/筛选不造假连线。 | M3；LOG-01～05 |
| [§6.12 文件历史与行级归因 / HIST、BLAME](docs/design/CODE_WORKSPACE_DESIGN.md#612-文件级历史行级-blamehistblame) | 跟踪可追溯重命名、只读版本和光标行作者/时间/摘要；依赖 GIT/DIFF/ENC/ED，并定位 LOG。未保存未知须明示；缓存失效由版本、保存和 watcher 驱动。 | M3；HIST-01、BLAME-01～04 |
| [§6.13 高级 Git、Stash 与冲突 / ADV](docs/design/CODE_WORKSPACE_DESIGN.md#613-高级-gitstashtag-与冲突处理adv) | Stash、Merge、基本 Rebase、Cherry-pick、Revert、真实三方与继续/中止；依赖 GIT/CHG/REF/DIFF。识别进行中状态，按真实 index stages 判定两侧，不靠固定 ours/theirs；完整交互式 rebase 不做，Reset 可选。 | M4；ADV-01～04 |
| [§6.14 Codex 审阅 / REV](docs/design/CODE_WORKSPACE_DESIGN.md#614-codex-变更审阅模式rev) | 以 Git 快照/选定范围逐文件审阅、统计、指纹失效和回到真实暂存流程；依赖 CHG/DIFF/WATCH/配置。不开 Codex API、不猜归属，审阅完成不自动提交；无 Git 明确不可用。 | M5；REV-01～04 |
| [§6.15 外观与布局 / THEME](docs/design/CODE_WORKSPACE_DESIGN.md#615-thememanager-主题外观与布局theme) | 自有主题 schema、语义 Tokens、区域覆写与当前窗口实时预览；适配 Naive UI/CSS/CodeMirror/Git，按项目存储布局。背景独立渲染、资源受限、不重置会话状态；安全导入导出。 | M0 接口、M1 核心、M5 完整；THEME-01～07 |
| [§6.16 设置诊断与产品化 / APP](docs/design/CODE_WORKSPACE_DESIGN.md#616-设置诊断与产品化app) | 全局/项目设置、支持与诊断、有界脱敏日志、任务归属与取消、Windows 发行和迁移；聚合其他服务状态而不复制事实。离线可用，无需账号，卸载不碰业务仓库。 | M0 基准工具、M5 设置、M6 产品化；APP-01～04 |

## 桌面界面实现

- [工作台与工具面板](src/App.vue)拥有窗口级布局、编辑和 Git 入口。[Windows 窗口框架](src-tauri/src/window_frame.rs)整合原生标题区，[快速查找](src/QuickSearch.vue)复用工作区文件名搜索，[UI 重构验收](docs/acceptance/UI_REDESIGN.md)记录 U0–U6 指标及待验证项。

## 接续入口

- [正式设计基线](docs/design/CODE_WORKSPACE_DESIGN.md)是需求正文；[协作规范](AGENTS.md)指引执行和工作流；[决定](.project-memory/memory.md)保存选择、理由及约束；[教训](LESSONS.md)只记已验证经验。
- [阶段及当前任务](.project-memory/tasks/index.md) → 当前阶段 context/progress → 设计和验收。实际构建、日志和验收结果由当前阶段记录及其报告维护。
