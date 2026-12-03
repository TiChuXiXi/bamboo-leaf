# M2 · Git 工作区、Diff 与基本远程操作

## 场景、目标与前置依赖

让用户能在真实仓库审阅磁盘改动、区分两种 Diff、正确暂存提交并完成基本分支/远程同步。依赖 M1 可用的文件、编辑、编码、监听与布局，及 M0 的 Git CLI 集成。

## 主要任务与交付

| 任务 | 交付/本阶段设计 ID |
| --- | --- |
| 仓库服务、机器解析、路径隔离与多仓库 | GIT-01～04，WS-03/05 联动；专门测试空仓库、Detached HEAD、Worktree、中文及特殊路径。 |
| 变更分类、状态和暂存区语义 | CHG-01/03/04，双状态分开；保留非选择的已有暂存内容。 |
| 双栏/统一工作区 Diff，真实版本字节及旧编码 | DIFF-01 工作区部分、DIFF-03/04、ENC-05；历史场景到 M3。 |
| 真实 Stage/Unstage、Commit/Amend、Commit and Push | CHG-02/05/06；危险确认、未保存提示、部分成功/失败及切换状态验证。 |
| 分支基础、upstream 与 Fetch/Pull/Push | REF-01、REF-02 基础；本地 bare remote 及另一 clone 发/收验证，不依赖业务服务器。 |
| Git watcher 与文件树标识 | WATCH-02 工作区部分、FS-04 完整，联动 WATCH-01；下一阶段扩展到历史及 refs。 |
| 任务串行、锁冲突、取消与保护 | 有界读和分域写；Git CLI 核对，覆盖 SAFE-03/04 所涉及的阶段场景。 |

## 阶段演示与通过条件

[设计 §9 M2](../../../docs/design/CODE_WORKSPACE_DESIGN.md#m2git-工作区diff-与基本远程操作)：外部批量改动 → Diff → 选择暂存 → Commit → Push 至本地测试远程 → 另一 clone 查证。交付真实闭环与可复验的 release/样本/记录；不得无提示提交或破坏未选的已有暂存内容，错误、网络失败和并发外部变更正确处理。

[当前进度](progress.md) · [M1](../M1/context.md) · [模块索引](../../../CONTEXT.md#模块索引) · [原验收 ID](../M6/context.md#验收编号索引)。
