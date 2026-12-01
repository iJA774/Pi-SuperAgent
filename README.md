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
