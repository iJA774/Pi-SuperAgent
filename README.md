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

## 读取检查运行

检查运行读取还需要仓库的 Checks 读取权限。调用方须提供有证据的仓库、PR 编号和完整 40 位提交 SHA 关联；`readPullRequestPages` 返回的 `headSha` 可用于当前关联，旧提交关联须由调用方保留。每次按一个完整 SHA 查询，响应中不匹配的 SHA 不生成事件，检查响应中的 `pull_requests` 为空也不影响已知关联。

```js
import { loadConfig, readCheckRunPages } from "pi-superagent";
const config = await loadConfig("./config.example.json");
const sha = "0123456789abcdef0123456789abcdef01234567";
const associations = [{ repository: config.repository, pullRequestNumber: 1, sha }];
for await (const page of readCheckRunPages(config, sha, associations)) console.log(page);
```

每条事件保留检查运行 ID、被检查 SHA、状态和结论；`version` 由状态、结论、开始及完成时间组成，可稳定区分这些字段的变化。历史关联不在读取器中持久化。GitHub 对单个提交的该接口最多覆盖最近 1000 个 check suite；更大范围需另用其 suite 接口。

## 单次收件

编译后可用 `scanIntakeSource` 扫描一个来源并写入状态数据库：

```js
import { loadConfig, openDatabase, scanIntakeSource, listIntakeEvents } from "pi-superagent";
const config = await loadConfig("./config.example.json");
const db = openDatabase(config.stateDir);
try {
  await scanIntakeSource(db, config, "issues");
  console.log(listIntakeEvents(db, config.repository));
} finally { db.close(); }
```

来源名为 `issues`、`comments`、`pull_requests`、`review_comments` 和 `check_runs`。先扫描 `pull_requests` 保存 PR 与 head SHA 的历史关联，再对需检查的每个 SHA 调用 `scanIntakeSource(db, config, "check_runs", { sha })`；也可用 `listPullRequestAssociations` 查询关联。`getIntakeProgress` 按仓库、来源及检查 SHA 查询当前扫描的已提交页数与完成状态。

各来源每次都从第一页重扫，以避免 GitHub 数据换页导致遗漏；相同事件重放会去重。页面内事件、PR 与 SHA 关联和页进度在同一事务提交。某页失败后先前页面保留，下一次从头重扫；只有完整扫描结束才标记完成。行内评审需先预取所有页以解析跨页父链，预取失败时该来源不提交页面；已交付页面之后的写入失败则保留前页，下次仍从头重扫。此入口不驱动定时轮询。

同一数据库内，对同一仓库、来源和 SHA 启动的新扫描会接管进度；较早的扫描下一次提交时会报 `superseded`，不会覆盖新扫描的进度或提交该页。该规则跨数据库连接生效，进程中断后重新扫描即可接管，不需要手工释放锁。不同来源或 SHA 的扫描互不接管。

旧版数据库中因仓库名称大小写产生的重复事件保留在数据库中，`listIntakeEvents` 只返回每个规范身份最早的一条，其他真实版本仍各自可见。若已有旧事件 ID，`resolveIntakeEventId(db, id)` 可找到对应的规范事件 ID；未知 ID 返回 `null`。

## 准入与动作授权

`decideAdmission(event, repository, agentLogin, policy)` 接收收件事件和调用方提供的可信版本化策略，返回事件 ID、策略版本、`explicit_request`、`candidate` 或 `ignore`、原因及匹配规则 ID。显式请求只使用当前事件的 GitHub 作者和正文；主动规则可按来源及 PR 状态或检查结论匹配。策略示例：

```js
const policy = {
  version: "team-v1",
  explicitRequesters: ["alice"],
  rules: [{ id: "failed-ci", enabled: true, source: "check_runs", conclusion: "failure" }],
  grants: [{ actor: "alice", action: "start", repository: "owner/repo", scope: "issue:42" }],
};
```

候选资格不授予动作权限。`authorizeAction(event, repository, agentLogin, policy, action, scope)` 独立检查当前平台作者是否在可信 `grants` 中获得该仓库、动作（`start`、`expand`、`stop`）和精确范围的授权；无匹配时拒绝。范围字符串由可信调用方定义并提供，消息正文、引用、订阅及 CI 内容不能授予权限。此判断不调用模型或执行动作。

直接提及按 ASCII 登录名大小写匹配，不将 Unicode 近似字符视作同一账号。CommonMark 引用、代码和 HTML 注释，以及 HTML `code`、`pre`、`blockquote` 区域中的文字不触发；未闭合的这些 HTML 区域会保守地屏蔽后续文字。实体或转义斜杠组成的团队标签也不算个人提及；编码形式的用户名或 `@` 不作为直接提及。

提及边界按 Markdown 渲染后的可见文本判断：普通 HTML 标签不影响相邻字符，属性内容不参与判断，实体和转义产生的连字符等字符仍参与用户名边界判断。

## 待研判队列

使用已持久化的收件事件和可信策略的准入结果入队，再按话题领取和完成批次：

```js
import { loadConfig, openDatabase, listIntakeEvents, decideAdmission, enqueueEval, claimEvalBatch, completeEvalBatch } from "pi-superagent";
const config = await loadConfig("./config.example.json");
const policy = { version: "v1", explicitRequesters: ["alice"], rules: [], grants: [] };
const db = openDatabase(config.stateDir);
try {
  for (const event of listIntakeEvents(db, config.repository)) {
    enqueueEval(db, event, decideAdmission(event, config.repository, "my-agent", policy));
  }
  const topic = { repository: config.repository, type: "issue", number: 42 };
  const batch = claimEvalBatch(db, topic);
  if (batch) { console.log(batch.members); completeEvalBatch(db, batch.id); }
} finally { db.close(); }
```

`enqueueEval` 校验收件事件与判定引用，规范化旧 ID；忽略事件及重复入队返回 `false`。`claimEvalBatch` 原子领取同一话题的全部待办，无待办或已有在途批次时返回 `null`。批次在途期间新到事件留在待办；按批次 ID 完成后才能领取下一批。`getEvalBatch`、`listPendingEvals` 和 `findEvalBatchByEvent` 提供查询，成员保留规范事件 ID 和原准入证据。关库重开后在途批次仍在，需使用原 ID 显式完成；重复完成不会影响后续批次。并发写入遇到 SQLite 锁冲突时调用方可重试。
