import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { mainStoreDir } from "./location.ts";

export function createWorktree(branch: string, dir: string, root: string): void {
  mkdirSync(dirname(dir), { recursive: true });
  const added = spawnSync("git", ["worktree", "add", "-b", branch, dir, root], {
    cwd: mainStoreDir(), encoding: "utf8", windowsHide: true,
  });
  if (added.error) throw added.error;
  if (added.status !== 0) throw new Error(added.stderr || "无法建立工作区 " + branch);
  mkdirSync(join(dir, "context"), { recursive: true });
}
