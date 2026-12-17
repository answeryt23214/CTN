/**
 * 宿主侧提交者包装：CTN 把它当 proposer 命令拉起，它把真正的适配器放进 agent 容器里跑。
 *
 * CTN 给：CTN_MODE=proposer、CTN_TASK=题面。
 * 整轮入口给：SWE_CONTAINER（容器名）、SWE_HARNESS（dsh|pi）、SWE_REPO_DIR（容器内仓库）、
 * SWE_BASE_SHA、SWE_PATCH_OUT / SWE_EVENT_OUT（宿主侧落盘位置）、SWE_AGENT_TIMEOUT_S。
 *
 * 流程：docker exec 跑适配器（容器内 timeout 兜底，官方同款预算-60 秒）→ 结束后清残留进程 →
 * 官方方式取补丁（适配器被超时杀掉也能取到）→ docker cp 把补丁/事件/指标抄回宿主。
 * 适配器的 CTN 协议行原样转发到 stdout。
 */
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

if (process.env.CTN_NATIVE === "1") {
  process.stderr.write("逐轮干预由宿主 dsh.mjs / pi.mjs 执行，容器包装不再单独采集。\n");
  process.exit(0);
}

const container = process.env.SWE_CONTAINER;
const harness = process.env.SWE_HARNESS;
const repoDir = process.env.SWE_REPO_DIR;
const baseSha = process.env.SWE_BASE_SHA;
const patchOut = process.env.SWE_PATCH_OUT;
const eventOut = process.env.SWE_EVENT_OUT;
const task = process.env.CTN_TASK ?? "";
const budgetS = Number(process.env.SWE_AGENT_TIMEOUT_S ?? 3000);

if (process.env.CTN_MODE !== "proposer" || !container || !harness || !repoDir || !baseSha || task === "") {
  process.stderr.write("proposer-container 需要 CTN_MODE/CTN_TASK/SWE_CONTAINER/SWE_HARNESS/SWE_REPO_DIR/SWE_BASE_SHA\n");
  process.exit(1);
}

const outHost = dirname(patchOut);
mkdirSync(outHost, { recursive: true });

const innerEnv = {
  CTN_MODE: "proposer",
  CTN_TASK: task,
  SWE_WORKSPACE: repoDir,
  SWE_BASE_SHA: baseSha,
  SWE_PATCH_OUT: "/tmp/out/agent.patch",
  SWE_EVENT_OUT: "/tmp/out/events.jsonl",
  SWE_AGENT_TIMEOUT_S: String(budgetS),
  DSH_TELEMETRY_DISABLED: "1",
};
for (const key of ["DEEPSEEK_API_KEY", "SWE_PI_MODEL", "SWE_PI_THINKING"]) {
  if (process.env[key]) {
    innerEnv[key] = process.env[key];
  }
}
const execArgs = ["exec"];
for (const [key, value] of Object.entries(innerEnv)) {
  execArgs.push("-e", `${key}=${value}`);
}
execArgs.push(container, "bash", "-c",
  `mkdir -p /tmp/out && timeout -k 30 ${Math.max(budgetS - 60, 60)} /opt/agent/node/node /opt/agent/${harness}/run-one-swe.mjs`);

const code = await new Promise((resolve) => {
  const child = spawn("docker", execArgs, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  child.stdout.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  child.on("error", (err) => {
    process.stderr.write(`docker exec 失败：${err.message}\n`);
    resolve(1);
  });
  child.on("exit", (exitCode) => resolve(exitCode ?? 1));
});

// 清掉可能还活着的 agent 进程（超时被杀时 run.mjs 的子进程可能残留）。
spawnSync("docker", ["exec", container, "bash", "-c",
  "pkill -f 'dsh/lib/bin.js' 2>/dev/null; pkill -f 'pi-coding-agent' 2>/dev/null; sleep 1; true"], { windowsHide: true });

// 官方方式取补丁，覆盖适配器自己写的那份（两者内容一致，以这份为准）。
spawnSync("docker", ["exec", container, "bash", "-c",
  `cd ${repoDir} && rm -f .git/index.lock 2>/dev/null; git add -A 2>/dev/null; git diff --cached --binary --no-color > /tmp/out/agent.patch 2>/dev/null; git diff --cached --name-status > /tmp/out/changed-files.txt 2>/dev/null; git reset -q 2>/dev/null; true`], { windowsHide: true, timeout: 300_000 });

// 抄回宿主。
spawnSync("docker", ["cp", `${container}:/tmp/out/.`, outHost], { windowsHide: true, timeout: 300_000 });
// 过滤运行时垃圾：镜像自带未跟踪文件（如 appendonlydir/）与 agent 跑测试生成的日志/缓存，
// 否则它们会被收进 patch，在判分镜像里因“已存在”导致 apply 失败。只保留源码改动。
filterCaptured();
if (eventOut && existsSync(join(outHost, "events.jsonl")) && join(outHost, "events.jsonl") !== eventOut) {
  copyFileSync(join(outHost, "events.jsonl"), eventOut);
}
if (!existsSync(patchOut)) {
  writeFileSync(patchOut, "");
}
process.exit(code);

/** 从 patch 中剔除运行时文件段落，并把换行统一成 LF。 */
function filterCaptured() {
  const baselineFile = process.env.SWE_BASELINE_UNTRACKED;
  const baseline = new Set();
  if (baselineFile && existsSync(baselineFile)) {
    for (const line of readFileSync(baselineFile, "utf8").split(/\r?\n/)) {
      if (line.trim() !== "") {
        baseline.add(line.trim());
      }
    }
  }
  const RUNTIME = [
    /^appendonlydir\//, /\.aof$/, /\.rdb$/, /\.log$/, /\.pid$/,
    /^logs?\//, /^coverage\//, /^\.nyc_output\//, /^__pycache__\//, /^\.pytest_cache\//,
    /^config\.json$/, /^test-results\//, /^playwright-report\//, /^node_modules\//,
  ];
  const isRuntime = (path, isNew) => baseline.has(path) || (isNew && RUNTIME.some((re) => re.test(path)));
  if (existsSync(patchOut)) {
    const text = readFileSync(patchOut, "utf8").replace(/\r\n/g, "\n");
    const sections = [];
    let current = null;
    for (const line of text.split("\n")) {
      if (line.startsWith("diff --git ")) {
        if (current !== null) {
          sections.push(current);
        }
        current = [line];
        continue;
      }
      if (current !== null) {
        current.push(line);
      }
    }
    if (current !== null) {
      sections.push(current);
    }
    const kept = [];
    let dropped = 0;
    for (const section of sections) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(section[0]);
      const isNew = section.some((line) => line.startsWith("new file mode"));
      if (match === null) {
        kept.push(...section);
        continue;
      }
      if (isRuntime(match[1], isNew) || isRuntime(match[2], isNew)) {
        dropped += 1;
        continue;
      }
      kept.push(...section);
    }
    const body = kept.join("\n").replace(/\n+$/u, "");
    writeFileSync(patchOut, body === "" ? "" : `${body}\n`);
    if (dropped > 0) {
      process.stderr.write(`已从补丁里过滤运行时文件 ${dropped} 个（如 appendonlydir/ 日志/缓存）\n`);
    }
  }
  const changed = join(outHost, "changed-files.txt");
  if (existsSync(changed)) {
    const kept = readFileSync(changed, "utf8").split(/\r?\n/).filter((line) => line !== "").filter((line) => {
      const parts = line.split("\t");
      const path = parts[parts.length - 1] ?? "";
      return !isRuntime(path, String(parts[0] ?? "").startsWith("A"));
    });
    writeFileSync(changed, kept.length === 0 ? "" : `${kept.join("\n")}\n`);
  }
}