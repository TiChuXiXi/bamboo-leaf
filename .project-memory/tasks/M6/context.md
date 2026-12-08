# M6 · Windows 产品化、性能优化及最终验收

## 场景、目标与前置依赖

交付可长期自用的 Windows V1.0。依赖 [M5](../M5/context.md) 及 M0–M5 的实际成果和阶段证据。M3 只是 P0 试用；本阶段对 **P0 和 P1** 的设计逐项复验。产品证据未开始，见[当前进度](progress.md)。

## 产品化与通过条件

- NSIS 安装、升级、卸载和依赖缺失处理；版本化配置迁移、恢复，卸载不删业务仓库。完成离线验证、诊断、脱敏日志和任务取消。
- 自动化及真实 Git/文件场景全量回归；Windows 桌面 E2E 与实际使用；release 多窗口、长时运行、异常工况和完整进程树采集。无模拟数据作为成品证据。
- 交付版本化 Windows 安装包、统一仓库源码和锁文件、设计及经确认变更/ADR、开发和用户指南、可再生自动化与数据、阶段与最终报告、性能与原始数据、第三方来源/许可证、风险和已知问题。
- 真实用户完成 Java/Vue 或等效项目工作流；没有未解决 S0/S1、阻塞 P0/P1 的缺陷或未经批准的例外。验证结果满足 [§11 最终验收](../../../docs/design/CODE_WORKSPACE_DESIGN.md#11-最终验收流程及交付物)，用户确认才放行。详见 [§9 M6](../../../docs/design/CODE_WORKSPACE_DESIGN.md#m6windows-产品化性能优化与最终验收)、[§10.3 缺陷分级](../../../docs/design/CODE_WORKSPACE_DESIGN.md#103-缺陷分级与放行规则)。

## 验收编号索引

按 [§6 原始功能 ID](../../../docs/design/CODE_WORKSPACE_DESIGN.md#6-各功能模块详细设计)、[§10.2 最终矩阵](../../../docs/design/CODE_WORKSPACE_DESIGN.md#102-最终验收矩阵)逐条索引。下文是验证入口和用例提示，不替代原始通过条件。各组所列阶段指首次覆盖或拆分联动，**M6 复验全部**；详见[阶段任务](../index.md#阶段任务)与[模块索引](../../../CONTEXT.md#模块索引)。截至初始化所有编号均未执行。

### 功能验收

#### 工作区 · [§6.1 WS](../../../docs/design/CODE_WORKSPACE_DESIGN.md#61-app-生命周期与工作区管理ws) · [M1](../M1/context.md) / [M2](../M2/context.md)

- WS-01：打开无 Git 目录，编辑和搜索可用且 Git 明确不可用。
- WS-02：三窗各自标签、布局及后端任务；同目录重复打开聚焦。
- WS-03：父目录内两个仓库切换及操作目标隔离。
- WS-04：重启恢复，失效路径可移除且不无限等待。
- WS-05：真 Worktree、嵌套仓库与仓库子目录识别正确。

#### 文件管理 · [§6.2 FS](../../../docs/design/CODE_WORKSPACE_DESIGN.md#62-文件资源管理器fs) · [M1](../M1/context.md) / [M2](../M2/context.md)

- FS-01：大目录展开、定位、收起可用，不构建全量 DOM。
- FS-02：磁盘真实创建、移动、改名、删除与树/Git 同步。
- FS-03：中文、空格、大小写、只读、缺失、链接异常反馈。
- FS-04：当前文件定位及真实新改删/重命名 Git 标识；M2 完整联动。

#### 编辑器 · [§6.3 ED](../../../docs/design/CODE_WORKSPACE_DESIGN.md#63-代码编辑与文档生命周期ed) · [M1](../M1/context.md) / [M5](../M5/context.md)

- ED-01：用所列主流格式样本检查打开、显示、编辑和保存。
- ED-02：切换标签、分屏和主题不丢内容、光标、选择或撤销。
- ED-03：只读与二进制保护，大文件不会冻结。
- ED-04：外部修改与未保存内容冲突时保住双方。
- ED-05：保存失败保留缓冲且能重试，关闭前提供具体处理。
- ED-06：真实 Markdown 和图片预览，Markdown 脚本不执行；M5。

#### 文本编码 · [§6.4 ENC](../../../docs/design/CODE_WORKSPACE_DESIGN.md#64-文本编码bom-与换行enc) · [M1](../M1/context.md) / [M2](../M2/context.md)

- ENC-01：中文、ASCII、各编码、换行及 BOM 真实字节夹具。
- ENC-02：无编辑保存等价于原始全部字节。
- ENC-03：原编码保存不会乱码或产生额外无关 Diff。
- ENC-04：重载不写磁盘；合法转换与不可表示字符阻断。
- ENC-05：历史和 Diff 的旧编码中文，状态栏编码及 EOL 正确。

#### 搜索 · [§6.5 SRCH](../../../docs/design/CODE_WORKSPACE_DESIGN.md#65-搜索与快速导航srch) · [M1](../M1/context.md)

- SRCH-01：大目录文件名模糊及全文增量结果。
- SRCH-02：中文匹配定位及 GBK 等指定编码查询。
- SRCH-03：默认忽略及手动包含都作用于真实搜索。
- SRCH-04：取消、连续请求和工作区切换不串结果。

#### 外部监听 · [§6.6 WATCH](../../../docs/design/CODE_WORKSPACE_DESIGN.md#66-文件监听与外部-agent-协作watch) · [M1](../M1/context.md) / [M2](../M2/context.md) / [M3](../M3/context.md)

- WATCH-01：外部改、增、删后文件与变更列表自动更新。
- WATCH-02：外部 commit、checkout、fetch、切分支失效并刷新；M2 工作区、M3 完整。
- WATCH-03：至少 1,000 文件连续事件无冻结，无逐文件 Git 进程风暴。
- WATCH-04：监听失败或溢出后可恢复，脏文档不被覆盖。

#### Git 仓库核心 · [§6.7 GIT](../../../docs/design/CODE_WORKSPACE_DESIGN.md#67-git-基础设施与仓库服务git) · [M2](../M2/context.md)

- GIT-01：Git 不可用不影响普通目录。
- GIT-02：未初始化、空仓库、正常仓库、Detached HEAD、Worktree 和多仓库。
- GIT-03：中文、空格与特殊路径的解析及真实操作。
- GIT-04：失败、取消、锁冲突、网络认证等不假报成功、不污染其他仓库。

#### 变更与提交 · [§6.8 CHG](../../../docs/design/CODE_WORKSPACE_DESIGN.md#68-git-工作区暂存区与提交chg) · [M2](../M2/context.md) / [M4 回归](../M4/context.md)

- CHG-01：真实新增、修改、删除、重命名、未跟踪和冲突与 Git 一致。
- CHG-02：Stage、Unstage、Commit、Amend 并用 CLI 复核。
- CHG-03：预置暂存 A、另选 B，不能无提示提交或破坏 A。
- CHG-04：同一文件部分暂存时两类 Diff 都准确。
- CHG-05：丢弃和强制变更先展示影响、确认、实际刷新。
- CHG-06：操作失败与 Commit and Push 部分成功分别显示。

#### 文件差异 · [§6.9 DIFF](../../../docs/design/CODE_WORKSPACE_DESIGN.md#69-diff-文件差异对比diff) · [M2](../M2/context.md) / [M3](../M3/context.md)

- DIFF-01：工作区与历史完整比较矩阵，用对应版本字节核对。
- DIFF-02：新增、删除、重命名、根提交、多父提交真实比较。
- DIFF-03：导航、双栏/统一、中文及大文件降级。
- DIFF-04：快速切换拒绝过期结果，只读历史不写工作区。

#### 分支、远程和 Tag · [§6.10 REF](../../../docs/design/CODE_WORKSPACE_DESIGN.md#610-git-分支远程与标签ref) · [M2](../M2/context.md) / [M4](../M4/context.md)

- REF-01：隔离仓库本地分支增、切、改名、删和 CLI 核对。
- REF-02：本地 bare remote + 两个 clone，验证同步、upstream、ahead/behind。
- REF-03：真实 Merge、冲突、Detached HEAD、未推送及未提交改动；危险操作不静默。
- REF-04：真实 Tag 与远程管理，不混淆本地/远程引用。

#### 提交历史 · [§6.11 LOG](../../../docs/design/CODE_WORKSPACE_DESIGN.md#611-git-历史与提交拓扑log) · [M3](../M3/context.md)

- LOG-01：真实线性、分叉、二父或多父合并、不同时间顺序及多个 refs。
- LOG-02：≥20,000 提交的分页、虚拟滚动，不建立全量 DOM。
- LOG-03：提交详情、作者/时间、文件、任意两提交、根提交和父节点选择。
- LOG-04：分支、作者、搜索及路径筛选；分页边界不造假连线。
- LOG-05：外部提交、分支和 Tag 改动无需重启可刷新。

#### 文件历史与逐行归因 · [§6.12 HIST/BLAME](../../../docs/design/CODE_WORKSPACE_DESIGN.md#612-文件级历史行级-blamehistblame) · [M3](../M3/context.md)

- HIST-01：多次提交、重命名后查看可追溯文件历史与 Diff。
- BLAME-01：至少三作者多次改动同文件，对随机行与 Git CLI 核对。
- BLAME-02：快速移动光标时缓存命中即呈现，不反复启动 Git。
- BLAME-03：未暂存、已暂存、未保存及新文件归因正确或明确未知；定位真实提交。
- BLAME-04：外部编辑、分支切换使旧归因失效；普通目录不报 Git 错误。

#### 高级 Git · [§6.13 ADV](../../../docs/design/CODE_WORKSPACE_DESIGN.md#613-高级-gitstashtag-与冲突处理adv) · [M4](../M4/context.md)

- ADV-01：Stash 创建/查看/Apply/Pop/Drop 与 Git CLI 核对。
- ADV-02：实际 Merge、Rebase、Cherry-pick、Revert 的成功和失败。
- ADV-03：真实三方内容、手动解决/继续及 Abort 后状态。
- ADV-04：操作中状态准确，未保存及既有变更不被静默清空。

#### Codex 变更审阅 · [§6.14 REV](../../../docs/design/CODE_WORKSPACE_DESIGN.md#614-codex-变更审阅模式rev) · [M5](../M5/context.md)

- REV-01：外部多文件改动后无需手动刷新即可审阅真实 Diff。
- REV-02：再次修改只使相关文件审阅状态失效。
- REV-03：三类状态筛选与对实际选择的文件正常暂存/提交。
- REV-04：现有用户改动和 Agent 新改动不被假称同一任务，快照边界可见。

#### 主题 · [§6.15 THEME](../../../docs/design/CODE_WORKSPACE_DESIGN.md#615-thememanager-主题外观与布局theme) · [M1](../M1/context.md) / [M5](../M5/context.md)

- THEME-01：浅、深、暖实时切换，浮层、编辑器、Git、状态栏均更新。
- THEME-02：区域背景/不透明度与主题色生效，文字保持不透明。
- THEME-03：背景图尺寸、位置、不透明度重启保持，关闭后资源释放。
- THEME-04：编辑器独立语法色、字体、行高及 Git/Diff 配色可配。
- THEME-05：切换不丢文档、撤销、光标、Git 选择或布局。设置最小化保留类别及工作台实时样式，未保存时入口显示提示点。核对正常关闭的保存和丢弃，以及异常退出后只恢复已保存配置。
- THEME-06：复制、保存、导入导出往返一致；非法/缺失资源安全降级。
- THEME-07：高信息密度、自定义尺寸、不同分辨率和 Windows DPI 操作。

#### 应用 · [§6.16 APP](../../../docs/design/CODE_WORKSPACE_DESIGN.md#616-设置诊断与产品化app) · [M5 设置](../M5/context.md) / M6

- APP-01：非开发机安装运行，缺失依赖反馈可理解。
- APP-02：升级、重启、卸载、配置恢复有文档；不删业务仓库。
- APP-03：普通离线操作无主动联网，远程 Git 独立。
- APP-04：诊断能指出资源、卡住进程及未释放任务。

### 性能验收

依据 [§8 正式目标与测试条件](../../../docs/design/CODE_WORKSPACE_DESIGN.md#8-性能稳定性与数据安全)、[§10.2 PERF](../../../docs/design/CODE_WORKSPACE_DESIGN.md#性能验收编号)及[采集口径速查](../../memory.md#d-07-资源策略和正式性能目标)。从 M0 建基线，各阶段实测，M6 全量 release 复验。

- PERF-01：单普通项目日常工作集 ≤500 MB，记录启动、稳定值。
- PERF-02：三窗口总计 ≤1 GB，完整进程归属与去重。
- PERF-03：60 秒空闲全机 CPU 平均 ≤1%，无高频后台扫描。
- PERF-04：冷启动、普通文件打开、缓存标签切换达到原目标，或用户批准例外。
- PERF-05：≥20,000 提交虚拟滚动；资源、行为和截图证明非全量 DOM。
- PERF-06：Blame 缓存命中无重复 Git，按需 Diff 和搜索可取消。
- PERF-07：1,000 个文件事件后恢复正确状态，UI 保持响应。
- PERF-08：反复开关窗口及 4 小时混用无崩溃、无持续线性内存增长。

### 数据安全与稳定性验收

依据 [§8.3](../../../docs/design/CODE_WORKSPACE_DESIGN.md#83-可靠性及保护措施)和[§10.2 SAFE](../../../docs/design/CODE_WORKSPACE_DESIGN.md#数据安全与稳定性验收编号)；相关阶段纳入失败路径，最终统一复验。

- SAFE-01：原字节、BOM/EOL 与编码错误保护；关联 M1–M2 ENC。
- SAFE-02：外部改动、保存失败、占用及退出不能无声丢失脏内容；关联 M1 ED/WATCH。
- SAFE-03：危险 Git 明确确认、未选暂存保持、失败不假报；关联 M2/M4 CHG/ADV。
- SAFE-04：多窗/多仓库、路径/链接/权限异常不能误操作；关联 M1/M2 WS、FS、GIT。
- SAFE-05：主题包、Markdown 安全，损坏配置不阻止启动；关联 M5 THEME/ED 与 M6 APP。
- SAFE-06：不自动运行项目代码、无非必要联网、无敏感凭据日志；关联 M0 IPC 边界、M2 Git、M6 APP。

## 验证层级与证据入口

| 层级 | 应产出的实际证据 |
| --- | --- |
| Rust / 前端自动化 | Rust 单测覆盖路径、编码、解析、事件聚合、schema 和失效；Vitest 覆盖视图、快捷键、主题映射、Diff/Blame、拓扑 lane 和审阅标记。记录实际命令、环境、通过/失败/跳过及日志。 |
| 文件及 Git 集成 | 临时真实磁盘、Git CLI、ripgrep、watcher；正常目录/二进制/只读、混合编码与不可表示字节、基础/复杂仓库、Worktree/子模块、多父合并、锁和冲突。bare remote 至少两个 clone；危险清理、重置、强制及删除边界只测隔离仓库。 |
| Windows 桌面 E2E | release/安装环境真实窗口、标签、快捷键、写入与恢复、多窗口、Git、主题和依赖。结合自动化、人工脚本、实际观察/证据；不能运行就标待 Windows 实测。 |
| 性能与安全专项 | 压力仓库包含大文件、海量 ignored 文件和大量历史；批量事件、锁/权限/占用/认证等异常、配置/主题损坏、脏缓冲和恢复。保存完整进程树方法、原始数据和阈值判断。 |
| 用户实际使用 | 至少一套真实 Java/Vue 或等效项目完整流程，建议至少一个实际工作日；用户确认替代 IDEA 目标、效率、体验、稳定与限制。不能用自动化替代确认。 |

按 [§10.1 测试设计与数据集](../../../docs/design/CODE_WORKSPACE_DESIGN.md#101-测试设计)和 [§11.1 验收流程](../../../docs/design/CODE_WORKSPACE_DESIGN.md#111-验收流程)依序执行：发行环境/版本确认 → 自动化和真实集成 → 真实日常流程 → 异常与性能专项 → 用户确认。S0/S1 修复后重跑关联和核心回归；所有阶段按 [§12.3](../../../docs/design/CODE_WORKSPACE_DESIGN.md#123-每阶段交付报告模板)记录版本、完整 Git commit、环境、实际命令、测试与性能、缺陷及结论。最终报告逐 ID 写验证方式、环境、结果、证据、缺陷状态和必要审批，不以初始化索引充当报告。

[当前进度](progress.md) · [任务索引](../index.md) · [最终交付清单 §11.2](../../../docs/design/CODE_WORKSPACE_DESIGN.md#112-最终交付清单)。
