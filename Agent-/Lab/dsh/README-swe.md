# SWE 数据产线运行说明（官方 V2 锁定协议）

本产线按 SWE-bench Pro **V2 锁定协议**跑成对数据：每道题纯模型（CTN 内部 acceptor）、dsh、pi 各一遍，
记录 `Ya`（官方判分 0/1）、`Ytime`（agent 墙钟毫秒）、`Ytok`（输出 token）。agent 在官方镜像容器里跑，
外网全断、只通模型端点、联网工具关闭；判分在全新镜像重放补丁 + 官方 `test.sh`。

## 一次性准备

1. **Docker Desktop** 引擎运行中（Server ≥ 29）。数据盘建议放 D 盘。
2. **官方仓库**克隆到 CTN 同级目录（或设 `SWE_OFFICIAL_ROOT`）：
   ```powershell
   git -c core.autocrlf=false clone https://github.com/scaleapi/SWE-bench_Pro-os D:\agent_model_harness\SWE-bench_Pro-os
   ```
   已克隆的务必 `git config core.autocrlf false` 后 `git rm --cached -r -q . && git reset --hard -q` 重检出，
   否则 `test.sh`/补丁是 CRLF，Linux 容器里必坏。
3. **VPN** 开着（拉 ghcr 镜像、push 需要）。
4. **Linux 运行时卷** `ctn-agent-runtime`（node 24 + dsh/pi 的 Linux 依赖）。重建：
   ```powershell
   docker volume create ctn-agent-runtime
   docker run --rm -v ctn-agent-runtime:/rt -v "D:\agent_model_harness\CTN\Agent-\Lab:/src:ro" node:24-slim bash -c 'set -e; mkdir -p /rt/node /rt/dsh /rt/pi /rt/swe /rt/pi/home; cp /usr/local/bin/node /rt/node/node; cp /src/dsh/package.json /src/dsh/package-lock.json /src/dsh/run.mjs /src/dsh/run-one-swe.mjs /src/dsh/baseline-headless.yml /src/dsh/swe-headless.patch.yml /rt/dsh/; cp -r /src/dsh/profiles /rt/dsh/profiles; cp /src/pi/package.json /src/pi/package-lock.json /src/pi/run.mjs /src/pi/run-one-swe.mjs /rt/pi/; cp /src/pi/home/auth.json /src/pi/home/models-store.json /rt/pi/home/; cp /src/swe/swe-common.mjs /src/swe/model-call.mjs /rt/swe/; cd /rt/dsh && npm ci --omit=dev --no-audit --no-fund; cd /rt/pi && npm ci --omit=dev --no-audit --no-fund; echo PREP_OK'
   ```
   改了 `Lab/dsh/run-one-swe.mjs`、`Lab/pi/run-one-swe.mjs`、`swe-common.mjs` 后，要 `docker cp` 同步进卷
   （起一个挂卷的临时容器 `docker cp 文件 容器:/opt/agent/...`），否则容器里跑的还是旧版。
5. **密钥**：`Agent-/.env` 的 `DEEPSEEK_API_KEY`（已被 gitignore）。`loadEnv` 会自动去引号。
6. **Node**：宿主跑入口用 `D:\node\node.exe`（v24.11.1，dsh 要求 ≥24.9；PATH 默认 v22 不够）。

## 运行

**推荐用包装脚本**（自动补全 git/node/docker 的 PATH；豆包沙箱会话的默认 PATH 缺这些，直接跑会报「store 还没有可分支的提交」或找不到 docker）：
```powershell
pwsh -File D:\agent_model_harness\CTN\Agent-\Lab\swe\run-swe.ps1 --verify --run verify-20261210
```
等价的手动方式（先补 PATH）：
```powershell
$env:Path = "D:\Git\cmd;D:\node;C:\Program Files\Docker\Docker\resources\bin;" + $env:Path
cd D:\agent_model_harness\CTN\Agent-\Lab\swe
& D:\node\node.exe run-swe.mjs --verify                 # 10 道验证题
& D:\node\node.exe run-swe.mjs --indices 26 --run 名字  # 指定样本下标（q27=26）
& D:\node\node.exe run-swe.mjs --all                    # 全部 50 题
```
可选：`--harnesses dsh,pi`、`--limit N`、`--keep-containers`（调试留容器）、`--cross-check`（自写判分器交叉核对）。
网络锁与转发器由入口幂等自建（`ctn-lock` / `ctn-net-lock`），无需手动起。

## 每题流程

1. 拉镜像（本地没有则 pull，需 VPN）。
2. 起锁网 agent 容器（internal 网络 + `--add-host api.deepseek.com:转发器IP` + 运行时卷）。
3. **探针**：外网必断、模型端点必达、git 历史无修复提交、remote 为空；不过即停该题。
4. `ctn pair`：先跑纯模型基线（宿主、无工具），再经 `proposer-container.mjs` 把 dsh/pi 适配器放进容器跑
   （容器内 `timeout -k 30 2940` 兜底，预算 3000s）。
5. 官方方式取补丁（`git add -A; git diff --cached --binary; git reset`），抄回宿主。
6. **官方判分**：全新容器重放补丁 + 官方 `tests/test.sh` → `reward.txt`。
7. `ctn judge` 两侧提交；行追加到 `runs/<runId>/runs.jsonl`。

## 产物与归档

- `runs/<runId>/`：`runs.jsonl`、`summary.json`、每题 `qNN-task.txt`、`qNN-<harness>/{agent.patch, events.jsonl,
  metrics.json, probe.json, row.json, ctn-pair.log, grade/{reward.txt,output.json,test-sh.log,replay.json}}`、
  `acceptor/{answer.txt, acceptor.patch, row.json}`。
- **CTN log/store 正式运行全部保留**：`CTN/log/<runId>-<harness>/report.txt`（归一化差异度量）、
  `CTN/store` 的 `<runId>-<harness>-qNN-{acceptor,proposer}` 分支（两边回答）。这是课题要的 harness 差异数据。
- 注意：report 里 proposer 耗时不是真实墙钟，`Ytime` 用适配器自记值。

## 磁盘

50 题镜像 >150GB，必须**拉一批、判完、删一批**。单题镜像 3–7GB。判分容器用完即删；agent 容器默认用完即删
（`--keep-containers` 才留）。定期 `docker image rm` 已判完的题镜像、`docker builder prune` 清构建缓存（删前确认）。

## 排查

- 探针 `externalReachable` 非空 → 网络锁漏了，检查转发器/内部网络；`modelEndpoint=000` → 转发器没起或域名没钉住。
- 判分 `patch_apply_failed` → 补丁与镜像 base 不符（多为 CRLF 或 base 漂移）。
- 纯模型 `no_patch_in_answer` → 它输出了工具调用块/没写补丁，是合法基线（无仓库访问），不是 bug。
- dsh 起不来 → 确认运行时卷里是 Linux 依赖、宿主入口用 `D:\node\node.exe`。