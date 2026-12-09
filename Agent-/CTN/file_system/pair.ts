// 同一题在后台同时跑 acceptor 和 proposer。跑完再比较这两次接受。
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { measure as measureCommits } from "../diff/values.ts";
import { scheduleNormalize } from "../diff/normalize.ts";
import { accept, NothingToAccept } from "./accept.ts";
import { classify, type Roles } from "./classify.ts";
import { mainStoreDir, withStore } from "./location.ts";

export type RunMode = "acceptor" | "proposer";

export type PairRunResult = {
  mode: RunMode;
  commit: string | null;
  answer: string;
  error: string;
  plugins: Array<{ name: string; timeMs: number | null; outputTokens: number | null }>;
  contextAdded: number;
  roles: Roles | null;
};

export type PairInput = {
  question: number;
  title: string;
  task: string;
  runId: string;
  plugins: string[];
  root: string;
  run: (mode: RunMode) => Promise<Pick<PairRunResult, "answer" | "error" | "plugins" | "contextAdded">>;
  onAccepted?: (result: PairRunResult) => void;
};

const jobs: Promise<void>[] = [];
let failed: unknown = null;

export function startPair(input: PairInput): void {
  const job = runPair(input).catch((error: unknown) => {
    if (failed === null) {
      failed = error;
    }
  });
  jobs.push(job);
}

export function flushRuns(): Promise<void> {
  return Promise.all(jobs).then(() => {
    if (failed !== null) {
      throw failed;
    }
  });
}

async function runPair(input: PairInput): Promise<void> {
  const folder = `q${String(input.question).padStart(2, "0")}`;
  const [acceptorCommit, proposerCommit] = await Promise.all([
    runOne(input, "acceptor", folder),
    runOne(input, "proposer", folder),
  ]);
  if (acceptorCommit === null || proposerCommit === null) {
    return;
  }
  const measurement = measureCommits(acceptorCommit, proposerCommit);
  scheduleNormalize({
    title: input.title,
    acceptor: acceptorCommit,
    proposer: proposerCommit,
    measurement,
  });
}

async function runOne(input: PairInput, mode: RunMode, folder: string): Promise<string | null> {
  const dir = worktree(input.runId, folder, mode, input.root);
  const outcome = await withStore(dir, () => input.run(mode));
  let commit: string | null = null;
  try {
    commit = withStore(dir, () => accept({ task: input.task }));
  } catch (error) {
    if (!(error instanceof NothingToAccept)) {
      throw error;
    }
  }
  const roles = commit === null ? null : classify(input.plugins, commit);
  input.onAccepted?.({
    mode,
    commit,
    answer: outcome.answer,
    error: outcome.error,
    plugins: outcome.plugins,
    contextAdded: outcome.contextAdded,
    roles,
  });
  return commit;
}

function worktree(runId: string, folder: string, mode: RunMode, root: string): string {
  const branch = `${runId}-${folder}-${mode}`;
  const dir = join(dirname(mainStoreDir()), "runs", runId, `${folder}-${mode}`);
  const store = mainStoreDir();
  mkdirSync(dirname(dir), { recursive: true });
  const added = git(store, ["worktree", "add", "-b", branch, dir, root]);
  if (added.status !== 0) {
    throw new Error(added.stderr || `无法为${mode}建立工作区`);
  }
  mkdirSync(join(dir, "context"), { recursive: true });
  copyFileSync(join(store, "plugins.json"), join(dir, "plugins.json"));
  return dir;
}

function git(cwd: string, args: string[]): { status: number; stderr: string } {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return {
    status: result.status ?? 1,
    stderr: result.stderr ?? result.error?.message ?? "",
  };
}
