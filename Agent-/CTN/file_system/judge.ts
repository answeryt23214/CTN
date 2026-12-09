// 把分数或断言挂到一次已接受的提交上。不改提交本身。
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { mainStoreDir } from "./location.ts";

export type JudgeInput = {
  commit: string;
  score?: number | null;
  assertion?: string | null;
  passed?: boolean | null;
};

export type Judgment = {
  score: number | null;
  assertion: string | null;
  passed: boolean | null;
};

function git(args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("git", ["--no-pager", ...args], { cwd: mainStoreDir(), encoding: "utf8" });
  if (result.error) {
    throw result.error;
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

export function judge(input: JudgeInput): Judgment {
  const commit = input.commit.trim();
  if (commit.length === 0) {
    throw new Error("需要提交号");
  }
  const found = git(["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]);
  if (found.status !== 0) {
    throw new Error(`找不到提交: ${commit}`);
  }
  if (input.score !== undefined && input.score !== null && !Number.isFinite(input.score)) {
    throw new Error("分数必须是数字");
  }
  const judgment: Judgment = {
    score: input.score ?? null,
    assertion: input.assertion ?? null,
    passed: input.passed ?? null,
  };
  const noted = git(["notes", "add", "-f", "-m", JSON.stringify(judgment), found.stdout.trim()]);
  if (noted.status !== 0) {
    throw new Error(noted.stderr || "无法挂上评分");
  }
  return judgment;
}

export function main(): void {
  const { values, positionals } = parseArgs({
    options: {
      score: { type: "string" },
      assertion: { type: "string" },
      passed: { type: "string" },
      help: { type: "boolean" },
    },
    allowPositionals: true,
  });
  if (values.help || positionals[0] === undefined) {
    console.error("用法: npm run judge -- <commit> [--score <数>] [--assertion <断言>] [--passed true|false]");
    process.exit(values.help ? 0 : 1);
  }
  let score: number | null = null;
  if (values.score !== undefined) {
    score = Number(values.score);
    if (!Number.isFinite(score)) {
      console.error("分数必须是数字");
      process.exit(1);
    }
  }
  let passed: boolean | null = null;
  if (values.passed !== undefined) {
    if (values.passed !== "true" && values.passed !== "false") {
      console.error("--passed 只能是 true 或 false");
      process.exit(1);
    }
    passed = values.passed === "true";
  }
  try {
    console.log(JSON.stringify(judge({
      commit: positionals[0],
      score,
      assertion: values.assertion ?? null,
      passed,
    })));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main();
}
