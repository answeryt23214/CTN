# DeepSearchQA 同题对照实验

DSH 和 Pi 在 Windows 11、Node.js 24.14.0 下使用同一份 [50 题题单](questions-50.json)。主模型为 `deepseek-flash`，每组独立运行纯模型基线。CTN 按标准答案逐题计 0 或 1 分。

两组同步剔除首轮的 7 道题，保留 43 题，按原抽样分段补入 7 题。补跑允许联网检索，含公开题库或解题案例命中的结果均计入下表。

| 实验组 | 纯模型答对 | Agent 答对 | 正确率变化 |
| --- | ---: | ---: | ---: |
| DSH 0.2.2-rc.5 | 25/50（50%） | 37/50（74%） | +24 个百分点 |
| Pi 1.8.0 | 20/50（40%） | 33/50（66%） | +26 个百分点 |

| 实验组 | 逐题评分 | CTN 脱敏记录 |
| --- | --- | --- |
| DSH | [汇总](dsh-50-summary.json) | [日志和上下文](dsh-50-records.zip) |
| Pi | [汇总](pi-50-summary.json) | [日志和上下文](pi-50-records.zip) |

按原题号在包内 `index.csv` 定位记录。`log/` 保存归一化报告，`store/q题号/` 下的 `acceptor/` 和 `proposer/` 分别保存纯模型和 Agent 的上下文与输出。`redactions.csv` 列出脱敏位置。
