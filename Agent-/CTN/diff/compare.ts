// 读取两次提交的 Git 原料，并印出七个空栏目。不归类。
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { mainStoreDir } from "../file_system/location.ts";

export function main(): void {
  const [left, right] = process.argv.slice(2);
  if (left === undefined || right === undefined) {
    console.error("用法: ctn compare <commitA> <commitB>");
    process.exit(1);
  }
  run(left, right);
}

function git(args: string[]): string {
  const result = spawnSync("git", ["--no-pager", ...args], {
    cwd: mainStoreDir(),
    encoding: "utf8",
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if ((result.status ?? 1) !== 0) {
    if (result.stderr) {
      process.stderr.write(result.stderr);
    }
    process.exit(result.status ?? 1);
  }
  return result.stdout ?? "";
}

function run(left: string, right: string): void {
  const textDiff = git(["diff", left, right]);
  const promptOrderChanged = git(["diff", "--name-only", left, right, "--", "prompt_order.txt"]).trim().length > 0;
  const contextOrderChanged = git(["diff", "--name-only", left, right, "--", "context_order.txt"]).trim().length > 0;
  const metaChanged = git(["diff", "--name-only", left, right, "--", "meta.json"]).trim().length > 0;
  const lines = [
    "文本差异",
    textDiff.length === 0 ? "(空)" : textDiff.trimEnd(),
    "",
    "结构原料",
    `prompt_order.txt 有变化: ${promptOrderChanged ? "是" : "否"}`,
    `context_order.txt 有变化: ${contextOrderChanged ? "是" : "否"}`,
    "",
    "来源原料",
    `meta.json 有变化: ${metaChanged ? "是" : "否"}`,
    "",
    "语义归类",
    "Addition:",
    "Removal:",
    "Modification:",
    "Compression:",
    "Reordering:",
    "Duplication:",
    "Provenance Change:",
    "",
  ];
  console.log(lines.join("\n"));
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main();
}
