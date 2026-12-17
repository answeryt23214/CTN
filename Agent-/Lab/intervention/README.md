# CTN 逐轮采集与重排实验

## 干预时点

实验以一次模型请求为一步，编号为 `k`。多次模型请求可能共用同一个 Harness 原生 `turn`，该字段只用于诊断。四组从各自 Harness 的同一初始检查点开始，保留本分支的真实行动和反馈。

| 组别 | k=1 | k≥2 |
| --- | --- | --- |
| A | 原序 | 原序 |
| B | 交换目录前两条 | 恢复原序 |
| C | 交换目录前两条 | 两条记录仍可见时继续交换 |
| D | 交换后立即换回，标记 sham | 原序，无 sham |

新实验的 `config.json` 包含 `unit: "model-request"`。旧协议不能直接续跑。历史数据保持原样，先执行 `node CTN/ctn.ts audit <实验目录>`。若报告 B 组在 k≥2 仍重排，应保留原始记录并另开实验。事后修改轮次标签无法改变模型当时的输入。

## DeepSearch 预跑与正式实验

下列命令从 Agent- 运行。默认只检查设置，显式传入 `--live` 才会调用模型并消耗额度。预跑是可选步骤。题 1 使用四份冻结资料，题 305 使用本地历史档案中的五份澳大利亚选举委员会资料，按要求的党派顺序评分。其他题目可通过 `--catalog` 提供事先审核的目录。

```powershell
node Lab/intervention/runner/run.mjs --questions 1,305 --pilot --dry-run
node Lab/intervention/runner/run.mjs --questions 1,305 --pilot --live
node Lab/intervention/runner/run.mjs --from-pilot <预跑目录名> --repeats 3 --dry-run
node Lab/intervention/runner/run.mjs --from-pilot <预跑目录名> --repeats 3 --live
```

- `--pilot` 仅运行 A 组，默认每题每个 Harness 一次，可用 `--repeats` 调整。结果单独写入 `pilot.jsonl` 与 `screen.json`。每个指定 Harness 的每次预跑都达到第 5 次请求才入选，提交答案也算一次请求。入选仅表明预跑覆盖了观察窗口。
- `--from-pilot` 接受 `CTN/data/runs` 下的预跑目录名。正式运行重新启动四组，核对模型、预算、Harness 和题目材料。若使用自定义目录，两次都需传入相同的 `--catalog`。没有入选题时停止。直接用 `--questions` 可跳过筛选。
- 正式实验允许并行调用和提前提交，保留全部已完成分支。每题每个 Harness 每组至少重复两次。恢复中断的运行时，在原命令上增加 `--resume <本次实验目录名>`。

## 复现离线验证

环境为 Windows、Node.js 24、Git 和项目锁定的依赖。命令从 `Agent-` 运行，Git 需已配置作者。原顺序 A 组是对照组，所有组都运行 Agent。

```powershell
npm.cmd --prefix CTN run typecheck
npm.cmd --prefix CTN test
npm.cmd --prefix CTN run test:harness
```

离线测试在临时目录运行真实 Pi 和 DSH，使用模拟 SSE 响应和冻结文件，检查四组各五次请求的正文、干预标记、工具反馈和 Git 记录。另有提前结束的预跑测试。模拟结果只用于验证流程。

## 查看一个分支

```powershell
$root = 'CTN/data/runs/<时间>_intervention'
node CTN/ctn.ts -C $root history pi-q1-B-1
node CTN/ctn.ts -C $root inspect pi-q1-B-1~4
node CTN/ctn.ts -C $root compare pi-q1-A-1~4 pi-q1-B-1~4 --structured
node CTN/ctn.ts -C $root trajectory pi-q1-A-1 pi-q1-B-1
node CTN/ctn.ts -C $root export pi-q1-B-1
```

分支结尾为第 5 步，`~4` 为第 1 步。释放 Worktree 后仍可按提交读取记录。旧提交没有逐轮字段时 history 标为 legacy。

## 接入 Agent

逐轮实验通过 [适配器注册表](runner/adapters/index.mjs) 选择 Agent。Pi 和 DSH 的原生插件入口仍为 `runner/pi.mjs`、`runner/dsh.mjs`。启动参数与事件转换分别放在 [Pi 适配器](runner/adapters/pi.mjs) 和 [DSH 适配器](runner/adapters/dsh.mjs)。新适配器提供唯一的 `name`、四种原生事件名的 `events` 映射和下列方法，在注册表中导入并登记。

| 方法 | 接口约定 |
| --- | --- |
| `start(config)` | 返回 Node CLI 的相对路径 `cli`、参数 `args`、环境增量 `env` 和标准输入 `stdin` |
| `beforeRequest({bridge, body, path, pending})` | 发送前确认原生钩子已准备的请求，或调用一次 `bridge.prepare(body, path)`。同一请求只能准备一次 |
| `onResponse(event)` | 返回原始 `message`、`usage` 和归一化的输入输出 Token、答案、首个调用 ID、停止原因及错误信息 |
| `onAction(event)` | 返回 `callId, name, args, target` |
| `onFeedback(event)` | 返回 `callId, result, failed, durationMs`，用调用 ID 与行动配对 |
| `onFinish(event)` | 在原生轮次结束时返回 `{completed}`，仅最终正常提交时为真 |

公共运行器管理子进程和请求编号。采集器只消费 `response`、`action`、`feedback`、`finish` 四种事件。适配器沿用当前 Node 子进程和 DeepSeek 请求传输，不参与分组、重排和评分。

`node CTN/ctn.ts trace example-one` 从标准输入逐行读取 JSONL。以下为最小工具调用例子。

```jsonl
{"type":"task","text":"Read a.txt"}
{"type":"checkpoint","id":"p1","request":{"messages":[{"role":"user","content":"Read a.txt"}]}}
{"type":"request","payload":{"messages":[{"role":"user","content":"Read a.txt"}]}}
{"type":"response","payload":{"tool_calls":[{"id":"t1","name":"read","args":{"path":"a.txt"}}]}}
{"type":"action","callId":"t1","name":"read","target":"a.txt","args":{"path":"a.txt"}}
{"type":"feedback","callId":"t1","result":"example"}
{"type":"step_end","reason":null}
```

- `trace <branch>` 创建或继续干净的实验工作区。可向 `checkpoint <branch>` 输入检查点 JSON，使用 `fork <commit> <branch>` 创建分支，`release <branch>` 释放工作区。只有 Git 快照时不能直接恢复 Agent。
- `request.payload` 保存最终发送的请求体。可通过 `request.records` 附上结构化记录，每项有 id、text、source、list。稳定 ID 用于配对。压缩记录的 from 列出源 ID，tokens 必须使用一致的分词器。缺失映射或分词依据时不报告压缩率。未收到响应前用 `retry:true` 标记重试。非工具动作使用 `tool:false`。异常中止上报 error。
- 同进程调用可从 CTN/index.ts 导入 Trace、checkpoint、forkTrace、inspect、exportTrace 和 trajectory。上报前移除凭据和敏感信息，内置脱敏仅覆盖常见认证字段及部分密钥格式。
- `runner/capture.mjs` 的 `captureAgent` 接收工作区、独立会话目录、任务和可选的 `transform(payload,k)`。离线模式传入 `send({path,payload},k)`，返回含完整 SSE 字符串的 `{wire}`。在线模式传入 `live:true`，使用原生客户端。离线示例见 [四组测试](test/harness.test.mjs)。
- 初始检查点使用同一只读资料目录、独立进程和独立会话，校验各分支原始请求。可用 `node Lab/intervention/runner/restore.mjs CTN/data/runs/<时间>_intervention pi-q1-A-1 restore-pi` 在第一步后额外建检查点，重新执行验证过的只读前缀、核对下一轮请求，随后调用新的响应程序。每次使用新分支名。仅支持本地只读实验，不重放任意写操作、外部网络调用或 SWE 容器。

## 实验数据交付给 CTN

Lab 负责实验运行、干预和现场恢复。CTN 保存数据并[核验逐轮记录](../../CTN/说明.md#数据存放与核验)。新检查点使用相对路径。现场保存在 `_internal/states`，旧实验仍从 `states` 读取并核对哈希。

正式实验核对每个 Harness 内首次输入的原生 Token 数。离线测试不能验证真实模型的 Token 数或行为效应。
