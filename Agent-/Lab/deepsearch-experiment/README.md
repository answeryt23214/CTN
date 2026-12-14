# DeepSearchQA 同题对照实验

在同一份 50 题题单上固定主模型 `deepseek-flash`，比较 DeepSeek Harness（DSH）和 Pi。CTN 为每组的每道题独立运行一次纯模型和一次 Agent，并按标准答案给出 0 或 1 分。

| 实验组 | 完成 | 纯模型答对 | Agent 答对 | 组内正确率变化 |
| --- | ---: | ---: | ---: | ---: |
| DSH 0.2.2-rc.5 | 50/50 | 26/50（52%） | 40/50（80%） | +28 个百分点 |
| Pi 1.8.0 | 50/50 | 22/50（44%） | 36/50（72%） | +28 个百分点 |

两种 Agent 同时答对 34 题，仅 DSH 答对 6 题，仅 Pi 答对 2 题，同时答错 8 题。两组各有 15 题从纯模型错误变为 Agent 正确，另有 1 题反向变化。

两轮纯模型在 8 题上的评分不同。Agent 之间的 8 个百分点差距与两轮纯模型的正确率差距相同。此次只测试了一个主模型，判断更换模型与更换 Harness 哪项影响更大，还需要让其他模型分别搭配这两个 Harness 跑同一题单。

## 复现

题号按 `Agent-/Lab/benchmark/deepsearch_qa/test/deepsearch_qa.json` 中的 `eval` 从 1 开始计数，顺序见 [questions-50.json](questions-50.json)。两组保留各自的工具配置，批跑脚本没有设置单题时限。

使用 Node.js 24.14.0、npm 和 Git。在本机 `Agent-/.env` 配置 `DEEPSEEK_API_KEY`。从仓库根目录用 PowerShell 执行以下命令。两条批跑命令会分别调用模型并产生费用。

```powershell
npm.cmd --prefix "Agent-/CTN" ci
npm.cmd --prefix "Agent-/Lab/dsh" ci
npm.cmd --prefix "Agent-/Lab/pi" ci
Set-Location "Agent-/Lab/deepsearch-experiment"
$env:CTN_PI_MODEL = "deepseek-flash"
node .\run-batch.mjs dsh
node .\run-batch.mjs pi
```

给批跑命令追加 `--list` 可只核对题号，追加 `--smoke` 可单独试跑首题。正式运行中断后，在原批跑命令后追加 `--resume <运行编号>`，使用对应 Agent 的主运行编号。每轮原始记录保存在本地 `results/<agent>/<运行编号>/`。

## 结果核查

[DSH 逐题汇总](dsh-50-summary.json) 和 [Pi 逐题汇总](pi-50-summary.json) 按 `question` 对齐。每题的 `acceptorScore` 和 `proposerScore` 分别是纯模型和 Agent 得分，`acceptor` 和 `proposer` 指向 CTN 本地记录。

DSH 使用早先工作副本的正式运行及续跑数据。题库、DSH 单题入口和基线配置与本次提交所用仓库版本一致。按各题 CTN 记录核对运行编号，从对应目录的 `prompt_order.txt` 和 `prepare.jsonl` 补齐了续跑工具信息。Pi 使用完整的不限时批次。

`offeredTools` 记录提供给模型的工具，`observedTools` 记录向上下文添加内容的工具名称，按题去重。DSH 的 50 题均记录了 `web_search` 和 `web_fetch`，Pi 的 47 题记录了 `bash`。工具出现题数与调用次数是不同指标。两组的 Agent 耗时与 Token 记录口径不统一，未作总量比较。

## 逐题原始记录（脱敏副本）

下载 [DSH 记录包](dsh-50-records.zip) 和 [Pi 记录包](pi-50-records.zip) 后，分别解压到独立目录。两个包都按同一份题单收录 50 道题。每题只选与正式评分对应的运行记录。

- 打开 `index.csv`，按原题号查两侧评分、CTN 提交编号和报告路径。DSH 首段报告覆盖 14 题，续跑报告覆盖 36 题。
- 以第 49 道题为例，`q851/acceptor/` 是纯模型记录，`q851/proposer/` 是 Agent 记录。查看 `model-out.txt` 可读到 CTN 保存的输出，`system_prompt.txt` 和 `user_input.txt` 分别记录系统提示和用户输入。
- `prepare.jsonl` 记录上下文变化及可用的 `timeMs`、`outputTokens`。缺失值表示未记录。`context/` 保存工具结果，`context_order.txt` 和 `prompt_order.txt` 保存顺序。每个运行编号对应的 CTN 对比报告位于 `log/` 下。

### 隐私处理

`redactions.csv` 中的 `file` 是包内相对路径，`redaction` 标明遮盖原因，多种原因用加号连接。DSH 有 600 份文件经过处理，Pi 有 578 份。环境变量或高风险输出以整份占位符替代（`environment`、`sensitive-output`，Pi 共 21 份）。其余按行或片段遮盖可疑凭据、本机路径和标识、邮箱、IP 或网址参数。Pi 第 156 题的模型输出也遮盖了本机路径。

评分和 CTN 提交编号来自脱敏前的正式运行。分析工具返回正文或计算文本长度时，请结合清单识别已遮盖的内容。
