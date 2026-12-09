// 创建 store 这个独立 git 仓库。不提交，不解释上下文。
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { mainStoreDir } from "./location.ts";

function emptyFile(path: string): void {
  if (!existsSync(path)) {
    writeFileSync(path, "", "utf8");
  }
}

export function initStore(): void {
  const store = mainStoreDir();
  mkdirSync(join(store, "context"), { recursive: true });
emptyFile(join(store, "context", ".gitkeep"));
emptyFile(join(store, "system_prompt.txt"));
emptyFile(join(store, "user_input.txt"));
emptyFile(join(store, "prompt_order.txt"));
emptyFile(join(store, "context_order.txt"));
emptyFile(join(store, "prepare.jsonl"));
emptyFile(join(store, "task.txt"));
if (!existsSync(join(store, "plugins.json"))) {
  writeFileSync(join(store, "plugins.json"), "{}\n", "utf8");
}
if (!existsSync(join(store, "meta.json"))) {
  writeFileSync(join(store, "meta.json"), `${JSON.stringify({
    kind: "",
    timeMs: null,
    sources: {},
    parent: null,
  }, null, 2)}\n`, "utf8");
}

if (existsSync(join(store, ".git"))) {
  console.log("store 已经是独立的 git 仓库。");
  process.exit(0);
}

const result = spawnSync("git", ["init"], { cwd: store, encoding: "utf8" });
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
if (result.stdout) {
  process.stdout.write(result.stdout);
}
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  process.exit(result.status ?? 1);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  initStore();
}
