# DeepSearch 对照跑

`run-deepsearch.mjs` 是整轮入口，`run-one.mjs` 是其中「带插件的那一遍」的适配器。两者都不 `import` CTN，需要 CTN 时用子进程调用。

同一道题会跑两遍，再拿标准答案打分，并记下两遍交给模型的内容差在哪里：

| 一边 | 谁在跑 | 看到什么 |
| --- | --- | --- |
| acceptor（接受者） | CTN 里的纯模型调用 | 只有题目。没有系统提示词，没有工具 |
| proposer（提交者） | `run-one.mjs` 拉起的 DeepSeek Harness | headless 配置里的系统提示、工具和检索 |

答对题数只说明这一边的最终回答里是否出现标准答案。报告里的上下文、顺序、耗时差异，不能单独归因到某一个插件。

## 怎么跑

在 `Agent-/Lab/dsh`：

```
npm run deepsearch
```

等价于：

```
node --experimental-strip-types ./run-deepsearch.mjs
```

`run-one.mjs` 不要单独启动。`ctn pair` 会带上 `CTN_MODE=proposer` 和 `CTN_TASK` 拉起它。单独跑会因缺少这两个环境变量退出。`CTN_MODE=acceptor` 也会退出：纯模型那一遍由 CTN 自己打。

## 跑之前

- `Agent-/.env` 里有 `DEEPSEEK_API_KEY`。脚本只在环境变量尚未设置时写入，已有的值保持不变。
- `Agent-/CTN` 已执行过 `ctn init`，`store` 里有可分支的提交。`pair` 会为每一边建 git worktree。
- `Agent-/CTN/node_modules` 里有 `tsx`。`run-deepsearch.mjs` 用它执行 `CTN/ctn.ts`。
- 本目录依赖已安装。Harness 入口是同目录的 `run.mjs`，家目录 `DSH_HOME` 就是本目录。

模型参数从 `baseline-headless.yml` 读取：

- `agent-default-model` 的 `provider` 必须是 `deepseek-official`，`model` 是实际模型名（当前是 `deepseek-flash`）。
- 接口固定为 Anthropic 兼容接口。根地址来自 `llm-deepseek` 的 `baseURL`，否则用环境变量 `DEEPSEEK_BASE_URL`，再否则用 `https://api.deepseek.com/anthropic`。
- 思考强度来自 `thinking` / `reasoningEffort`。未写时为 `high`。`thinking: disabled` 时强度为 `off`。
- `maxTokens` 未写时按 256000。根地址属于 `https://api.deepseek.com` 且密钥存在时，再向 `/models` 查询该模型的 `max_output_tokens`，取两者中较小的一个。查询失败则沿用配置上限。

## run-deepsearch.mjs

循环 DeepSearch 题集，每题交给 `ctn pair` 打两遍分。

题集路径：`Agent-/Lab/benchmark/deepsearch_qa/test/deepsearch_qa.json` 的 `eval` 数组。文件顶部的 `questionLimit` 当前是 `1`，因此只跑第一题。

每一题：

1. 把题干写到 `deepsearch-work/q01-task.txt`（序号两位补零）。
2. 调用 `ctn pair`，带上题号、标题、题干文件、标准答案，以及上面解析出的模型参数。`answer_type` 为 `Set Answer` 时追加 `--ground-truth-set`。
3. `--` 后面的命令是 `node --experimental-strip-types run-one.mjs`。CTN 用它跑提交者；接受者由 CTN 内部直接请求模型。
4. 读 CTN 标准输出的前四行：两边的提交号，以及 `acceptor-score`、`proposer-score`。

判分在 CTN 里完成：回答转成小写后，必须包含标准答案。集合题把标准答案按逗号拆开，每一段都要出现。对上为 `1`，否则为 `0`。

全部题目结束后，汇总写成 JSON，打到标准输出，并写入：

- `Agent-/CTN/log/<运行编号>/summary.json`
- `Agent-/CTN/log/summary.json`（最近一轮副本）

运行编号形如 `20261209-013500`。若该轮已经有 `report.txt`，会复制到 `Agent-/CTN/log/report.txt`。报告由 CTN 在两遍都接受之后写出，内容是系统提示、上下文、顺序、模型输出和耗时的差异，以及收成 0 到 1 的归一化值。

`summary.json` 里：

- `acceptorPassed`：纯模型答对的题数
- `proposerPassed`：Harness 那遍答对的题数
- `rows`：每题的类别、两边提交号、是否通过

## run-one.mjs

提交者适配器。CTN 把题干放在 `CTN_TASK`，本脚本再把题干写进 Harness 的标准输入。

它启动：

```
node run.mjs --profile headless --json --permission-mode workspace-write -
```

工作目录是 `deepsearch-work/proposer`。`DSH_HOME` 指向本目录，并设置 `DSH_TELEMETRY_DISABLED=1`。

Harness 按行输出 JSON 事件。本脚本转成 CTN 认的行，打到标准输出：

| 行类型 | 何时出现 | 内容 |
| --- | --- | --- |
| `context` | 一次工具调用有了结果 | 工具名、结果正文、耗时、输出 token 估计。`id` 形如 `web_search-1` |
| `order` | 一个模型步骤结束 | `contextOrder` 是本轮工具结果的 id 顺序；`promptOrder` 是会话里系统请求头中的工具名顺序 |
| `system` | 同一步，且读到了组装后的提示 | 系统提示正文，后面接工具 schema |
| `model` | 同一步 | 这一步模型写出的文本、耗时、`outputTokens` |
| `answer` | 进程退出前 | 最终回答。优先用 `final` 事件的文本，否则用最后一段 `text` |
| `error` | 事件流里有错误时，写在 `answer` 之前 | 错误信息 |

题目原文不交。CTN 在读这些行之前，已经用插件名 `task` 自己记下。

系统提示和工具顺序不来自事件流，而来自本目录 `sessions/` 下该次会话的 jsonl（若是 `.zstd` 则先解压）。脚本取最后一条 `system/message` 和最后一条 `request/header`，拼成交给 CTN 的 `system` 行。

工具结果的 token 用 `@deepseek-ai/dsh-token-meter/estimate` 估算，模型步骤的 token 用 Harness 事件里的 `usage.outputTokens`。

## 跑完后去哪看

- 终端和 `CTN/log/summary.json`：这轮对了几题。
- `CTN/log/report.txt`：两遍差异和归一化值。
- `CTN/runs/<运行编号>/q01-acceptor`、`q01-proposer`：CTN 为两边建的工作区，里面有 `model-out.txt`、上下文和顺序文件。
- `deepsearch-work/proposer`：Harness 这次的工作目录。
- `sessions/`：headless 会话日志，供 `run-one.mjs` 回读系统提示。
