# M6 · Windows 产品化、性能优化及最终验收 · 进度

## 当前状态与范围

从 M5 提交 `81aee26` 接续 M6。用户要求继续使用 0.x.x 版本号，并授权先提交和发布 0.2.0 候选版，公开完整 Git 历史及项目记忆。候选版发布与阶段最终验收是两个里程碑。

## 实际改动与验证

NSIS 按当前用户安装，随包提供 WebView2 Evergreen 离线安装程序及 ripgrep 15.2.0，保留原应用标识及 v1 配置兼容。启动时独立取得已绑定项目根，让文件树先于 Git 探测可用。

0.2.0 已构建。首次安装和卸载、无 Git 下的离线搜索、原字节保存、Windows 路径和 Git Worktree 边界通过。类型检查、5 项前端和 11 项 Rust 测试通过。已有冷启动和短响应采样，四小时测试持续进行。静默原位升级的 NSIS 错误仍待查明。

[候选版验收报告](../../../docs/acceptance/M6.md)记录包大小、SHA-256、已知问题及证据。对照[原始验收索引](context.md#验收编号索引)接续发行回归和用户实际使用确认。

## 2026-12-04 Windows 产品图标

按用户指定图片接入[产品 ICO](../../../src-tauri/icons/icon.ico)与[蜂鸟标题栏 PNG](../../../src-tauri/icons/window-icon.png)。Windows release 实测覆盖欢迎窗口和两个项目窗口。通过 `WM_GETICON` 核对小图标为蜂鸟、任务切换大图标为 BL 组合图，并从程序 EXE 提取核对产品图标。Vue 类型检查、5 项前端测试、Rust 格式检查和 11 项 Rust 测试通过。

`powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 bundle` 完成 Windows x64 NSIS 打包。已从新安装包 EXE 提取核对产品图标，并确认生成的 NSIS 脚本为卸载程序引用同一 ICO。本机产物为 304,459,624 字节，已归档在运行目录之外。GitHub 候选版未替换。

## 2026-12-04 产品命名

用户确认全称 **BambooLeaf**、简称 **BL**。应用启动窗口、项目窗口和欢迎页已统一使用全称，桌面用例同步标题匹配。`scripts/project.ps1 check` 通过 Vue 类型、Rust 格式和 Rust 编译检查，桌面脚本通过 PowerShell 语法解析。按用户要求，本次不打包，运行态与升级验证留待下一次发版。

当前开发版统一为 BambooLeaf，简称 BL。已构建 `BambooLeaf.exe`，Windows 文件属性中的产品名称、文件说明及运行时项目窗口的标题均核对为 BambooLeaf。NSIS 打包命令使用安装兼容配置保留旧版登记键。正式切换安装器名称时仍需复验原位升级、自定义安装目录、快捷方式及用户数据恢复。

## 2026-12-04 桌面界面重构

用户确认 [U0–U6 设计](../../../docs/design/BambooLeaf-UI-Redesign/BAMBOOLEAF_UI_REDESIGN.md)，使用单层应用顶栏和窗口内设置中心。U0 已从包含命名和图标的工作树构建 release，并用真实隔离 Git 仓库复现根滚动与设置裁切。验收与未通过项见 [UI 重构报告](../../../docs/acceptance/UI_REDESIGN.md)。

工作台、Git 历史、变更与 Diff、欢迎页及设置中心已接入 release。M1～M5 桌面回归通过。U6 将 Windows 10、实机高 DPI、跨屏与 Snap 悬停留为现场验收项，WebView 尺寸与模拟缩放的结果由 UI 报告跟踪。

用户对首版视觉提出异议后，按 D01–D04 校正顶栏和工具轨、编辑与比较标签、历史三栏、变更和提交侧栏、设置中心及欢迎页。对照说明及新 release 的验证证据见 [UI 重构报告](../../../docs/acceptance/UI_REDESIGN.md#2026-12-04-按-d01d04-校正视觉)。

进一步按原稿校正字体层次、文件及目录图标、项目树高度、代码缩略图和欢迎页纹样。新版通过独立 release 路径交付，复核记录见 [视觉细化](../../../docs/acceptance/UI_REDESIGN.md#字体图标与视觉密度细化)。

## 2026-12-04 项目树与构建目录整理

项目树开启整行展开，取消会阻断紧接着点击下一级的展开动画。仍通过原有懒加载读取子目录；文件行仍打开文档。新增 Windows release 回归，覆盖目录名、目录图标、箭头以及两层连续展开和折叠。

当前开发版固定在 `runtime/cargo-target/release/BambooLeaf.exe`。视觉细化前的重复目标目录、旧应用、安装包和试验 WebView 缓存移出 `runtime`，保留验收截图和日志。历史安装及性能夹具通过 `BAMBOOLEAF_M6_FIXTURES` 指向外置目录，当前边界检查使用标准 release。后续桌面测试配置默认在系统临时目录创建。

进一步校正 Ctrl+W 的可见标签归属、差异导航边界、窄窗预览返回和欢迎页选中项目的稳定性。完成 Windows 专项回归。通过验证的新版已放回 D 盘标准路径，C 盘预览副本已清理。今后遇到构建路径被占用，改用其他路径或磁盘前先征得用户同意。 [细化记录](../../../docs/acceptance/UI_REDESIGN.md#2026-12-04-高频交互细化)

用户允许在当前测试阶段中断 BambooLeaf 进程，以便重建或重跑验证。构建仍使用 D 盘标准路径。

## 2026-12-04 独立安装器图标

Windows NSIS 安装器使用用户提供的 BL 包装箱和下载箭头图案。 [安装器图标](../../../src-tauri/icons/installer.ico)包含从 16×16 到 256×256 的十个透明尺寸。Tauri 基础配置指定安装器独立图标，沿用主程序和卸载程序现有的产品图标。已试编译 NSIS 样例，并用 Windows 图标提取核对样例和现有主程序的图标确实不同。

## 2026-12-04 欢迎页布局与右键菜单

欢迎页和设置统一使用 BambooLeaf。右上顶栏图标同高，最近项目分割线留白，图标和文字尺寸按外观缩放配置调整。WebView 默认右键菜单已关闭，项目菜单通过 Windows release 验证。标准 D 盘输出的类型检查、单测、构建和 Windows 回归通过。已接入用户补交的左栏背景原图，Windows 浅色和深色主题验证通过。 [验收记录](../../../docs/acceptance/UI_REDESIGN.md#2026-12-04-欢迎页布局与右键菜单)

欢迎页最近项目搜索框已统一外框与输入行高度。Windows release 四组尺寸下，焦点输入行、占位文字和搜索图标的垂直中心与外框一致。

## 2026-12-04 加载指示器

接入延迟 150ms 显示的 BlLoading，替换直接使用的 NSpin。历史列表首次加载显示占位行，刷新保留旧列表直到新请求成功。标准 release 构建、类型检查、5 项前端和 11 项 Rust 测试通过，Windows UI 工作流通过。

全局规范仍未完成：Naive UI 按钮内加载动画、所有列表的骨架与延迟、Diff 和搜索刷新时内容保留、竞态及取消专项验证，以及文件读取和同步等场景的加载态实测仍待完成。

## 2026-12-04 0.2.1 预发行准备

版本更新为 0.2.1，包含 BambooLeaf 品牌、安装器图标、工作台布局及欢迎页、标签栏、文件内搜索和滚动交互调整。沿用已登记的 NSIS 安装兼容配置。安装升级与 M6 现场验收仍待完成，本次按用户要求不运行测试。

GitHub v0.2.1 预发行已发布，安装包 SHA-256 为 `51DF10322550CD823525A78301934D51FBDAE9D53F6F6ABC5E514ABA173A5B2D`。打包先以 BambooLeaf 名称编译主程序，再以兼容配置打包，已核对主程序文件属性。安装器沿用旧安装登记名称，安装界面可能显示旧名称。 [预发行版](https://github.com/TiChuXiXi/bamboo-leaf/releases/tag/v0.2.1)
