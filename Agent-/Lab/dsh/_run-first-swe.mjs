/**
 * 实验的启动命令。
 *
 * 题面来自 CALC_PROMPT，卸哪些插件来自重复的 --patch。
 * 标准输出只留一行 { Ytime, Ytok }。Agent 的补丁写到工作目录的 agent.patch。
 */

import { spawn } from "node:child_process";
import { appendFileSync, cpSync, createWriteStream, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  gitDiff,
  labRoot,
  loadDotEnv,
  materializeRepo,
  patchesFromArgv,
  readInstance,
  readSessionLog,
  runProcess,
  sessionLogsSince,
  taskText,
  tokenTotal,
} from "./swe-common.mjs";
import { firstSweDir } from "../../CTN/file_system/location.ts";

const started = Date.now();
const env = loadDotEnv();
const patches = patchesFromArgv(process.argv.slice(2)).map((file) => resolve(file));
const item = readInstance(env.CALC_TASK_ID || "");
const prompt = env.CALC_PROMPT || taskText(item);
const work = env.CALC_PROMPT ? process.cwd() : firstSweDir(item.instance_id, String(started));

mkdirSync(work, { recursive: true });
writeFileSync(join(work, "instance.json"), JSON.stringify({
  instance_id: item.instance_id,
  docker_image: item.docker_image,
  repo: item.repo,
  base_commit: item.base_commit,
}, null, 2));

const repoDir = join(work, "repo");
let ytok = 0;
let exitCode = 1;

process.stderr.write(`题目 ${item.instance_id}，卸载补丁 ${patches.length} 个\n`);
note(`${env.CALC_COMBINATION || "standalone"} 开始`);
try {
  const pristine = env.SWE_PRISTINE_ROOT ? join(env.SWE_PRISTINE_ROOT, item.instance_id) : env.SWE_PRISTINE;
  if (pristine) {
    const cloned = runProcess("git", [
      "-c", "core.autocrlf=false",
      "-c", "core.filemode=false",
      "clone", "--local", pristine, repoDir,
    ], { timeoutMs: 600_000 });
    if (cloned.status !== 0) {
      throw new Error(`无法克隆干净仓库：${(cloned.stderr || cloned.stdout).trim()}`);
    }
  } else {
    await materializeRepo(item, repoDir);
  }
  assertClean(repoDir);
  exitCode = await runAgent(repoDir, prompt, patches, env);
  ytok = readTokens(labRoot, started);
  writeFileSync(join(work, "agent.patch"), gitDiff(repoDir));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  writeFileSync(join(work, "run-error.txt"), `${message}\n`);
  writeFileSync(join(work, "agent.patch"), "");
} finally {
  const ytime = Math.round((Date.now() - started) / 1000);
  writeProduced(join(work, "dsh.jsonl"), env.CALC_CONTEXT_OUT, (env.CALC_NODE_LIST || "").split(",").filter((name) => name !== ""));
  process.stdout.write(`${JSON.stringify({ Ytime: ytime, Ytok: ytok })}\n`);
  copyArtifacts(work, env);
  note(`${env.CALC_COMBINATION || "standalone"} 结束 exit=${exitCode} Ytime=${ytime} Ytok=${ytok}`);
}

process.exit(exitCode);

function runAgent(cwd, task, patchFiles, childEnv) {
  const args = [join(labRoot, "run.mjs"), "--profile", "headless"];
  for (const file of patchFiles) {
    args.push("--patch", file);
  }
  args.push("--json", "--permission-mode", "workspace-write", "-");
  const gitEnv = {
    ...childEnv,
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "core.autocrlf",
    GIT_CONFIG_VALUE_0: "false",
    GIT_CONFIG_KEY_1: "core.filemode",
    GIT_CONFIG_VALUE_1: "false",
  };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: gitEnv,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout = join(work, "dsh.jsonl");
    const stderr = join(work, "dsh-stderr.log");
    const out = createWriteStream(stdout);
    const err = createWriteStream(stderr);
    child.stdout.pipe(out);
    child.stderr.pipe(err);
    child.stdin.write(task);
    child.stdin.end();
    child.on("error", () => resolve(1));
    child.on("exit", (code) => {
      out.end();
      err.end();
      resolve(code ?? 1);
    });
  });
}

function assertClean(repoDir) {
  const status = runProcess("git", ["-c", "core.autocrlf=false", "-c", "core.filemode=false", "status", "--porcelain"], {
    cwd: repoDir,
    timeoutMs: 120_000,
  });
  if (status.status !== 0) {
    throw new Error(`git status 失败：${status.stderr.trim()}`);
  }
  if (status.stdout.trim()) {
    throw new Error(`仓库拷贝不是干净的：\n${status.stdout.slice(0, 500)}`);
  }
}

function note(line) {
  if (!env.SWE_PROGRESS) {
    return;
  }
  appendFileSync(env.SWE_PROGRESS, `${new Date().toISOString()} ${line}\n`);
}

function readTokens(home, sinceMs) {
  let total = 0;
  for (const file of sessionLogsSince(home, sinceMs)) {
    total += tokenTotal(readSessionLog(file));
  }
  return total;
}

const TOOL_NODE = {
  web_search: "Zt",
  web_fetch: "Zt",
  "tool:web_search": "Zt",
  "tool:web_fetch": "Zt",
  pwsh: "Za",
  "tool:pwsh": "Za",
};

function writeProduced(jsonlPath, outDir, nodeList) {
  if (!outDir) {
    return;
  }
  mkdirSync(outDir, { recursive: true });
  let text = "";
  try {
    text = readFileSync(jsonlPath, "utf8");
  } catch {
    text = "";
  }
  const buckets = new Map();
  const other = [];
  const model = [];
  const lines = text.split(/\r?\n/).filter((line) => line !== "");
  for (let index = 0; index < lines.length; index += 1) {
    let row;
    try {
      row = JSON.parse(lines[index]);
    } catch {
      other.push(lines[index]);
      continue;
    }
    if (row.type === "tool_call" && typeof row.tool === "string") {
      let chunk = lines[index];
      if (index + 1 < lines.length) {
        try {
          const next = JSON.parse(lines[index + 1]);
          if (next.type === "tool_result" && next.callId === row.callId) {
            chunk += `\n${lines[index + 1]}`;
            index += 1;
          }
        } catch {
          // 下一行不是这条调用的结果
        }
      }
      const node = TOOL_NODE[row.tool];
      if (node) {
        buckets.set(node, `${buckets.get(node) || ""}${chunk}\n`);
      } else {
        other.push(chunk);
      }
      continue;
    }
    if (row.type === "thinking" || row.type === "text") {
      model.push(lines[index]);
      continue;
    }
    other.push(lines[index]);
  }
  const nodes = nodeList.length > 0 ? nodeList : [...buckets.keys()];
  for (const node of nodes) {
    const body = node === "original" ? model.join("\n") : (buckets.get(node) || "");
    writeFileSync(join(outDir, `${node}.txt`), body === "" || body.endsWith("\n") ? body : `${body}\n`);
  }
  writeFileSync(join(outDir, "other.txt"), other.length === 0 ? "" : `${other.join("\n")}\n`);
}

function copyArtifacts(dir, childEnv) {
  if (!childEnv.SWE_LOG_DIR || !childEnv.CALC_COMBINATION) {
    return;
  }
  const dest = join(childEnv.SWE_LOG_DIR, childEnv.CALC_COMBINATION);
  mkdirSync(dest, { recursive: true });
  for (const name of ["agent.patch", "dsh-stderr.log", "instance.json", "run-error.txt"]) {
    try {
      cpSync(join(dir, name), join(dest, name));
    } catch {
      // 这次运行没有留下该文件
    }
  }
}
