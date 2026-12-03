# 0007 · Windows 候选版安装与启动

M6 按用户要求采用 0.x.x 版本线，本次候选版为 0.2.0。

## 分发

NSIS 保持现有应用标识，按当前用户安装。安装程序嵌入 WebView2 Evergreen 独立安装程序，并携带锁定的 ripgrep 与上游声明。应用优先使用同一安装目录内的 ripgrep，开发环境保留查找绝对 PATH 的既有方式。Git 由系统 Git for Windows 提供。测试升级使用同应用标识的 0.1.0 安装包。
[Tauri Windows 安装说明](https://v2.tauri.app/distribute/windows-installer/#webview2-installation-options)

## 启动与验证

启动器先取已绑定的项目根，随后独立完成旧有的 Git、ripgrep 和文件摘要探测。这样文件树可以先使用项目根，Git 状态在真实工具探测返回后更新。已有的完整工作区快照入口继续服务桌面测试和全量刷新。

发行测试以隔离的 Windows 配置目录、真实 NSIS 安装和 Git 样本运行。性能测量保留首次初始化及独立进程重开两个口径。单项目和多窗的工作集按完整进程树去重。原始数据和放行状态见 [M6 验收](../acceptance/M6.md)。
