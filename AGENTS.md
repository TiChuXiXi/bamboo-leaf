# BambooLeaf 项目协作规范

本规范适用于本仓库的需求讨论、项目记忆、代码、测试、文档和交接。当前技术栈已确认但尚未落地；以下编码规范是正式开发开始后可直接采用的项目默认约定。实际版本与索引见 [CONTEXT.md](CONTEXT.md)。

## 1. 接手、授权与范围

- 开始会话先看[任务索引](.project-memory/tasks/index.md)，按阶段或模块找当前任务，只读该任务的上下文、进度及相关[长期决定](.project-memory/memory.md)和[已验证教训](LESSONS.md)。核对实际目录、Git 状态、依赖和运行证据，不能以旧记录替代现实。
- [V1.0 设计基线](docs/design/CODE_WORKSPACE_DESIGN.md)是产品、架构、UI、性能和验收的首要依据。首次正式实施完整核对；后续按任务读取相关设计章节和跨模块边界，按[设计 §12.1](docs/design/CODE_WORKSPACE_DESIGN.md#121-开工规则)核对当前阶段、遗留问题与已有 ADR。Windows 开发工具、实际构建与测试命令见 [README](README.md)，执行结果由各阶段报告记录。
- 以最新用户授权界定本轮范围。需求已确认不等于获准实施；从最早未完成阶段按 M0→M6 交付。范围、技术栈、验收门槛的重大变化或例外由用户确认，记录原因、替代关系和影响。不得用假数据、静态界面、Mock 或无效按钮宣称正式能力。
- 面向个人 Windows 代码审阅和 Git 工作流：保留熟悉的操作方式，不复制专有视觉；数据正确性、流畅度优先。非 Git 目录独立可用。V1.0 不做编译/运行/调试、语言服务器及全量语义索引、账号、云、遥测、额外服务或常驻进程；见[设计 §2](docs/design/CODE_WORKSPACE_DESIGN.md#2-产品边界原则与优先级)。

## 2. 通用编码规范

- **注释为必需。** 所有生成的代码都要有顶层概述，说明整体目的和关键逻辑；解释非显而易见的步骤、复杂表达式和边界处理。函数/方法的注释说明参数、返回值和副作用（无则注明）；简单代码也至少有一句顶部注释。不要输出无注释的代码。
- **区分代码字符集与用户文档字节。** 新增源码、工程配置和文档默认 UTF-8；维护现有文件时保留原编码及换行，除非显式授权修改。产品对用户文件遵守原编码、BOM、EOL、版本校验与显式转换规则。
- **边界先于交互效果。** 持久化及写入路径验证作用域和失败/取消语义，防止破坏既存数据。错误携带可区分类型和可理解信息；日志、样本和项目记忆均不存账号、令牌、密钥或私密正文。

## 3. 技术栈与模块编码规范

### 3.1 Tauri 2 / WebView2 / NSIS：窗口、IPC 与 Windows 发行

- 每个规范化项目根对应一个窗口会话；前端只传符合契约的项目、仓库、路径、请求和版本等字段，Rust 验证窗口/工作区归属及范围。不给 WebView 任意 Shell、文件系统或资源访问入口；项目内容不能执行脚本。
- 单窗口关闭释放归属资源且不取消其他窗口仍依赖的共享任务；末窗正常退出，不默认常驻。验收以实际多窗口事件隔离、关闭退出和 release 完整进程树检查为准。
- NSIS 发行验证 WebView2、Git、ripgrep 缺失处理、安装/升级/卸载及迁移；卸载不能删除业务仓库。参见[设计 §4](docs/design/CODE_WORKSPACE_DESIGN.md#4-总体架构与工程结构)、[§6.16](docs/design/CODE_WORKSPACE_DESIGN.md#616-设置诊断与产品化app)。

### 3.2 Rust / notify / encoding_rs + chardetng / JSON：本地服务

- IPC、业务编排与本机 I/O 分工。磁盘、异步进程及大解析走有界、可取消的任务；按作用域和请求版本丢弃过期结果。审查任务结束和取消两条路径上的句柄、订阅、计时器、缓存及临时文件释放。
- 路径校验覆盖真实目标、联接/符号链接、Windows 大小写、Unicode 与路径越界。保存以读取版本核对磁盘，失败保留脏内容，同目录临时文件安全替换。严格区分重新解码与转换保存，禁止无声更改 BOM/EOL 或有损转换；用真实字节、失败及竞争场景测试。
- notify 负责事件来源；聚合、去重、过期检查与有界重核对由应用负责，不按事件启动等量 Git 进程或高频全盘扫描。版本化 JSON 存应用用户数据目录，验证 schema、迁移与安全替换，损坏保留原件并回退；无理由不引入数据库。参见[设计 §6.4](docs/design/CODE_WORKSPACE_DESIGN.md#64-文本编码bom-与换行enc)、[§6.6](docs/design/CODE_WORKSPACE_DESIGN.md#66-文件监听与外部-agent-协作watch)、[§7](docs/design/CODE_WORKSPACE_DESIGN.md#7-本地数据接口与状态模型)、[§8](docs/design/CODE_WORKSPACE_DESIGN.md#8-性能稳定性与数据安全)。

### 3.3 Vue 3 / TypeScript / Pinia / Vite / pnpm：前端工程与状态

- 视图负责展示与交互；模块收拢业务协调，IPC 类型集中维护。默认使用严格类型，按标识校验异步载荷；不要用无约束类型断言掩盖错误。Git 与磁盘状态以 Rust/工具观察为准，前端不得猜测写入成功。
- Pinia 按窗口或功能拆分并保存轻量状态；完整文件、历史或搜索流不得无限塞进全局 Store。可从窗口隔离、视图切换、取消后状态和销毁时的订阅清理核查。
- Vite 管理开发与前端构建，统一 pnpm 和锁文件；CSS/样式、类型检查和测试纳入 M0 可复现流程。性能只用 release 构建，不用开发服务器结果充数。参见[设计 §3](docs/design/CODE_WORKSPACE_DESIGN.md#3-确定的技术选型)、[§4.1](docs/design/CODE_WORKSPACE_DESIGN.md#41-整体架构)、[§8.1](docs/design/CODE_WORKSPACE_DESIGN.md#81-基准环境与性能目标)。

### 3.4 Naive UI / Split / Lucide / ThemeManager + Design Tokens：通用界面

- 通用控件用 Naive UI，面板分割优先 Naive UI Split，功能图标用 Lucide。不引入第二套完整 UI 库，不用未样式化的原生控件替代成熟组件；技术性 HTML、编辑器容器及 Canvas 不受此限。
- 组件使用语义 Tokens，Naive UI、CSS、CodeMirror 和 Canvas 通过适配层取值；不把第三方内部字段写成用户主题，也不在业务组件硬编码主题颜色、字体或密度。主题预览不能重建文档或改变 Git/项目状态；背景独立渲染，不降低文字图标不透明度。
- 审查使用紧凑桌面布局、图标/文字与颜色共同提示、键盘/浮层/DPI、浅/深/暖色与半透明覆盖，默认不启用昂贵特效。参见[设计 §5](docs/design/CODE_WORKSPACE_DESIGN.md#5-工作台-ui-与交互规范)、[§6.15](docs/design/CODE_WORKSPACE_DESIGN.md#615-thememanager-主题外观与布局theme)。

### 3.5 CodeMirror 6 / @codemirror/merge / Canvas：编辑、差异与图形

- 仅活动标签/分屏需要实际编辑视图，闲置标签保留受控状态或恢复数据。切换主题、面板、标签不得丢撤销、选区、光标或脏缓冲；语言包按需加载，大文件/大 Diff 有明确降级。
- Merge 只负责可视交互，Git 版本语义及字节由本地服务提供；历史默认只读。Git 历史按真实完整对象 ID 和父节点排序、分页；虚拟列表对接后端分页，Canvas 只绘制可见行和必要边界，验证没有假连线或全量 DOM。
- 测试分屏/主题切换、混合编码、高 DPI、切换时旧响应及超大历史。参见[设计 §6.3](docs/design/CODE_WORKSPACE_DESIGN.md#63-代码编辑与文档生命周期ed)、[§6.9](docs/design/CODE_WORKSPACE_DESIGN.md#69-diff-文件差异对比diff)、[§6.11](docs/design/CODE_WORKSPACE_DESIGN.md#611-git-历史与提交拓扑log)。

### 3.6 Git for Windows CLI / ripgrep：本地工具与任务

- 使用独立参数、受控工作目录和机器输出，不拼接 Shell，不按空格切文件名；解析保留完整对象 ID、工作树与共享 Git 目录标识。Git 读有界、写按 Worktree 串行、共享 refs 共同协调；尊重外部 Git 锁和真实结果，不删锁、不伪造成功。
- Git 写前核对状态、暂存内容和目标，危险操作展示影响并确认。认证走系统 Git，脱敏日志；用户打开仓库不自动执行项目代码。部分成功（如 commit 成功、push 失败）分开报告。
- ripgrep 全文检索使用机器输出、可取消流及结果上限；文件名模糊索引由本地服务有限枚举和增量维护。匹配坐标验证中文、多字节、旧编码及过期结果；不可用时明确降级。参见[设计 §6.5](docs/design/CODE_WORKSPACE_DESIGN.md#65-搜索与快速导航srch)、[§6.7](docs/design/CODE_WORKSPACE_DESIGN.md#67-git-基础设施与仓库服务git)、[§6.8](docs/design/CODE_WORKSPACE_DESIGN.md#68-git-工作区暂存区与提交chg)。

## 4. 文件操作与真实代码发现

- 文件操作优先使用已配置的 filesystem MCP：按需用读写、精确编辑、列举、搜索、移动、元数据和批读工具。仅在工具未配置、未连接、不支持或有不可恢复的非权限错误时，才对失败部分用系统命令；MCP 拒绝路径权限时应请求把它加入授权目录，不得绕过。递归删除须确认。
- 代码发现优先用 codebase-memory-mcp：用 `search_graph` 找符号、`trace_path` 核查调用关系、`get_code_snippet` 阅读精确入口、`query_graph` 做复杂查询、`get_architecture` 看概览。字符串、配置或非代码检索，或图谱不足时退回对应文件查找。首批真实源码出现后用 `index_repository` 建立索引，后续新增、移动、删除、重构时更新图谱和模块入口；没有源码不建虚构图谱。

## 5. 记录、验证与接续

- Windows 构建统一使用 `scripts/project.ps1 build`，输出到 `runtime/cargo-target`。如果运行中的 BambooLeaf 锁住程序文件，先处理占用，再使用同一目录构建。截图和验收日志写入 `runtime/artifacts`。
- 每阶段验收完成后，检查暂存范围与差异，再独立提交该阶段的源码、锁文件和记录。构建产物、本机依赖和缓存保持忽略。任务记录与源代码一并审查，下一阶段以已提交基线继续。

- 会话开始核对意图、阶段与原验收 ID；工作中遇到确认的取舍、范围变化、验证证据、重要失败或阻塞，就地更新。跨任务稳定决定进 [memory.md](.project-memory/memory.md)，模块与实际入口进 [CONTEXT.md](CONTEXT.md)，任务意图/取舍进本任务 context，事实/测试/缺陷/下一步进 progress，可复用且经验证的教训进 [LESSONS.md](LESSONS.md)。移动或结束任务时同步索引。
- 代码、自动测试、现场验证、用户确认是不同状态。按[验收索引](.project-memory/tasks/M6/context.md#验收编号索引)和[设计 §12.3](docs/design/CODE_WORKSPACE_DESIGN.md#123-每阶段交付报告模板)报告命令、环境、结果、日志、性能和实际限制；每阶段检查资源，并用隔离仓库验证破坏性 Git 操作。不可用工具或未运行项必须明示。
- 交接从索引走到本任务、基线和证据；不保存重复设计、对话流水、推测或敏感信息。经确认的长期变更同步设计、阶段、验收引用及规范，保留原决定的可追溯理由。
