// 提交者是这次提交里 prepare.jsonl 出现过的插件。接受者是模型。
import { spawnSync } from "node:child_process";

import { mainStoreDir } from "./location.ts";

export type Roles = {
  提交者: string[];
  接受者: "模型";
};

function show(commit: string, path: string): string {
  const result = spawnSync("git", ["--no-pager", "show", `${commit}:${path}`], {
    cwd: mainStoreDir(),
    encoding: "utf8",
  });
  if (result.status !== 0) {
    return "";
  }
  return result.stdout ?? "";
}

export function classify(plugins: string[], commit: string): Roles {
  const allowed = new Set(plugins);
  const found: string[] = [];
  for (const line of show(commit, "prepare.jsonl").split("\n")) {
    if (line.trim().length === 0) {
      continue;
    }
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record === null || typeof record !== "object" || Array.isArray(record)) {
      continue;
    }
    const plugin = (record as { plugin?: unknown }).plugin;
    if (typeof plugin !== "string" || !allowed.has(plugin) || found.includes(plugin)) {
      continue;
    }
    found.push(plugin);
  }
  return { 提交者: found, 接受者: "模型" };
}
