// 命令行入口：提交者准备一次上下文变化。不提交。
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { prepare } from "./prepare.ts";

const usage = `用法: npm run write -- --plugin <插件名> [选项]

这是提交者的准备。只改工作区并追加一条记录，不执行 git commit。
不调用 save，这些准备不会被 Agent 接受。种类由这次改动得出，不用传入。

选项:
  --plugin <插件名>            必填。第一次出现时分配编号，例如 001
  --time-ms <毫秒>             这个插件的工作时间。不传则为 null
  --output-tokens <数>         这个插件输出的 token 数。不传则为 null
  --id <id>                    上下文 id，写入 context/<id>.txt
  --text <文字>                这条上下文的正文
  --text-file <路径>           从文件读这条上下文
  --source <来源>              这条上下文的来源，例如 memory、search
  --remove <id,id>             删除这些上下文和它们的来源
  --system-prompt <文字>       写入 system_prompt.txt
  --system-prompt-file <路径>
  --user-input <文字>          写入 user_input.txt
  --user-input-file <路径>
  --prompt-order <id,id>       重写 prompt_order.txt，允许重复
  --context-order <id,id>      重写 context_order.txt，允许重复
  --model-in <文字>            写入 model-in.txt，这是拼好的全文，不参与数值
  --model-in-file <路径>
  --model-out <文字>           写入 model-out.txt
  --model-out-file <路径>
  --parent <commit>            上游 commit
`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readOptional(label: string, text: string | undefined, file: string | undefined): string | undefined {
  if (text !== undefined && file !== undefined) {
    fail(`${label} 不能同时给文字和文件`);
  }
  if (file !== undefined) {
    return readFileSync(file, "utf8");
  }
  return text;
}

function numberOption(value: string | undefined, label: string): number | null {
  if (value === undefined) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    fail(`${label}必须是数字`);
  }
  return parsed;
}

export function main(): void {
  const { values } = parseArgs({
    options: {
      plugin: { type: "string" },
      "time-ms": { type: "string" },
      "output-tokens": { type: "string" },
      id: { type: "string" },
      text: { type: "string" },
      "text-file": { type: "string" },
      source: { type: "string" },
      remove: { type: "string" },
      "system-prompt": { type: "string" },
      "system-prompt-file": { type: "string" },
      "user-input": { type: "string" },
      "user-input-file": { type: "string" },
      "prompt-order": { type: "string" },
      "context-order": { type: "string" },
      "model-in": { type: "string" },
      "model-in-file": { type: "string" },
      "model-out": { type: "string" },
      "model-out-file": { type: "string" },
      parent: { type: "string" },
      help: { type: "boolean" },
    },
  });

  if (values.help) {
    console.log(usage);
    return;
  }
  if (values.plugin === undefined) {
    fail(usage);
  }

  try {
    const id = prepare({
      plugin: values.plugin,
      timeMs: numberOption(values["time-ms"], "工作时间"),
      outputTokens: numberOption(values["output-tokens"], "输出 token 数"),
      id: values.id,
      text: readOptional("上下文正文", values.text, values["text-file"]),
      source: values.source,
      remove: values.remove,
      systemPrompt: readOptional("系统提示词", values["system-prompt"], values["system-prompt-file"]),
      userInput: readOptional("用户输入", values["user-input"], values["user-input-file"]),
      promptOrder: values["prompt-order"],
      contextOrder: values["context-order"],
      modelIn: readOptional("model-in", values["model-in"], values["model-in-file"]),
      modelOut: readOptional("model-out", values["model-out"], values["model-out-file"]),
      parent: values.parent,
    });
    console.log(id);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main();
}
