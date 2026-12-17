/**
 * 官方判分自检：用官方仓库自带的 gold 补丁 / 空补丁过一遍 gradeOfficial。
 *   node selfcheck-official.mjs --instance <instance_id> --gold
 *   node selfcheck-official.mjs --instance <instance_id> --empty
 * 期望：gold → Ya=1，空 → Ya=0。
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { gradeOfficial } from "./container.mjs";
import { selfcheckDir } from "../../CTN/file_system/location.ts";

const here = dirname(fileURLToPath(import.meta.url));
const officialRoot = process.env.SWE_OFFICIAL_ROOT ?? join(here, "..", "..", "..", "..", "SWE-bench_Pro-os");

const argv = process.argv.slice(2);
const instanceId = argv[argv.indexOf("--instance") + 1];
const mode = argv.includes("--gold") ? "gold" : argv.includes("--empty") ? "empty" : null;
if (!instanceId || mode === null) {
  process.stderr.write("用法：node selfcheck-official.mjs --instance <id> --gold|--empty\n");
  process.exit(1);
}
const taskDir = join(officialRoot, "v2", "tasks", instanceId);
if (!existsSync(taskDir)) {
  process.stderr.write(`官方题目目录不存在：${taskDir}\n`);
  process.exit(1);
}
const image = `ghcr.io/scaleapi/swe-bench_pro-v2:${instanceId}`;
const patchFile = mode === "gold" ? join(taskDir, "solution", "gold_patch.diff") : null;
const outDir = selfcheckDir(instanceId, mode);
const result = gradeOfficial({ image, taskDir, patchFile, outDir, name: `ctn-selfcheck-${mode}` });
process.stdout.write(`${JSON.stringify({ mode, ya: result.ya, reason: result.reason, seconds: result.seconds }, null, 2)}\n`);
const expected = mode === "gold" ? 1 : 0;
process.exit(result.ya === expected ? 0 : 2);