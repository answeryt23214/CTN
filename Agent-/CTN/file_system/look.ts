// 把 log、diff、blame、checkout、branch、merge 原样交给 store 里的 git。
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { mainStoreDir } from "./location.ts";

const allowed = new Set(["log", "diff", "blame", "checkout", "branch", "merge"]);

export function main(): void {
  const [command, ...rest] = process.argv.slice(2);
  if (command === undefined || !allowed.has(command)) {
    console.error("用法: ctn look <log|diff|blame|checkout|branch|merge> [git 参数]");
    process.exit(1);
  }
  const result = spawnSync("git", ["--no-pager", command, ...rest], {
    cwd: mainStoreDir(),
    stdio: "inherit",
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main();
}
