# Pi SuperAgent

Pi SuperAgent 是面向单个 GitHub 仓库的 Agent 服务项目，提供本地配置加载和状态数据库入口。

## 环境与安装

需要 Node.js 22.13.0 或更新的 22.x 版本和 npm。在项目根目录执行 `npm ci` 安装锁定依赖，再执行 `npm run build` 编译。Node 的内置 SQLite 模块可能输出实验性功能提示。

## 配置

从 [config.example.json](config.example.json) 复制并修改配置：

- `repository`：目标仓库，格式为 `owner/name`。
- `stateDir`：状态目录；相对路径以配置文件所在目录为基准，也可使用绝对路径。加载时不会创建目录。
- `pollIntervalMs`：轮询间隔（毫秒），正安全整数。
- `maxConcurrentWorkers`：Worker 并发上限，正安全整数。
- `routerModel` 和 `workerModel`：分别为 Router 和 Worker 指定 `provider` 与模型 `id`，两个成员均为非空字符串。

编译后可从项目根目录运行以下最小示例：

```sh
node --input-type=module -e "import { loadConfig } from 'pi-superagent'; console.log(await loadConfig('./config.example.json'))"
```

加载入口只读取和校验本地 JSON，不连接 GitHub 或模型服务。

## 状态数据库

数据库位于配置的 `stateDir/superagent.sqlite`；打开时自动创建状态目录并应用待执行的迁移。调用方负责关闭连接。以下示例假设已完成编译，并从项目根目录运行：

```sh
node --input-type=module -e "import { loadConfig, openDatabase } from 'pi-superagent'; const config = await loadConfig('./config.example.json'); const db = openDatabase(config.stateDir); db.close();"
```

`transaction(db, callback)` 使用同步回调，将其中的多项操作作为一个事务提交；回调抛错时回滚。

## 读取 GitHub 话题

真实读取需要安装并登录 [GitHub CLI](https://cli.github.com/)，身份须对目标仓库拥有 Issues 和 Pull requests 的读取权限（公开仓库可按 GitHub 的公开访问规则读取）。从配置中取得仓库后逐页读取：

```sh
node --input-type=module -e "import { loadConfig, readGitHubPages } from 'pi-superagent'; const config = await loadConfig('./config.example.json'); for await (const page of readGitHubPages(config)) console.log(page);"
```

每页包含 `operation` 和 `records`；记录包含平台 ID、类型、作者、原始正文、更新时间及仓库话题。评论父项会单独查询以区分 Issue 和 PR，父项查询结果在一次读取中缓存。读取出错时迭代会抛错，已交付的页面不代表整次读取完成。

PR 生命周期和行内评审评论使用独立入口：

```sh
node --input-type=module -e "import { loadConfig, readPullRequestPages } from 'pi-superagent'; const config = await loadConfig('./config.example.json'); for await (const page of readPullRequestPages(config)) console.log(page);"
```

生命周期记录的状态为 `open`、`closed` 或 `merged`。行内评审记录的 `inReplyToId` 保留直接父评论，`threadId` 与 `replyTargetId` 都是该评审串的顶层评论数字 ID；GitHub 的行内回复应以此顶层 ID 为目标。读取器先收齐行内评论各页以解析跨页父链，再按原页顺序返回；无法找到同一 PR 内的有效根评论时抛错。
