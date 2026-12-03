# ADR 0001 · M0 工具链与窗口接口

2026-12-03 · M0 实施决定

## 项目工具链

Windows x64 开发使用 Node.js 22.23.2、pnpm 10.34.5、Rust 1.100.0 MSVC、ripgrep 15.2.0 和便携 MinGit 2.49.0。已安装的 Windows SDK、MSVC 和 WebView2 作为系统组件复用。用户的系统 Git 优先，保留正常的工具位置与配置入口。项目本地缓存、编译产物和性能采集数据位于 `runtime/`。普通目录测试样本放在 Windows 临时目录，避开源码 Git 工作树。用户打开的业务目录由工作区服务读取。

Tauri 2.13.0、Vue 3.5.47、Vite 8.4.1、TypeScript 6.0.3、Pinia 4.1.0、Naive UI 2.45.3、CodeMirror 6、Lucide 及 Rust 依赖由 manifest 和锁文件确定。notify 和 CodeMirror Merge 随基础依赖锁定，文件监听和 Diff 交互按设计阶段接入。

## 窗口与文件接口

原生选择器确认根路径后，Rust 将规范化路径绑定到服务端登记的窗口。首次选择可将启动窗口绑定到项目，打开其他根创建独立窗口，重复打开聚焦已有窗口。渲染端通过三个应用命令访问本地服务。

| 命令 | 输入与作用域 | 结果 |
| --- | --- | --- |
| `pick_workspace` | 平台提供的调用窗口和原生选择器 | 当前窗口是否刚绑定到根 |
| `workspace_snapshot` | 平台提供的调用窗口 | 根目录文件、实际 Git 概况、ripgrep 版本或空启动状态 |
| `read_document` | 平台提供的调用窗口、根目录单段文件名 | 有界文本、编码、BOM、EOL 和探测标记 |

M0 原生读取限制为根目录文件和 256 KiB。读取前核对打开句柄的最终路径。Git 状态限定选择根的路径范围，禁用可发现的 clean/process 滤镜、fsmonitor 与可选索引写入，忽略子模块内容变化。ripgrep 在 M0 探测实际版本。全文查询、文件监听、完整项目导航和带版本的编辑落盘留给 M1。编辑器当前只改变临时缓冲区。主题使用 CSS 变量更新，也通过适配器为 Naive UI 提供主题覆盖。
