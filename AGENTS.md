# Pi SuperAgent 协作指南

## 命令

在 Pi SuperAgent 项目根目录运行下列命令。安装和测试命令的前提列在右侧，避免误用 `pi/` 中同名的上游脚本。

| 用途 | 命令 | 使用条件 |
| --- | --- | --- |
| 安装锁定的 Node.js 依赖 | `npm ci` | 根目录包含配套的 `package.json` 和 `package-lock.json` |
| 运行项目测试 | `npm test` | 已安装依赖，根目录的 `package.json` 已定义 `test` 脚本 |
| 查看可用的构建、检查等脚本 | `npm run` | 根目录已有 `package.json` |
| 查看分支、暂存区和工作区 | `git status --short --branch` | 开始任务及提交前 |
| 从本地 main 创建任务分支 | `git switch -c <任务分支> main` | 新任务，将占位符替换为与任务相关的分支名 |
| 继续同一任务 | `git switch <任务分支>` | 任务分支已经存在 |
| 核对即将提交的内容 | `git diff --cached` | 暂存本次提交的改动后 |

## 约束

- **依赖管理**　新增依赖项在 `pyproject.toml` 中添加。Python 运行依赖使用 `[project]` 的 `dependencies` 数组。npm 包在 `pyproject.toml` 的项目工具配置下登记，并同步更新 npm 安装所用的 `package.json` 和 `package-lock.json`。
- **任务分支**　新任务从 `main` 创建相关分支。同一任务的补充、修复和后续反馈沿用原分支。
- **本地提交**　完成任务后，仅在本地提交本任务改动。如果工作区或暂存区中还有用户的其他改动，提交前使用交互式询问工具列明相关文件或改动，询问用户是否要一并提交，并等待答复。用户选择分开提交时，按文件或改动块选取本任务内容，保留用户的其他工作。
- **README.md**　用于让其他人快速开始使用项目，写清用途、环境要求、安装和最小运行示例。禁止记录开发进度、测试结果、通过数量等测试情况。
- **AGENTS.md**　用于记录长期有效的命令、全局约束和目录导航。禁止记录当前开发目标。长期约束发生变化时，及时更新本文档。
- **文档同步**　需求、用户可见行为、命令或协作流程发生变化时，在同一次改动中更新受影响的文档。移动或重命名文件时，同步修正引用它的链接。编辑 `docs/` 前先阅读[文档目录指南](docs/AGENTS.md)。
- **开发流程**　处理 GitHub issue 时，按[任务流程](docs/process.md)编排 PM、Engineer 和 QA 子代理。

## 目录导航

| 路径 | 用途 |
| --- | --- |
| `AGENTS.md` | 本项目的协作、分支及提交约定 |
| [docs/AGENTS.md](docs/AGENTS.md) | 项目文档的维护约定和导航 |
| `pi/` | 独立的 Pi 上游源码仓库，含自己的包清单和协作指南 |
| `pi/packages/coding-agent/docs/sdk.md` | 查阅 Pi SDK 的会话创建、恢复和工具配置接口 |
