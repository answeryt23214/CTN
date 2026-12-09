// 把两次提交的原始变化收成 0 到 1。不归类，不解释性能。
// 对外的 measure 会把已经算好的结果放进队列，按题追加进这一轮的报表，调用方不用等。
import { appendFileSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ctnRoot } from "../file_system/location.ts";
import { measure, type Measurement } from "./values.ts";

let runId: string | null = null;

export function useRun(id: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
    throw new Error(`运行编号不能包含路径: ${id}`);
  }
  runId = id;
}

export function currentRun(): string {
  if (runId === null) {
    runId = runStamp();
  }
  return runId;
}

function reportPath(): string {
  return join(ctnRoot(), "log", currentRun(), "report.txt");
}

export function publishReport(): void {
  if (runId === null) {
    return;
  }
  const source = join(ctnRoot(), "log", runId, "report.txt");
  const target = join(ctnRoot(), "log", "report.txt");
  if (!existsSync(source)) {
    return;
  }
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
}

function runStamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

type Normalized = {
  system_prompt_added: number;
  system_prompt_deleted: number;
  context_added: number;
  context_removed: number;
  context_text_changed: number;
  prompt_order_changed: 0 | 1;
  context_order_changed: 0 | 1;
  context_duplicate_extra_acceptor: number;
  context_duplicate_extra_proposer: number;
  user_input_added: number;
  user_input_deleted: number;
  model_out_changed: 0 | 1;
  source_changed_same_text: number;
  time_ms_acceptor: number | null;
  time_ms_proposer: number | null;
};

function unit(part: number, denom: number): number {
  return Math.min(1, part / Math.max(denom, 1));
}

export function normalize(measurement: Measurement): Normalized {
  const { raw, sizes } = measurement;
  const textDenom = Math.max(
    Math.max(sizes.systemPromptLinesAcceptor, sizes.systemPromptLinesProposer)
      + Math.max(sizes.contextLinesAcceptor, sizes.contextLinesProposer)
      + Math.max(sizes.userInputLinesAcceptor, sizes.userInputLinesProposer),
    1,
  );
  let timeAcceptor: number | null = null;
  let timeProposer: number | null = null;
  if (raw.time_ms_acceptor !== null && raw.time_ms_proposer !== null) {
    const timeDenom = Math.max(raw.time_ms_acceptor, raw.time_ms_proposer, 1);
    timeAcceptor = unit(raw.time_ms_acceptor, timeDenom);
    timeProposer = unit(raw.time_ms_proposer, timeDenom);
  }
  return {
    system_prompt_added: unit(raw.system_prompt_added, textDenom),
    system_prompt_deleted: unit(raw.system_prompt_deleted, textDenom),
    context_added: unit(sizes.contextAddedLines, textDenom),
    context_removed: unit(sizes.contextRemovedLines, textDenom),
    context_text_changed: unit(sizes.contextTextChangedLines, textDenom),
    prompt_order_changed: raw.prompt_order_changed,
    context_order_changed: raw.context_order_changed,
    context_duplicate_extra_acceptor: unit(raw.context_duplicate_extra_acceptor, sizes.contextOrderLengthAcceptor),
    context_duplicate_extra_proposer: unit(raw.context_duplicate_extra_proposer, sizes.contextOrderLengthProposer),
    user_input_added: unit(raw.user_input_added, textDenom),
    user_input_deleted: unit(raw.user_input_deleted, textDenom),
    model_out_changed: raw.model_out_changed,
    source_changed_same_text: unit(sizes.sourceChangedSameTextLines, textDenom),
    time_ms_acceptor: timeAcceptor,
    time_ms_proposer: timeProposer,
  };
}

export type NormalizeJob = {
  title?: string;
  acceptor?: string;
  proposer?: string;
  measurement?: Measurement;
};

const fieldOrder = [
  "system_prompt_added",
  "system_prompt_deleted",
  "context_added",
  "context_removed",
  "context_text_changed",
  "prompt_order_changed",
  "context_order_changed",
  "context_duplicate_extra_acceptor",
  "context_duplicate_extra_proposer",
  "user_input_added",
  "user_input_deleted",
  "model_out_changed",
  "source_changed_same_text",
  "time_ms_acceptor",
  "time_ms_proposer",
] as const satisfies readonly (keyof Normalized)[];

let chain: Promise<void> = Promise.resolve();
let failed: unknown = null;

export function scheduleNormalize(job: NormalizeJob): void {
  chain = chain.then(() => {
    writeBlock(job);
  }).catch((error: unknown) => {
    if (failed === null) {
      failed = error;
    }
  });
}

export function flushNormalize(): Promise<void> {
  return chain.then(() => {
    if (failed !== null) {
      throw failed;
    }
  });
}

function writeBlock(job: NormalizeJob): void {
  const text = `${blockText(job)}\n\n`;
  const path = reportPath();
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, text, "utf8");
}

function idLine(label: string, ids: string[]): string {
  return ids.length === 0 ? `  ${label}` : `  ${label}          ${ids.join(" ")}`;
}

function changed(value: 0 | 1): string {
  return value === 0 ? "没变" : "变了";
}

function timeText(value: number | null): string {
  return value === null ? "没有" : `${value} 毫秒`;
}

function blockText(job: NormalizeJob): string {
  const lines: string[] = [];
  if (job.title !== undefined && job.title.length > 0) {
    lines.push(job.title);
  }
  if (job.measurement === undefined) {
    lines.push("没有提交，没有归一化值");
    return lines.join("\n");
  }
  const { raw } = job.measurement;
  lines.push(`acceptor ${job.acceptor ?? ""}`);
  lines.push(`proposer ${job.proposer ?? ""}`);
  lines.push("");
  lines.push("改变");
  lines.push(`  系统提示词    增加 ${raw.system_prompt_added} 行    删除 ${raw.system_prompt_deleted} 行`);
  lines.push(`  用户输入      增加 ${raw.user_input_added} 行    删除 ${raw.user_input_deleted} 行`);
  lines.push(`  上下文        增加 ${raw.context_added} 条   删除 ${raw.context_removed} 条   正文不同 ${raw.context_text_changed} 条`);
  lines.push(idLine("新增", job.measurement.addedIds));
  lines.push(idLine("删除", job.measurement.removedIds));
  lines.push(idLine("正文不同", job.measurement.textChangedIds));
  lines.push(`  提示词顺序    ${changed(raw.prompt_order_changed)}`);
  lines.push(`  上下文顺序    ${changed(raw.context_order_changed)}`);
  lines.push(`  模型输出      ${changed(raw.model_out_changed)}`);
  lines.push(`  来源变了正文没变  ${raw.source_changed_same_text} 条`);
  lines.push(`  重复          接受者 ${raw.context_duplicate_extra_acceptor}    提交者 ${raw.context_duplicate_extra_proposer}`);
  lines.push(`  耗时          接受者 ${timeText(raw.time_ms_acceptor)}    提交者 ${timeText(raw.time_ms_proposer)}`);
  lines.push("");
  lines.push("归一化");
  const normalized = normalize(job.measurement);
  for (const key of fieldOrder) {
    const value = normalized[key];
    lines.push(value === null ? `  ${key}` : `  ${key} ${value}`);
  }
  return lines.join("\n");
}

export function main(): void {
  const [acceptor, snapshot] = process.argv.slice(2);
  if (acceptor === undefined || snapshot === undefined) {
    console.error("用法: npm run normalize -- <acceptor提交> <提交者节点所在快照>");
    process.exit(1);
  }
  console.log(JSON.stringify(normalize(measure(acceptor, snapshot)), null, 2));
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main();
}
