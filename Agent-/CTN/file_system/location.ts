// 实验数据的目录规则只放在这里。采集程序调用这些函数，不再各自拼接路径。
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const current = new AsyncLocalStorage<string>();

export const ctnDir = dirname(dirname(fileURLToPath(import.meta.url)));
export const dataDir = join(ctnDir, "data");
export const runsDir = join(dataDir, "runs");
export const archiveRoot = join(dataDir, "archive");

const token = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const branchPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,150}$/;

export function ctnRoot(): string {
  const root = resolve(process.env.CTN_ROOT || ctnDir);
  return root === ctnDir ? join(runsDir, "default") : root;
}

export function isModernLayout(root = ctnRoot()): boolean {
  return existsSync(join(root, "_internal"));
}

export function storeDir(): string {
  return current.getStore() ?? mainStoreDir();
}

export function storeDirFor(root: string): string {
  return existsSync(join(root, "_internal")) ? join(root, "_internal", "store") : join(root, "store");
}

export function mainStoreDir(): string {
  return storeDirFor(ctnRoot());
}

export function withStore<T>(dir: string, fn: () => T): T {
  return current.run(dir, fn);
}

export function stamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function safe(value: string, label: string): string {
  if (!token.test(value) || value.includes("..")) throw Error(label + "格式无效");
  return value;
}

export function experimentName(when: string, kind: string, agent?: string): string {
  return [safe(when, "时间编号"), safe(kind, "实验类型"), agent === undefined ? "" : safe(agent, "Agent 名称")]
    .filter((part) => part.length > 0).join("_");
}

export function experimentDir(name: string): string {
  return join(runsDir, safe(name, "实验目录"));
}

export function archiveDir(kind: string, ...rest: string[]): string {
  return join(archiveRoot, safe(kind, "归档类型"), ...rest);
}

export function openExperiment(dir: string): string {
  const root = resolve(dir);
  mkdirSync(join(root, "_internal"), { recursive: true });
  return root;
}

export function questionKey(question: number): string {
  if (!Number.isSafeInteger(question) || question < 1) throw Error("题号必须是正整数");
  return "q" + String(question).padStart(2, "0");
}

export function repeatKey(repeat: number): string {
  if (!Number.isSafeInteger(repeat) || repeat < 1) throw Error("重复编号必须是正整数");
  return String(repeat).padStart(2, "0");
}

export function questionDir(root: string, question: number, ...segments: string[]): string {
  return join(root, questionKey(question), ...segments);
}

export function snapshotDir(root: string, question: number, ...segments: string[]): string {
  return join(questionDir(root, question, ...segments), "snapshot");
}

export function armDir(root: string, question: number, agent: string, group: string, repeat: number): string {
  return questionDir(root, question, safe(agent, "Agent 名称"), safe(group, "实验组"), repeatKey(repeat));
}

export function internalDir(root: string, name: string): string {
  safe(name, "内部目录");
  return isModernLayout(root) ? join(root, "_internal", name) : join(root, name);
}

export function resultsFile(root: string): string {
  const modern = join(root, "results.jsonl");
  const legacy = join(root, "runs.jsonl");
  if (existsSync(modern)) return modern;
  if (existsSync(legacy)) return legacy;
  return isModernLayout(root) ? modern : legacy;
}

export function existingResults(root: string): string | null {
  const modern = join(root, "results.jsonl");
  if (existsSync(modern)) return modern;
  const legacy = join(root, "runs.jsonl");
  return existsSync(legacy) ? legacy : null;
}

export function proposerSnapshot(root: string, question: number, runId?: string, agent?: string): string {
  const segments = agent === undefined ? [] : [agent];
  const modern = snapshotDir(root, question, ...segments);
  if (isModernLayout(root) || existsSync(modern)) return modern;
  if (runId !== undefined) {
    const legacy = join(root, "runs", runId, questionKey(question) + "-proposer");
    if (existsSync(legacy)) return legacy;
  }
  return modern;
}

export function traceWorktree(branch: string, root = ctnRoot()): string {
  if (!branchPattern.test(branch) || branch.includes("..")) {
    throw Error("分支名请使用字母、数字、点、下划线或短横线");
  }
  const arm = /^([A-Za-z0-9]+)-q(\d+)-([ABCD])-(\d+)$/.exec(branch);
  if (isModernLayout(root) && arm) {
    return join(armDir(root, Number(arm[2]), arm[1], arm[3], Number(arm[4])), "snapshot");
  }
  if (isModernLayout(root)) return join(root, "_internal", "trace", branch);
  return join(root, "runs", "trace", branch);
}

export function writeConfig(root: string, config: unknown): void {
  writeFileSync(join(root, "config.json"), JSON.stringify(config, null, 2) + "\n");
}

export function linkSameFile(source: string, dest: string): void {
  if (!existsSync(source) || existsSync(dest)) return;
  mkdirSync(dirname(dest), { recursive: true });
  try {
    linkSync(source, dest);
  } catch {
    try { symlinkSync(source, dest, "file"); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err; }
  }
}

export function publishQuestionView(view: string, snapshot: string, files: {
  task?: string; answer?: string; result?: unknown;
} = {}): void {
  mkdirSync(view, { recursive: true });
  if (typeof files.task === "string" && files.task.length > 0 && !existsSync(join(view, "task.txt"))) {
    writeFileSync(join(view, "task.txt"), files.task.endsWith("\n") ? files.task : files.task + "\n");
  }
  if (typeof files.answer === "string" && files.answer.trim().length > 0 && !existsSync(join(view, "answer.txt"))) {
    writeFileSync(join(view, "answer.txt"), files.answer.endsWith("\n") ? files.answer : files.answer + "\n");
  }
  if (files.result !== undefined && !existsSync(join(view, "result.json"))) {
    writeFileSync(join(view, "result.json"), JSON.stringify(files.result, null, 2) + "\n");
  }
  if (!snapshot) return;
  const context = join(snapshot, "context");
  const contextLink = join(view, "context");
  if (existsSync(context) && !existsSync(contextLink)) {
    // Restricted Windows accounts can always use snapshot/context directly.
    try { symlinkSync(context, contextLink, "junction"); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err; }
  }
  linkSameFile(join(snapshot, "prepare.jsonl"), join(view, "prepare.jsonl"));
}

export function relocateCheckpoint(path: string, root: string): string {
  let local = path.replaceAll("\\", "/");
  if (isAbsolute(local) || win32.isAbsolute(local)) {
    const at = local.lastIndexOf("/states/");
    if (at >= 0) local = local.slice(at + 1);
  }
  if (local.startsWith("states/") && existsSync(join(root, "_internal", "states"))) {
    local = "_internal/" + local;
  }
  const file = resolve(root, local);
  const rel = relative(root, file);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel) || win32.isAbsolute(rel)) {
    throw Error("检查点路径必须在实验目录内");
  }
  return file;
}

export function resolveDeepsearchRun(agent: string, runId: string, supplement = false): string {
  const named = runId.includes("_deepsearch") ? runId : experimentName(runId, supplement ? "deepsearch-supplement" : "deepsearch", agent);
  const fresh = experimentDir(named);
  const legacy = join(dataDir, "deepsearch", agent, ...(supplement ? ["supplement"] : []), runId);
  const archived = join(archiveRoot, "deepsearch", agent, ...(supplement ? ["supplement"] : []), runId);
  if (existsSync(fresh)) return fresh;
  if (existsSync(legacy)) return legacy;
  if (existsSync(archived)) return archived;
  return fresh;
}

export function resolveSweRun(id: string, agents: string[] = []): string {
  for (const dir of [join(archiveRoot, "swe", "runs", id), join(archiveRoot, "swe", id)]) {
    if (existsSync(dir)) return dir;
  }
  if ((id === "final-20261213" || id === "delivery") && existsSync(join(archiveRoot, "swe", "delivery"))) {
    return join(archiveRoot, "swe", "delivery");
  }
  const name = id.includes("_swe") ? id : experimentName(id, "swe", agents.length === 1 ? agents[0] : undefined);
  return experimentDir(name);
}

export function sweEvidenceDir(root: string, question: number, harness: string): string {
  const legacy = join(root, questionKey(question) + "-" + harness);
  if (existsSync(legacy)) return legacy;
  return questionDir(root, question, harness);
}

function pathToken(value: string, fallback: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, "-").replace(/\.\.+/g, ".").replace(/^-+/, "").slice(0, 80);
  return safe(cleaned || fallback, "路径片段");
}

export function selfcheckDir(instanceId: string, mode: string): string {
  return join(runsDir, pathToken("swe_selfcheck_" + instanceId.slice(0, 40) + "_" + mode, "selfcheck"));
}

export function firstSweDir(instanceId: string, started: string): string {
  return join(experimentDir(experimentName(stamp(), "swe", "first")), pathToken(instanceId, "instance"), pathToken(started, "time"));
}
