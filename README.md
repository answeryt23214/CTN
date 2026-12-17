# 把你的 Agent 接到 CTN

论文实验以原顺序运行的 Agent 为 A 组。B 组只在第一轮交换两条信息，C 组持续交换，D 组在发送前交换再还原。模型调用由 Harness 负责。CTN 记录每轮请求、行动与反馈，比较分支并核验数据。实验数据集中在 [CTN/data](Agent-/CTN/data/README.md)。

逐轮实验请看 [实验操作说明](Agent-/Lab/intervention/README.md) 和 [CTN 采集与核验说明](Agent-/CTN/说明.md)。下面的单题入口适合只需要整题快照和判分的适配器。

## 接入脚本怎么写

先写一个跑单题的脚本，参考 [`run-one.mjs`](Agent-/Lab/dsh/run-one.mjs)。从环境变量 `CTN_TASK` 读题，交给你的 Agent。把系统提示、工具结果、模型看到上下文的顺序和模型输出写到标准输出，每行一个 JSON，最后写一行 `answer`。普通日志走标准错误，题目不用再报一遍。

再写一个跑题集的入口，参考 [`run-deepsearch.mjs`](Agent-/Lab/dsh/run-deepsearch.mjs)。每道题调用一次 `ctn record`，把适配器命令放在 `--` 后。命令示例从 `Agent-` 目录运行，会使用 DSH 配置的模型额度。

```powershell
node CTN/ctn.ts record --question 1 --task "法国的首都是哪里" --ground-truth "巴黎" -- node ../Lab/dsh/run-one.mjs
```

单题脚本的输出样例（把占位内容换成实际数据）：

```jsonl
{"type":"context","id":"<上下文 id>","plugin":"<插件名>","text":"<工具结果>"}
{"type":"system","plugin":"<插件名>","text":"<系统提示正文>"}
{"type":"order","contextOrder":"<上下文 id>","promptOrder":"<工具名顺序>"}
{"type":"model","plugin":"<插件名>","text":"<这一步的模型输出>"}
{"type":"answer","text":"<最终回答>"}
```

`order` 里用前面已经报过的上下文 ID，多个 ID 按模型实际看到的顺序用逗号隔开。其他字段见 [CTN 说明](Agent-/CTN/说明.md#单题记录时脚本交什么)。

千万注意：在任何Agent目录下添加脚本的时候，千万不能修改CTN脚本里面的内容，如果必须要修改，可以与我联系。

如果不会写类似的脚本，可以将上面的话当做提示词发给AI，但是同学需要注意，要事先了解每个Agent都包含哪些插件，尽可能的全部用上。在线运行时，请按所用 Agent 的要求配置模型密钥。

大家运行benchmark的时候不需要全部运行完全，可以每个抽上80-100个去跑，随机抽取，建议三段式抽取，即前半部分抽上30道，中间30道，后面30道

## 运行

```
cd <你的 Agent 目录>
npm run <要跑的测试集>
```
