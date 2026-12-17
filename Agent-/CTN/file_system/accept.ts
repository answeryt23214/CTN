// 接受者接受当前工作区：这时才做一次 commit。
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { storeDir } from "../file_system/location.ts";

export type AcceptInput = {
  task?: string | null;
  message?: string;
};

export class NothingToAccept extends Error {
  constructor() {
    super("没有需要提交的内容。");
    this.name = "NothingToAccept";
  }
}

function git(args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("git", args, { cwd: storeDir(), encoding: "utf8" });
  if (result.error) {
    throw result.error;
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

export function accept(input: AcceptInput = {}): string {
  if (typeof input.task === "string" && input.task.trim().length > 0) {
    const task = input.task.endsWith("\n") ? input.task : `${input.task}\n`;
    writeFileSync(join(storeDir(), "task.txt"), task, "utf8");
    writeFileSync(join(storeDir(), "acceptor.txt"), "模型\n", "utf8");
  }

  const added = git(["add", "-A"]);
  if (added.status !== 0) {
    throw new Error(added.stderr || "git add 失败");
  }
  const clean = git(["diff", "--cached", "--quiet"]);
  if (clean.status === 0) {
    throw new NothingToAccept();
  }
  if (clean.status !== 1) {
    throw new Error(clean.stderr || "无法检查待提交内容");
  }

  const task = typeof input.task === "string" ? input.task.replace(/\s+/g, " ").trim() : "";
  const message = task.length === 0 ? "accept" : `accept: ${task.slice(0, 72)}`;
  const committed = git(["commit", "-m", input.message ?? message]);
  if (committed.status !== 0) {
    throw new Error(committed.stderr || "git commit 失败");
  }
  const head = git(["rev-parse", "HEAD"]);
  if (head.status !== 0) {
    throw new Error(head.stderr || "无法读取提交号");
  }
  return head.stdout.trim();
}
