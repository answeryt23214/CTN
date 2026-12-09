// 唯一的命令行入口。先确定仓库目录，再执行子命令。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { flushNormalize, publishReport, useRun, currentRun } from "./diff/normalize.ts";
import { judge } from "./file_system/judge.ts";
import { flushRuns, startPair, type PairRunResult, type RunMode } from "./file_system/pair.ts";
import { ctnRoot, mainStoreDir } from "./file_system/location.ts";
import { callModel } from "./model/model_runtime/call_model.ts";
import { collect, turnText } from "./model/model_runtime/model_main.ts";
import { turnFromPayload } from "./model/model_runtime/blocks.ts";
import { beginObservation, observeLine, recordTask } from "./runner/observe.ts";

const usage = `用法: ctn [-C <目录>] <子命令>

子命令: init prepare accept judge look compare values normalize pair

pair 在没有仓库时失败。先运行 ctn init。
pair 用法: ctn pair --question <序号> (--task <原文> | --task-file <路径>) --model-interface <接口> --model <模型> --base-url <根地址> --max-tokens <上限> --reasoning-effort <off|low|high|max> --api-key-env <环境变量> [--run <编号>] [--ground-truth <标准答案>] [--ground-truth-set] -- <命令>
`;

type StreamResult = Pick<PairRunResult, "answer" | "error" | "plugins" | "contextAdded">;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let index = 0;
  let root = dirname(fileURLToPath(import.meta.url));
  while (index < argv.length && argv[index] === "-C") {
    const next = argv[index + 1];
    if (next === undefined) {
      fail("-C 后面需要目录");
    }
    root = resolve(next);
    index += 2;
  }
  process.env.CTN_ROOT = root;
  process.chdir(root);
  const command = argv[index];
  const rest = argv.slice(index + 1);
  if (command === undefined || command === "--help") {
    console.log(usage);
    return;
  }
  process.argv = [process.execPath, "ctn", ...rest];
  switch (command) {
    case "init": {
      const mod = await import("./file_system/init.ts");
      mod.initStore();
      return;
    }
    case "prepare": {
      const mod = await import("./node/write.ts");
      mod.main();
      return;
    }
    case "accept": {
      const mod = await import("./file_system/save.ts");
      mod.main();
      return;
    }
    case "judge": {
      const mod = await import("./file_system/judge.ts");
      mod.main();
      return;
    }
    case "look": {
      const mod = await import("./file_system/look.ts");
      mod.main();
      return;
    }
    case "compare": {
      const mod = await import("./diff/compare.ts");
      mod.main();
      return;
    }
    case "values": {
      const mod = await import("./diff/values.ts");
      mod.main();
      return;
    }
    case "normalize": {
      const mod = await import("./diff/normalize.ts");
      mod.main();
      return;
    }
    case "pair":
      await runPair(rest);
      return;
    default:
      fail(`未知子命令: ${command}\n\n${usage}`);
  }
}

async function runPair(args: string[]): Promise<void> {
  const split = args.indexOf("--");
  if (split < 0 || split === args.length - 1) {
    fail("用法: ctn pair --question <序号> (--task <原文> | --task-file <路径>) --model-interface <接口> --model <模型> --base-url <根地址> --max-tokens <上限> --reasoning-effort <off|low|high|max> --api-key-env <环境变量> [--run <编号>] [--ground-truth <标准答案>] [--ground-truth-set] -- <命令>");
  }
  const { values } = parseArgs({
    args: args.slice(0, split),
    options: {
      question: { type: "string" },
      title: { type: "string" },
      task: { type: "string" },
      "task-file": { type: "string" },
      "ground-truth": { type: "string" },
      "ground-truth-set": { type: "boolean" },
      "model-interface": { type: "string" },
      model: { type: "string" },
      "base-url": { type: "string" },
      "max-tokens": { type: "string" },
      "reasoning-effort": { type: "string" },
      "api-key-env": { type: "string" },
      run: { type: "string" },
    },
  });
  if (values.question === undefined) {
    fail("pair 需要 --question");
  }
  const question = Number(values.question);
  if (!Number.isInteger(question) || question < 1) {
    fail("--question 必须是正整数");
  }
  if (values.task !== undefined && values["task-file"] !== undefined) {
    fail("--task 和 --task-file 只能给一个");
  }
  const task = values.task ?? (values["task-file"] === undefined ? undefined : readFileSync(values["task-file"], "utf8"));
  if (task === undefined) {
    fail("pair 需要 --task 或 --task-file");
  }
  const title = values.title ?? `第 ${question} 题`;
  const requestedRun = values.run;
  if (requestedRun !== undefined) {
    useRun(requestedRun);
  }
  const runId = currentRun();
  const modelCall = modelCallFrom(values);
  const command = args.slice(split + 1);
  const root = emptyRoot();
  const plugins: string[] = [];
  let acceptorCommit: string | null = null;
  let proposerCommit: string | null = null;
  let acceptorAnswer = "";
  let proposerAnswer = "";
  startPair({
    question,
    title,
    task,
    runId,
    plugins,
    root,
    run: (mode) => mode === "acceptor" ? runAcceptor(task, plugins, modelCall) : readFrontend(mode, task, command, plugins),
    onAccepted: (result) => {
      const text = result.error.length > 0 ? result.error : result.answer;
      if (result.mode === "acceptor") {
        acceptorCommit = result.commit;
        acceptorAnswer = text;
        return;
      }
      proposerCommit = result.commit;
      proposerAnswer = text;
    },
  });
  await flushRuns();
  await flushNormalize();
  publishReport();
  const groundTruth = values["ground-truth"];
  const asSet = values["ground-truth-set"] === true;
  const acceptorGrade = await grade(acceptorCommit, acceptorAnswer, "纯模型", groundTruth, asSet);
  const proposerGrade = await grade(proposerCommit, proposerAnswer, "插件", groundTruth, asSet);
  process.stdout.write(`acceptor ${acceptorCommit ?? ""}\n`);
  process.stdout.write(`proposer ${proposerCommit ?? ""}\n`);
  process.stdout.write(`${scoreLine("acceptor-score", acceptorGrade)}\n`);
  process.stdout.write(`${scoreLine("proposer-score", proposerGrade)}\n`);
  process.stdout.write("--- acceptor\n");
  process.stdout.write(acceptorAnswer.endsWith("\n") || acceptorAnswer.length === 0 ? acceptorAnswer : `${acceptorAnswer}\n`);
  process.stdout.write("--- proposer\n");
  process.stdout.write(proposerAnswer.endsWith("\n") || proposerAnswer.length === 0 ? proposerAnswer : `${proposerAnswer}\n`);
}

function scoreLine(label: string, score: number | null): string {
  return score === null ? label : `${label} ${score}`;
}

async function grade(
  commit: string | null,
  answer: string,
  label: string,
  groundTruth: string | undefined,
  asSet: boolean,
): Promise<number | null> {
  if (groundTruth !== undefined) {
    const passed = matchesGroundTruth(answer, groundTruth, asSet);
    if (commit !== null && commit.length > 0) {
      judge({
        commit,
        score: passed ? 1 : 0,
        assertion: groundTruth,
        passed,
      });
    }
    return passed ? 1 : 0;
  }
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    return null;
  }
  const score = await askScore(label, answer);
  if (score !== null && commit !== null && commit.length > 0) {
    judge({
      commit,
      score,
      assertion: null,
      passed: null,
    });
  }
  return score;
}

function matchesGroundTruth(answer: string, truth: string, asSet: boolean): boolean {
  const haystack = answer.toLowerCase();
  const parts = asSet
    ? truth.split(",").map((part) => part.trim()).filter((part) => part.length > 0)
    : [truth.trim()];
  if (parts.length === 0) {
    return false;
  }
  return parts.every((part) => haystack.includes(part.toLowerCase()));
}

function askScore(label: string, text: string): Promise<number | null> {
  process.stderr.write(`\n${label}的回答:\n${text}\n给${label}打分（数字，直接回车跳过）: `);
  const prompts = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    prompts.once("line", (line) => {
      prompts.close();
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        resolve(null);
        return;
      }
      const score = Number(trimmed);
      if (!Number.isFinite(score)) {
        process.stderr.write("分数必须是数字，这一边不打。\n");
        resolve(null);
        return;
      }
      resolve(score);
    });
  });
}

function emptyRoot(): string {
  const store = mainStoreDir();
  if (!existsSync(joinGit(store))) {
    fail("还没有仓库。先运行 ctn init");
  }
  const head = git(store, ["rev-parse", "--verify", "HEAD"]);
  if (head.status !== 0) {
    fail("store 还没有可分支的提交");
  }
  const roots = git(store, ["rev-list", "--max-parents=0", "HEAD"]);
  const first = roots.stdout.split("\n").map((line) => line.trim()).find((line) => line.length > 0);
  if (roots.status !== 0 || first === undefined) {
    fail("store 还没有可分支的提交");
  }
  return first;
}

function joinGit(store: string): string {
  return join(store, ".git");
}

interface ModelCall {
  interfaceName: string;
  model: string;
  baseUrl: string;
  maxTokens: number;
  reasoningEffort: string;
  apiKeyEnv: string;
}

function modelCallFrom(values: Record<string, string | boolean | undefined>): ModelCall {
  const interfaceName = requiredText(values, "model-interface");
  const model = requiredText(values, "model");
  const baseUrl = requiredText(values, "base-url");
  const maxTokens = Number(requiredText(values, "max-tokens"));
  if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
    fail("--max-tokens 必须是正整数");
  }
  const reasoningEffort = requiredText(values, "reasoning-effort");
  if (!["off", "low", "high", "max"].includes(reasoningEffort)) {
    fail("--reasoning-effort 只能是 off、low、high、max");
  }
  return {
    interfaceName,
    model,
    baseUrl,
    maxTokens,
    reasoningEffort,
    apiKeyEnv: requiredText(values, "api-key-env"),
  };
}

function requiredText(values: Record<string, string | boolean | undefined>, name: string): string {
  const value = values[name];
  if (typeof value !== "string" || value.length === 0) {
    fail(`pair 需要 --${name}`);
  }
  return value;
}

async function runAcceptor(task: string, plugins: string[], modelCall: ModelCall): Promise<StreamResult> {
  const apiKey = process.env[modelCall.apiKeyEnv];
  if (apiKey === undefined || apiKey.length === 0) {
    throw new Error(`需要环境变量 ${modelCall.apiKeyEnv}`);
  }
  const card = {
    interface: modelCall.interfaceName,
    model: modelCall.model,
    base_url: modelCall.baseUrl,
    api_key_env: modelCall.apiKeyEnv,
    stream: true,
    parameters: {
      max_tokens: modelCall.maxTokens,
      reasoning_effort: modelCall.reasoningEffort,
    },
  };
  const observation = beginObservation(plugins);
  recordTask(observation, task);
  const started = Date.now();
  const raw = await callModel(card, {
    messages: [{ role: "user", content: task }],
    apiKey,
  });
  const result = await collect(card, raw);
  const text = turnText(result) ?? "";
  if (text.length === 0) {
    throw new Error("模型响应没有文本");
  }
  const usage = turnFromPayload(result)?.usage?.output;
  observeLine(observation, {
    type: "model",
    plugin: "llm",
    text,
    timeMs: Date.now() - started,
    outputTokens: typeof usage === "number" ? usage : null,
  });
  observation.answer = text;
  return {
    answer: text,
    error: "",
    plugins: [],
    contextAdded: observation.contextAdded,
  };
}

async function readFrontend(mode: RunMode, task: string, command: string[], plugins: string[]): Promise<StreamResult> {
  const [file, ...args] = command;
  if (file === undefined) {
    throw new Error("pair 缺少要运行的命令");
  }
  const child = spawn(file, args, {
    env: {
      ...process.env,
      CTN_MODE: mode,
      CTN_TASK: task,
      CTN_ROOT: ctnRoot(),
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stderr.on("data", (chunk: Buffer) => {
    process.stderr.write(chunk);
  });
  const lines = createInterface({ input: child.stdout });
  const exited = new Promise<number>((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
  const observation = beginObservation(plugins);
  recordTask(observation, task);
  for await (const line of lines) {
    const record = parseLine(line);
    if (record === null) {
      continue;
    }
    observeLine(observation, record);
  }
  const code = await exited;
  if (code !== 0) {
    throw new Error(`前端以状态 ${code} 退出`);
  }
  return {
    answer: observation.answer,
    error: observation.error,
    plugins: [],
    contextAdded: observation.contextAdded,
  };
}

function parseLine(line: string): Record<string, unknown> | null {
  if (line.trim().length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

function git(cwd: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? result.error?.message ?? "",
  };
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
