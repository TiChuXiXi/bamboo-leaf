# BambooLeaf

**Windows 上的本地代码与 Git 工作台。** 在一个窗口查看项目、核对代码改动、提交文件和同步分支。普通目录也可以打开，用于编辑和搜索文件。

[下载 Windows x64 安装包](https://github.com/TiChuXiXi/bamboo-leaf/releases/download/v0.2.5/BambooLeaf-0.2.5-x64-setup.exe) · [发布记录](https://github.com/TiChuXiXi/bamboo-leaf/releases) · [Windows 用户指南](docs/WINDOWS_USER_GUIDE.md)

## 下载安装

当前发布为 **v0.2.5 预发行版**，支持 **Windows 10 和 Windows 11 x64**。

1. 下载并运行安装包。安装程序会检查 WebView2，缺少时尝试联网下载安装。安装包已包含项目搜索所需的 ripgrep。
2. 启动 BambooLeaf，选择「打开文件夹」，打开项目目录或 Git 仓库。
3. 如需使用 Git 功能，请安装 Git for Windows，将 Git 加入 PATH，再重新打开 BambooLeaf。远程同步沿用系统 Git 的配置和认证。

安装包校验值、版本变更和已知限制见 [v0.2.5 发布说明](https://github.com/TiChuXiXi/bamboo-leaf/releases/tag/v0.2.5)。离线安装和升级说明见 [Windows 用户指南](docs/WINDOWS_USER_GUIDE.md)。

## 主要功能

- **阅读和编辑代码**。通过项目树、多标签或分屏查看文件。在代码地图上拖动可见区域，快速移动编辑器视图。支持项目全文搜索、文件内查找替换、Markdown 和图片预览。
- **核对变更**。双击变更文件查看双栏或统一 Diff。未修改的上下文完整可见，滚动后仍可再次跳到差异。可对工作区、所选文件或两个提交开展审阅。
- **查看提交历史**。按提交时间浏览记录，通过真实父子关系图查看分支与合并。支持按作者、日期、路径筛选。按住 Alt 点击编辑器行尾的提交记录，可定位到对应提交。
- **提交和同步**。默认勾选要提交的文件，也可以切换到暂存区模式处理部分暂存。顶栏可选择分支，并通过「同步」获取、拉取或推送。「Git」菜单提供远程配置、标签和临时保存等操作。
- **保存与恢复**。普通文本默认自动保存。遇到磁盘内容变化等写入冲突时保留恢复草稿。外观可以保存为全局默认，也可以为单个项目设置主题。

## 常用操作

| 操作 | 快捷键 |
| --- | --- |
| 打开项目文件夹 | `Ctrl+O` |
| 按名称查找文件 | `Ctrl+P` |
| 搜索项目中的文本 | `Ctrl+Shift+F` |
| 在当前文件查找 | `Ctrl+F` |
| 打开提交区 | `Ctrl+K` |
| 切换当前标签栏中的标签 | `Ctrl+PageUp` / `Ctrl+PageDown` |

第一次提交时，先在「变更」中勾选文件，双击确认差异，再填写提交说明并点击「提交」。

## 从源码构建

BambooLeaf 使用 Tauri 2 和 Rust 连接本机文件系统与 Git，界面采用 Vue 3，代码编辑和对比由 CodeMirror 6 提供。

在 Windows x64 上准备 PowerShell、MSVC C++ Build Tools、Windows SDK 和 WebView2，然后在仓库根目录运行以下命令。

```powershell
# 准备本地工具和项目依赖，然后启动开发界面。
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/bootstrap.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 install
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 dev
```

## 启动与验证

| 用途 | 命令 |
| --- | --- |
| 类型、格式和编译检查 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 check` |
| 运行前端和 Rust 测试 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 test` |
| 构建 Windows Release | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 build` |
| 启动已构建的 Release | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 start` |
| 生成 NSIS 安装包 | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/project.ps1 bundle` |

可执行文件输出到 `runtime/cargo-target/release/BambooLeaf.exe`，安装包位于 `runtime/cargo-target/release/bundle/nsis/`。桌面验收截图和日志保存在 `runtime/artifacts/`。

[Git 工作流验收](docs/acceptance/GIT_UX.md) · [桌面界面验收](docs/acceptance/UI_REDESIGN.md) · [Windows 发行验收](docs/acceptance/M6.md) · [项目设计](docs/design/CODE_WORKSPACE_DESIGN.md) · [协作规范](AGENTS.md)

## 许可

BambooLeaf 按 MIT 许可证发布。 [许可证](LICENSE) · [第三方组件声明](docs/THIRD_PARTY.md)
