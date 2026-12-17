# DeepSearch 单题记录与评分

`run-deepsearch.mjs` 每题通过 `ctn record` 启动一次 `run-one.mjs`，由 DSH 调用模型和工具。CTN 保存整题快照并判分。论文的四组逐轮实验见 [重排实验](../intervention/README.md)。

## 怎么跑

在 `Agent-/Lab/dsh`：

```
npm run deepsearch
```

等价于：

```
node --experimental-strip-types ./run-deepsearch.mjs
```

`ctn record` 会带上 `CTN_MODE=proposer` 和 `CTN_TASK` 启动适配器。

## 跑之前

- `Agent-/.env` 里有 `DEEPSEEK_API_KEY`。脚本只在环境变量尚未设置时写入，已有的值保持不变。
- 本机已安装 Git 并配置提交身份。CTN 自动初始化空仓库。
- `Agent-/CTN/node_modules` 里有 `tsx`。`run-deepsearch.mjs` 用它执行 `CTN/ctn.ts`。
- 本目录依赖已安装。采集时将 headless 配置复制到本轮独立的 home 目录。

DSH 使用 `baseline-headless.yml` 的模型和工具配置。

## run-deepsearch.mjs

题集路径：`Agent-/Lab/benchmark/deepsearch_qa/test/deepsearch_qa.json` 的 `eval` 数组。文件顶部的 `questionLimit` 当前是 `1`，因此只跑第一题。

每一题：

1. 把题干写到 `q01/task.txt`（序号两位补零）。
2. 调用 `ctn record`，带上题号、题干文件、运行编号和标准答案。集合题追加 `--ground-truth-set`。
3. `--` 后面是 `node --experimental-strip-types run-one.mjs`。
4. 读取前两行的 `proposer` 提交号及 `proposer-score` 评分。

判分在 CTN 里完成：回答转成小写后，必须包含标准答案。集合题把标准答案按逗号拆开，每一段都要出现。对上为 `1`，否则为 `0`。

每完成一题，向本轮 results.jsonl 追加题号、类别、提交号与判分，同时输出到终端。

## run-one.mjs

提交者适配器。CTN 把题干放在 `CTN_TASK`，本脚本再把题干写进 Harness 的标准输入。

它启动：

```
node node_modules/@deepseek-ai/dsh/lib/bin.js --profile headless --json --permission-mode workspace-write -
```

工作目录是 `work/proposer`。`DSH_HOME` 指向本轮 home 目录，并设置 `DSH_TELEMETRY_DISABLED=1`。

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

系统提示和工具顺序不来自事件流，而来自本轮的 `home/sessions/` 下该次会话的 jsonl（若是 `.zstd` 则先解压）。脚本取最后一条 `system/message` 和最后一条 `request/header`，拼成交给 CTN 的 `system` 行。

工具结果的 token 用 `@deepseek-ai/dsh-token-meter/estimate` 估算，模型步骤的 token 用 Harness 事件里的 `usage.outputTokens`。

## 跑完后去哪看

每轮位于 `CTN/data/runs/<时间>_deepsearch_dsh/`。`results.jsonl` 保存逐题结果，题目目录保存回答和日志，Git 历史在 `_internal/store`，会话日志在 `_internal/home/sessions`。
