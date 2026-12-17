# CTN 实验数据

从 `Agent-` 目录运行命令。新实验在 `runs/`，历史实验在 `archive/`。隐藏的 Git 文件要保留。

| 想查看什么 | 打开哪里 |
|---|---|
| 最近运行了哪些实验 | `runs/` |
| 这次实验的所有结果 | 实验目录里的 `results.jsonl` |
| 某道题的答案和运行日志 | 实验目录里的 `q01/` |

一次实验的目录名是 `<时间>_<类型>_<Agent>`，例如 `20261217-160741_deepsearch_dsh`。同一次运行包含多个 Agent 时，名称不写 Agent，题目下再分 `pi/`、`dsh/`。逐轮实验再分 `A`–`D` 和重复编号。

`q01/snapshot/` 是 Git 工作区，内部文件名与原来一致。`q01/prepare.jsonl` 和 `q01/context/` 指向这份工作区。仓库、会话和工作现场在 `_internal/`。旧实验如果没有 `_internal/store/`，仓库仍在原来的 `store/`。

| 归档 | 内容 |
|---|---|
| `archive/deepsearch/legacy/` | 两组各 50 题的脱敏快照、索引、历史评分与报告 |
| `archive/deepsearch/dsh-legacy/` | 旧 DSH 实验工作目录及会话，仅在本地保留 |
| `archive/record/legacy/` | 旧版单题仓库 |
| `archive/swe/delivery/` | 历史交付的 150 条记录、Git bundle 和原有报告。文档中的旧路径按归档时的布局保留 |
| `archive/log/` | 旧报告 |

```powershell
node CTN/ctn.ts -C CTN/data/runs/<实验目录> history <分支>
node CTN/ctn.ts -C CTN/data/archive/record/legacy look log --oneline
```

新采集的记录、临时工作区和会话可能包含敏感内容，默认不进入代码仓库。归档的旧报告只供查阅。原始题库、题单、模型和实验脚本仍由 Lab 管理。
