// 命令行入口：接受者接受当前工作区。
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { accept, NothingToAccept } from "./accept.ts";

export function main(): void {
  const { values } = parseArgs({
    options: {
      task: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log("用法: npm run save -- [--task <任务原文>]\n\n这是接受者的接受。不调用这条命令，准备阶段的修改不会被 Agent 收下。");
    return;
  }
  try {
    console.log(accept({ task: values.task }));
  } catch (error) {
    if (error instanceof NothingToAccept) {
      console.log(error.message);
      return;
    }
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main();
}
