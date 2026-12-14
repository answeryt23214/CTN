# SWE-bench Pro V2 · 50 题数据交付（2026-12-14）

核心结果随 PR 提交在 `Lab/swe/delivery/`；完整逐题证据（304MB）不入库，见 `SWE-50题-逐题证据-20261214.zip`（或 PR 附件）。

## 目录

```
delivery/
  runs.jsonl                 150 行 = 50 题 × (dsh/pi/none)
  summary.json               运行元信息 + 150 行（模型/参数/commit/网络锁）
  sample.json                50 题采样清单（seed 20261210）
  merged.report.txt          merge_runs.py 配对/重复/冲突体检报告
  merged.index.jsonl         去重后 150 行
  口径.md                    实验口径（Ytime/Ytok/判分/attempt rule/审计）
  CTN-log/final-20261213-dsh/report.txt, summary.json   CTN 归一化报表
  CTN-log/final-20261213-pi/report.txt, summary.json    同上（pi 侧）
  CTN-store.bundle           上下文快照 git 仓库（200 分支 + 150 judge note）
```

## 导师要看的两个地方

1. **log 里的“模型 vs agent 归一化值”**：`delivery/CTN-log/final-20261213-dsh/report.txt`（或 `-pi`）。每题一块（`q01 ...` 开始），上半是改变，下半是归一化值（0–1）。
2. **store 里的纯模型回答**：用 bundle 还原独立 git 仓库，分支 `final-20261213-<harness>-<qNN>-acceptor`：
   ```
   git clone delivery/CTN-store.bundle CTN-store
   git -C CTN-store branch -a | Select-String acceptor
   git -C CTN-store show final-20261213-dsh-q01-acceptor:model-out.txt
   git -C CTN-store notes list
   ```
   同分支有 `context/`、`context_order.txt`、`prompt_order.txt`、`system_prompt.txt`、`prepare.jsonl`、`meta.json`。

## 结果概览

- 150 行 = 50 题 × (dsh / pi / none)；配对 50/50，无重复/冲突。
- Ya：dsh **47/50**、pi **48/50**、纯模型基线 **0/50**（导师口径：纯模型就是基线；acceptor 无工具无仓库，取不出补丁记 Ya=0）。
- 网络锁：100/100 次 harness 运行探针通过（外网全 000、只通模型端点）；150 行审计 0 异常。
- 判分：官方 `tests/test.sh` + 全新镜像重放；98 个判分日志（95 PASSED / 3 tests_failed）；另 2 条空补丁是 harness 崩溃。
- 非通过行：q22/q24 的 dsh 原生崩溃（`std::system_error`，空补丁，重跑一次仍崩）；q34 dsh/pi 都 tests_failed；q48 pi tests_failed（dsh 通过）。
- 指标：Ytime = agent 解题墙钟毫秒（另存 `notes.modelMs`）；Ytok = 模型输出 token 之和；纯模型行 Ytime/Ytok = null。

`runs.jsonl` 一行一次运行；字段与判分/attempt rule/审计口径见 `口径.md`。逐题表见交付包 README（或 `SWE-50题-交付-20261214.zip`）。
