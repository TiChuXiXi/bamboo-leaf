# BambooLeaf · 桌面界面重构验收

## U0 · 改版前基线

基于 `fbb7862` 及工作树上已有的 BambooLeaf 命名、产品图标改动构建 Windows x64 release 0.2.0。基线可执行文件 SHA-256 为 `FF463181104736BED5C4181FD1E4D7DCDE782C9A7FAFA32D1A74120641E53C46`。应用以独立配置运行，测试数据由 `scripts/test-ui-redesign.mjs` 创建。

样本覆盖真实双父提交、线性提交、UTF-16LE BOM + CRLF、深目录与长文件名，以及同一个 Markdown 文件的已暂存和未暂存长行。长行 Diff 打开时保留历史面板。真实 Git 父节点和历史图可见的分叉均有记录。使用 CDP 调整 WebView viewport 并采集滚动量，尺寸是 CSS 像素。

| WebView viewport | 根横向溢出 | 根纵向溢出 |
| --- | ---: | ---: |
| 1920×1032 | 29105 | 15 |
| 1122×692 | 29903 | 15 |
| 880×786 | 30145 | 15 |
| 650×480 | 30375 | 15 |

复制主题后打开区域配色，650×480 时设置底部按钮落到纵坐标 1344，正文容器高 1272，内部滚动量为零。原 CSS 使用的 `.n-card__content` 与本项目 Naive UI 生成的 `.n-card-content` 不符。Diff 宿主在 880×786 时宽约 30758，Split 第二列随内容撑开，历史栏继承了失控的宽度。根滚动需要与布局最小尺寸、面板内滚动一起修复。

设置打开后一次完整进程树私有工作集采样为 236.9 MiB。该点用于追踪同场景变化，60 秒空闲 CPU 和重复资源采样在最终性能验证中完成。

- 构建：`scripts/project.ps1 build`。
- 复现：`runtime/node-v22.23.2-win-x64/node.exe scripts/test-ui-redesign.mjs runtime/artifacts/UI/before`。
- 原始数据与截图保存在 `runtime/artifacts/UI/before/`，使用的样本与配置位于系统临时目录。

## U1 · 根布局和 Windows 标题栏

Windows 11 版本 10.0.26200。四组 WebView 尺寸下，根横向与纵向溢出均为 0 CSS px。双栏 Diff 的长行可以在 CodeMirror 列内横向滚动。650×480 设置窗的正文可滚动 916 px，底部操作区在纵坐标 436 px，窗口范围内始终可见。

96 DPI 的实际测试窗口支持单层框架。Win32 探针读取到客户区顶部距离外窗 1 px，最小化、最大化、关闭和顶边缩放分别返回 HTMINBUTTON、HTMAXBUTTON、HTCLOSE、HTTOP。真实跨显示器拖动、两种高 DPI 的系统边框和悬停 Snap 菜单需要人工检查。 [U1 原始测量](../../runtime/artifacts/UI/u1-native/measurements.json)

## U2–U5 · 交互

- 左工具轨组织项目、变更、项目全文搜索和历史。文档标签、面包屑、文件操作菜单与编辑区状态均使用现有本地服务。文档、搜索、提交选择和审阅视图有各自的状态归属。
- 版本历史使用真实 refs、提交关系和提交详情。支持折叠、最大化、键盘调整和窄窗口区域切换。Blame 定位说明当前处于归因提交筛选，并可恢复完整历史。
- 暂存和工作区比较按真实基线打开。界面筛选不会改变待确认的暂存清单。高级 Git 从各自的入口打开专用面板。
- 设置沿用带修订号的保存协议和区域覆写。应用保留设置界面，保存关闭设置。最近项目使用真实时间戳和最近观察到的分支，置顶记录保存在应用数据。

四个场景使用真实 release 截图记录。 [D01 工作台](../../runtime/artifacts/UI/final/D01-workbench.png) · [D02 变更与 Diff](../../runtime/artifacts/UI/final/D02-diff.png) · [D03 设置](../../runtime/artifacts/UI/final/D03-settings.png) · [D04 欢迎页](../../runtime/artifacts/UI/final/D04-welcome.png)

## U6 · Windows release 回归

桌面界面重构验收使用 BambooLeaf 0.2.0，构建的 SHA-256 为 `FD55EF7C9033433488BB729E406E45CBE6F292832F1839652779A4932B8943AD`。实机使用 Windows 11 26200 和 WebView2 135.0.3179.73。

- `scripts/project.ps1 check`、`test`、`build` 通过，5 项前端测试和 11 项 Rust 测试通过。
- 桌面专项使用 `scripts/test-ui-redesign.mjs runtime/artifacts/UI/final --verify --workflow`。验证最大化与恢复、未保存关闭确认、UTF-16LE/BOM/CRLF 保存、合并历史、Blame 归因与返回、历史及侧栏拖动、两种比较基线、Diff 标签快速切换和模式恢复、提交、设置应用、最近项目置顶、无项目诊断，以及浅色、深色和暖色。
- M1～M5 桌面回归均通过。M1 验证 GBK、文件监听、ripgrep、会话与异常恢复。M2 验证真实暂存、提交、推送及外部 index 更新。M3 验证重命名、三种作者归因、双父提交，以及 20,050 条提交中的分页和跳转，采样最多 7 个列表行 DOM。M4 验证三方冲突、按块暂存、Stash、标签、远程和取消。M5 验证审阅失效、单独暂存、主题与半透明壁纸、撤销、多窗口隔离及进程退出。
- 最终构建在 1920×1032、1122×692、880×786 和 650×480 的 WebView viewport 中均无根滚动。880×786 另测 WebView 1.25 和 1.5 缩放。这两组属于模拟 DPI。

### 同场景资源

改版前后均以独立配置和同样脚本创建 Git 样本，打开同一个长行 Diff、展开版本历史并遍历四组窗口尺寸。采集应用与可归属 WebView2 的私有工作集，以及约 64～65 秒空闲阶段的全机 CPU 占比。

| Release | 起点私有工作集 | 结束私有工作集 | 空闲 CPU |
| --- | ---: | ---: | ---: |
| 改版前 | 196.0 MiB | 188.8 MiB | 0.057% |
| 改版后 | 220.9 MiB | 166.0 MiB | 0.071% |

这一对采样中，改版初始读数上升，结束读数下降，CPU 接近原值。M3 多窗口回归采样为约 534 MiB。资源记录只覆盖对应窗口和操作，长时运行沿用 M6 独立验收。 [改版前原始数据](../../runtime/artifacts/UI/before-matched/measurements.json) · [改版后原始数据](../../runtime/artifacts/UI/after-idle/measurements.json)

### UI-01～UI-18 对照

| 验收项 | 证据与尚待确认 |
| --- | --- |
| UI-01 根滚动 | 四组尺寸横纵溢出均为零，长行在两列内部滚动。 |
| UI-02 尺寸与 DPI | 四组尺寸及 WebView 125%/150% 通过。真实 Windows 125%/150% 与跨屏 DPI 待现场检查。 |
| UI-03 面板与窗口 | 自动验证侧栏和历史分隔条拖动，历史展开、收起、最大化和恢复，以及 Windows 最大化、还原和关闭保护。Windows Snap 悬停列表、触控拖动和系统键盘组合待现场检查。 |
| UI-04 欢迎与最近项目 | 真实项目、置顶、打开时间、分支和恢复均验证。失效路径重新定位的原生选择流程待现场检查。 |
| UI-05 操作归属 | 顶栏、工具轨、编辑更多菜单和 Git 专用入口可操作。 |
| UI-06 项目与编辑 | 项目树、长名省略、文件标签、面包屑、局部滚动、原编码保存和分屏已有证据。 |
| UI-07 Blame | 三位真实作者、行尾定位、回到完整历史、文件历史和只读快照通过。 |
| UI-08 版本历史 | 分支、合并父提交、真实拓扑、标签刷新和 20,050 提交仓库测试通过。 |
| UI-09 变更语义 | 两个比较层、完整暂存清单确认、审阅失效和单独暂存均通过。 |
| UI-10 Diff | 双栏、统一、局部滚动、差异版本身份、快速切换后的模式恢复、历史父提交和按块暂存均通过。 |
| UI-11 Git 专用入口 | 分支、Stash 和远程入口接入真实 Git，M4 操作及危险确认保留。 |
| UI-12 设置 | 650×480 正文滚动约 916 px，操作栏底部位于 436 px，无项目诊断展示友好提示。 |
| UI-13 主题 | 浅色、深色、暖色、自定义区域和半透明壁纸已验证。 |
| UI-14 状态 | 编辑撤销、会话恢复、主题和多窗口隔离已有 M1/M5 运行证据。 |
| UI-15 真实工作流 | 专项与 M1～M5 使用真实隔离 Git 仓库，覆盖所要求的编辑、监听、Diff、审阅、暂存、提交、历史及 Blame。 |
| UI-16 轻量资源 | 同场景 release 及多窗口进程树已采样，见上表。 |
| UI-17 真实数据 | 正式 BL 标识、真实版本、真实比较和记录均来自实际应用。 |
| UI-18 视觉验收 | 对照四张稿检查了实际截图中的面板层级和控件可达性，等待用户使用确认。 |

M6 继续按原验收记录处理长时运行及 Windows 安装升级，Windows 10 实机也待补测。

## 2026-12-04 按 D01–D04 校正视觉

用户指出首版的结构和视觉与四张概念稿差距过大。以同尺寸 Windows release 截图逐张复核原稿，用真实 Git 样本展示正常使用中的密度和状态。长行与窄窗口测试仍单独保留。

- D01。重新对齐工具轨、搜索框、项目树、标签和 Breadcrumb。版本历史标题、视图切换和筛选在同一工具栏，真实分支、拓扑与提交详情从左到右排列。新布局首次使用侧栏 320 px、历史 40%，已登记的尺寸优先恢复。 [原稿](../design/BambooLeaf-UI-Redesign/design/01-workbench.png)
- D02。变更侧栏包含仓库筛选、可收起的真实分组和底部提交区。Diff 的工具、比较基线、双栏或统一模式和版本身份各有位置。审阅状态跟随实际记录，历史重命名保留新旧文件路径。 [原稿](../design/BambooLeaf-UI-Redesign/design/02-changes-diff.png)
- D03。设置保留在当前窗口。分类、编辑正文和实时预览独立，主题用真实预设色，示例工作台用当前主题变量，底栏独立可达。 [原稿](../design/BambooLeaf-UI-Redesign/design/03-appearance-settings.png)
- D04。产品区和最近项目区独立，使用正式 BL 图标、真实版本、真实打开时间、已知分支和置顶状态。 [原稿](../design/BambooLeaf-UI-Redesign/design/04-welcome.png)

在 Windows release 的 WebView2 135.0.3179.73 上采集。D01～D03 采用 1672×941，D04 采用 1586×992。设计稿同尺寸截图包含真实 Git 历史、工作区 Diff 和当前项目记录。 [D01 工作台](../../runtime/artifacts/UI/D01-D04/D01-workbench.png) · [D02 变更与 Diff](../../runtime/artifacts/UI/D01-D04/D02-diff.png) · [D03 设置](../../runtime/artifacts/UI/D01-D04/D03-settings.png) · [D04 欢迎页](../../runtime/artifacts/UI/D01-D04/D04-welcome.png) · [审阅状态](../../runtime/artifacts/UI/D01-D04/review.png)

1920×1032、1122×692、880×786、650×480 及 880×786 模拟 125%/150% 的根页面横纵溢出均为 0 CSS px。650×480 的设置正文有 917 CSS px 可滚动，末项可达，底部操作栏位于视口内的 y=454。 [原始尺寸与进程采样](../../runtime/artifacts/UI/D01-D04/measurements.json)

`scripts/project.ps1 check`、`test` 和 `build` 均通过，前端 5 项、Rust 11 项。release 专项验证了窗口最大化及还原、未保存关闭确认、侧栏和历史尺寸恢复、真实暂存提交、审阅、设置应用与保存及最近项目置顶。 M2–M5 桌面回归通过。M3 以真实的 20,050 提交和 5,000 个跟踪文件验证三窗口隔离及历史分页，跳到第 20,000 条后仅渲染 8 行。

概念稿中的代码缩略图和欢迎页竹叶装饰仍有差异。安装升级、长期运行、跨屏 DPI 和 Windows Snap 悬停沿用 M6 现场验收。

## 字体、图标与视觉密度细化

- D01。浅色预设提高正文、次要文字和语法的对比，标题、标签和工具轨使用分层字重。文件导航共用文件类型符号，Java、Vue、TypeScript、配置、文档与图片各有形状或颜色。源码、测试、资源、配置和普通文件夹按目录用途区分。历史停靠在编辑区下方时保留全高侧栏。
- D02。Diff 顶部强化比较模式和差异操作，审阅进度按真实文件数绘制，变更清单和提交栏增加可扫描的分组层级。代码缩略图采样实际编辑文档或 Diff 目标侧，Diff 颜色取自真实差异块，窄面板自动收起。
- D03。预览增加工具轨、分支、文件图标、多个标签和历史轨迹，继续消费当前主题和区域覆写。
- D04。品牌区加竹叶纹样和独立外观入口，最近项目以可辨识的首字标识显示真实数据。

视觉细化轮次曾用独立目标避开 Windows 的运行文件锁。目录清理后，后续开发构建统一使用标准 release。 [当前本机 release](../../runtime/cargo-target/release/BambooLeaf.exe)

Windows release 同尺寸截图经复核。D01 测得全高项目树与状态栏对齐，文件和目录图标各自可辨，Java 文件在树及活动标签中使用一致的标识。D02 验证实际代码与 Diff 缩略图绘制，880 px 窄窗口回收缩略图。D04 复核纹样裁切和真实项目分支、置顶。 [D01 工作台](../../runtime/artifacts/UI/visual-polish-final/D01-workbench.png) · [D02 变更与 Diff](../../runtime/artifacts/UI/visual-polish-final/D02-diff.png) · [D03 设置](../../runtime/artifacts/UI/visual-polish-final/D03-settings.png) · [D04 欢迎页](../../runtime/artifacts/UI/visual-polish-final/D04-welcome.png)

Vue 类型及 Rust 检查、5 项前端与 11 项 Rust 单测、独立 release 构建通过。M2、M3、M5 桌面回归通过。四组窗口尺寸及 880×786 的 WebView 125%/150% 模拟缩放根横纵溢出均为 0 CSS px。 [原始测量](../../runtime/artifacts/UI/visual-polish-final/measurements.json)

## 项目树点击展开与标准构建目录

旧 release 能选中文件夹，但点击名称不会加载子项。启用整行展开后，连续从父目录点进子目录还会遇到展开动画的点击保护。关闭动画后，用真实的两级目录复核了点名称加载、点图标收起、点箭头恢复和再次点名称收起，期间没有打开文档。 [Windows 回归用例](../../scripts/test-ui-redesign.mjs)

标准 release 目录中的应用为 [BambooLeaf.exe](../../runtime/cargo-target/release/BambooLeaf.exe)。重复目标、旧可执行文件、旧符号与安装包及生成的 WebView2 缓存移出 `runtime`，保留截图、测量和日志。历史安装与性能夹具按 README 指定外置路径使用。

## 2026-12-04 高频交互细化

- Ctrl+PageUp 和 Ctrl+PageDown 在当前文档或比较标签栏内切换。Ctrl+W 关闭可见内容，保留文档关闭确认。比较或预览占据编辑区时，Ctrl+S 不会写入背后的文档。
- Diff 在首次定位前显示实际差异数，定位后显示当前位置。首尾处禁用对应方向按钮。
- 窄窗设置切换分类或选择返回时会离开预览，保留当前设置草稿。
- 欢迎页按真实项目路径保存选中状态。置顶重排保持选中项目，项目搜索内的方向键移动选中项并保留输入焦点。

Vue 类型检查、5 项前端与 11 项 Rust 测试通过。Windows release 专项验证标签切换及关闭、差异边界、窄窗分类返回、置顶后的选择及搜索焦点。四种窗口尺寸与 125%/150% WebView 模拟缩放下，根横纵溢出均为 0 CSS px。 [Windows 截图与测量](../../runtime/artifacts/UI/interaction-details-final/)

标准路径解锁后，已将通过 Windows 回归的同一二进制放回 `runtime/cargo-target/release/BambooLeaf.exe`，核对 SHA-256 一致，并清理 C 盘预览副本。

## 2026-12-04 欢迎页布局与右键菜单

欢迎页和设置统一使用 BambooLeaf。顶栏应用操作和窗口按钮共用视觉中心线；欢迎页首行与分割线留出间距。窗口变化调整布局和留白，文字和内容图标可通过界面缩放调整。WebView 默认上下文菜单由窗口入口取消，项目自己的菜单继续响应。

Windows release 在 1120×770、1586×992、650×480 和 550×480 的 WebView 尺寸通过对比。五个右上角图标中心纵坐标均为 23.5 CSS px，最近项目首行与列表顶边相隔 13 CSS px，文字与图标尺寸一致，根横纵溢出均为 0 CSS px。已验证空白区和设置的默认菜单被抑制、实际右键可打开最近项目菜单、置顶保留原选择。类型检查、5 项前端测试、11 项 Rust 测试、标准 release 构建及 Windows 专项回归通过。 [欢迎页截图](../../runtime/artifacts/UI/welcome-layout/D04-welcome.png) · [布局测量](../../runtime/artifacts/UI/welcome-layout/welcome-layout.json)

用户补交的左栏背景原图已作为应用资源接入，居中铺满面板，仅在深色主题加主题色蒙层。Windows release 通过资源解码、背景布局、深色切换和四组欢迎页尺寸检查。类型检查、5 项前端测试、11 项 Rust 测试和标准构建均通过。 [浅色欢迎页](../../runtime/artifacts/UI/welcome-background/D04-welcome.png) · [深色欢迎页](../../runtime/artifacts/UI/welcome-background/D04-welcome-dark.png)

最近项目搜索框使用 Naive UI 的 42 px 组件高度，替换仅加高外框的样式。Windows release 在 1120×770、1586×992、650×480 和 550×480 下测得外框、输入行、占位文字和搜索图标的中心差均为 0 CSS px。 [布局测量](../../runtime/artifacts/UI/welcome-background/welcome-layout.json)

## 2026-12-05 界面拖动与文本选择

旧版在设置的实时预览拖动时会选中多行示例文字。新版默认关闭桌面界面文字的浏览器选择。源码、输入框、Markdown 正文和提交详情等可复制内容保留文本选择。

Windows WebView2 用真实鼠标事件验证设置预览、取色器和文件树的拖动。取色器拖动仍更新实时预览，HEX 值仍可选中。真实文件的源码选区与 Git 行尾记录的 Alt 点击专项复验通过。类型检查、7 项前端测试和 11 项 Rust 测试通过。标准目录可执行文件修改时间为北京时间 16:30:08。

[旧版复现](../../runtime/artifacts/UI/interface-selection/native-selection-baseline.png) · [取色器拖动](../../runtime/artifacts/UI/interface-selection/palette-drag.png) · [源码选区](../../runtime/artifacts/UI/interface-selection/source-selection.png) · [桌面复验脚本](../../scripts/test-ui-redesign.mjs)

## 2026-12-05 主题应用范围回显

隔离配置中将自定义主题保存为全局默认后，旧版确实写入了全局主题，重新打开设置时范围却显示为「当前项目」。新版根据项目是否实际保存了专用主题，决定首次显示的应用范围。项目覆盖与全局使用同一个主题时，同样保留项目范围。

标准 Windows release 在两个隔离项目中通过验证。全局设置保存后重新打开设置和重启应用，都显示「全局默认」。独立设置项目主题后，重启仍显示「当前项目」，另一个项目继续使用全局主题。类型检查、7 项前端测试、11 项 Rust 测试及 M5 完整桌面回归通过。可执行文件修改时间为北京时间 16:37:16。

[旧版复现](../../runtime/artifacts/UI/theme-scope/scope-baseline.png) · [全局范围回显](../../runtime/artifacts/UI/theme-scope/global-reopened.png) · [项目范围回显](../../runtime/artifacts/UI/theme-scope/project-reopened.png) · [第二个项目继承全局](../../runtime/artifacts/UI/theme-scope/sibling-global.png) · [桌面复验脚本](../../scripts/test-m5-desktop.mjs)

## 2026-12-05 编辑器行号与折叠箭头

行号保留右对齐，宽度按位数扩展。折叠箭头居中放置，独立列宽至少 22 CSS px，并随编辑器字号增大。

旧版在隔离 Git 仓库中测得折叠列宽约 9.8 CSS px。新版 Windows release 打开真实 TypeScript 文件，点击箭头列边缘可折叠及展开函数。第 1004 行的行号与箭头均完整可见。代码地图与双栏 Diff 专项回归通过，类型检查、7 项前端测试和 11 项 Rust 测试通过。原构建目录的可执行文件修改时间为北京时间 16:44:50。

[旧版对比](../../runtime/artifacts/UI/editor-gutter/gutter-baseline.png) · [新版局部](../../runtime/artifacts/UI/editor-gutter/gutter-detail.png) · [折叠状态](../../runtime/artifacts/UI/editor-gutter/gutter-folded.png) · [四位行号](../../runtime/artifacts/UI/editor-gutter/gutter-four-digits.png) · [桌面复验脚本](../../scripts/test-ui-redesign.mjs)

## 2026-12-05 折叠箭头旋转

展开和折叠共用同一枚等宽等高的箭头图形。图形保持在行首视觉行的中心，随 CodeMirror 的真实折叠状态旋转 90°，过渡时长为 160 ms。系统减少动态效果开启时直接切换方向。

标准 Windows release 在真实 TypeScript 文件中复测折叠列边缘点击、相同中心和尺寸、展开及折叠的中间角度、减少动态效果，以及第 1004 行的完整行号。代码地图、双栏 Diff、类型检查、7 项前端测试和 11 项 Rust 测试通过。原构建目录的可执行文件修改时间为北京时间 16:52:30。

[展开](../../runtime/artifacts/UI/editor-fold-animation/gutter-detail.png) · [折叠](../../runtime/artifacts/UI/editor-fold-animation/gutter-detail-folded.png) · [动画角度实测](../../runtime/artifacts/UI/editor-fold-animation/fold-motion.json) · [旧字符箭头](../../runtime/artifacts/UI/editor-fold-animation/gutter-symbol-baseline.png)

## 2026-12-08 主题设置最小化与界面标识

设置弹窗移除示例预览区，修改即时反映到真实工作台。最小化保留草稿和分类，未保存时在设置入口显示提示点。关闭设置或窗口可选择保存、丢弃或返回。工作台、欢迎页和设置清理产品名称字样，顶栏左侧保留蜂鸟。

Windows WebView2 隔离配置中通过设置专项，覆盖 650×480 布局、欢迎页图标、未保存预览、最小化恢复、正常退出的保存和丢弃、并发版本冲突以及强制结束后恢复已保存主题。取色与文本选择专项、M5 全局及项目主题范围回归通过。 `scripts/project.ps1 check` 与 `scripts/project.ps1 test` 通过，共 8 项前端测试、11 项 Rust 测试。

首次构建在更新标准入口时因在用窗口锁定返回 Windows 错误 5。构建目录内的 Release 链接产物先通过专项。经用户许可正常关闭在用窗口后，`scripts/project.ps1 build` 成功更新 `runtime/cargo-target/release/BambooLeaf.exe`，从该路径复测通过。完整 UI 工作流在旧版及本轮都于设置步骤前中断。带 `--workflow` 的运行报 `Unterminated template`，单独 `--verify` 的运行等待并排 Diff 超时。

[验证记录](../../runtime/artifacts/UI/settings-lifecycle/verification.log) · [窄窗设置](../../runtime/artifacts/UI/settings-lifecycle/settings-narrow.png) · [最小化提示点](../../runtime/artifacts/UI/settings-lifecycle/settings-minimized-dirty.png) · [退出确认](../../runtime/artifacts/UI/settings-lifecycle/settings-exit-confirmation.png) · [欢迎页](../../runtime/artifacts/UI/settings-lifecycle/welcome-hummingbird.png)

## 2026-12-08 Windows 10 单层顶栏

Windows 10 的欢迎窗口和项目窗口在显示前关闭原生装饰并移除 `WS_CAPTION`，窗口样式更新时继续过滤该标记。现有工作台按钮接收点击。Windows 11 延续集成窗口框架。

在 Windows 11 26300、96 DPI 下强制启用 Windows 10 分支进行桌面验证。欢迎窗口与项目窗口的客户区均距外框顶部 1 px，三个窗口按钮中心的 Win32 命中值均为 `HTCLIENT`。通过指针点击验证最大化、还原和关闭，并确认还原后系统标题栏样式仍不存在。恢复按系统版本选择后，`scripts/project.ps1 check` 与标准 Release 构建通过，Windows 11 的三枚原生按钮命中值为 8、9、20，设置退出专项通过。Windows 10 实机与不同 DPI 尚待验证。

[兼容分支项目窗口](../../runtime/artifacts/UI/caption-client/project-caption.png) · [兼容分支欢迎窗口](../../runtime/artifacts/UI/caption-client/welcome-caption.png) · [Windows 11 复验](../../runtime/artifacts/UI/caption-native/project-caption.png)
