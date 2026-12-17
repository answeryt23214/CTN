// 兼容单题 JSONL 适配器。只启动传入的 Agent，整题保存一个快照。
import { spawn } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { accept } from "../file_system/accept.ts";
import { judge } from "../file_system/judge.ts";
import { ctnDir, ctnRoot, experimentDir, experimentName, mainStoreDir, openExperiment, publishQuestionView, questionDir, stamp, withStore } from "../file_system/location.ts";
import { createWorktree } from "../file_system/worktree.ts";
import { traceRoot } from "../trace/store.ts";
import { beginObservation, observeLine, recordTask } from "./observe.ts";

export async function recordAgent(args: string[]): Promise<void> {
  const split = args.indexOf("--");
  if (split < 0 || split === args.length - 1) throw Error("record 需要在 -- 后指定 Agent 命令");
  const { values } = parseArgs({
    args: args.slice(0, split),
    options: {
      question: { type: "string" },
      task: { type: "string" },
      "task-file": { type: "string" },
      "ground-truth": { type: "string" },
      "ground-truth-set": { type: "boolean" },
      run: { type: "string" },
      agent: { type: "string" },
    },
  });
  const question = Number(values.question);
  if (!Number.isSafeInteger(question) || question < 1) throw Error("--question 必须是正整数");
  if ((values.task === undefined) === (values["task-file"] === undefined))
    throw Error("请提供 --task 或 --task-file 其中一项");
  const task = values.task ?? readFileSync(values["task-file"]!, "utf8");
  if (!task.trim()) throw Error("题目不能为空");
  const run = values.run ?? String(Date.now());
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(run) || run.includes(".."))
    throw Error("运行编号格式无效");
  const agent = values.agent;
  if (!process.env.CTN_ROOT || process.env.CTN_ROOT === ctnDir) {
    if (/^(legacy|default)$/i.test(run)) throw Error("该编号用于历史数据或默认工作区，请换一个编号");
    process.env.CTN_ROOT = openExperiment(experimentDir(experimentName(stamp(), "record")));
  }
  const folder = "q" + String(question).padStart(2, "0") + (agent === undefined ? "" : "-" + agent) + "-proposer";
  const view = questionDir(ctnRoot(), question, ...(agent === undefined ? [] : [agent]));
  const dir = join(view, "snapshot");
  createWorktree(run + "-" + folder, dir, traceRoot());
  copyFileSync(join(mainStoreDir(), "plugins.json"), join(dir, "plugins.json"));
  const observation = await withStore(dir, () => readFrontend(task, args.slice(split + 1), question));
  const commit = withStore(dir, () => accept({ task }));
  const truth = values["ground-truth"];
  let score: number | null = null;
  let passed: boolean | null = null;
  if (truth !== undefined && !observation.error) {
    passed = matchesGroundTruth(observation.answer, truth, !!values["ground-truth-set"]);
    score = passed ? 1 : 0;
    judge({ commit, score, assertion: truth, passed });
  }
  publishQuestionView(view, dir, {
    task,
    answer: observation.error ? undefined : observation.answer,
    result: { question, commit, score, passed },
  });
  console.log("proposer", commit);
  console.log("proposer-score", score ?? "");
  console.log("--- proposer");
  console.log(observation.error || observation.answer);
  if (observation.error) throw Error(observation.error);
}

export function matchesGroundTruth(answer: string, truth: string, asSet: boolean): boolean {
  const haystack = answer.toLowerCase();
  const parts = asSet
    ? truth.split(",").map((part) => part.trim()).filter((part) => part.length > 0)
    : [truth.trim()];
  if (parts.length === 0) {
    return false;
  }
  return parts.every((part) => haystack.includes(part.toLowerCase()));
}

async function readFrontend(task: string, command: string[], question: number) {
  const [file, ...args] = command;
  const observation = beginObservation([]);
  recordTask(observation, task);
  const child = spawn(file, args, {
    env: { ...process.env, CTN_MODE: "proposer", CTN_TASK: task, CTN_ROOT: ctnRoot(), CTN_QUESTION: String(question) },
    stdio: ["ignore", "pipe", "inherit"],
    windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  const exited = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve() : reject(Error("Agent 退出，状态码 " + code)));
  });
  const receive = async () => {
    for await (const line of lines) {
      const record = parseLine(line);
      if (record) observeLine(observation, record);
    }
  };
  try {
    await Promise.all([exited, receive()]);
  } catch (error) {
    child.kill();
    throw error;
  }
  return observation;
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
