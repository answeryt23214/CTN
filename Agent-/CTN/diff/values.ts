// 数出两次提交之间的原始变化。不归类，不解释性能。
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { mainStoreDir } from "../file_system/location.ts";

export type RawValues = {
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

export type Sizes = {
  systemPromptLinesAcceptor: number;
  systemPromptLinesProposer: number;
  userInputLinesAcceptor: number;
  userInputLinesProposer: number;
  contextFilesAcceptor: number;
  contextFilesProposer: number;
  contextLinesAcceptor: number;
  contextLinesProposer: number;
  contextAddedLines: number;
  contextRemovedLines: number;
  contextTextChangedLines: number;
  sourceChangedSameTextLines: number;
  contextOnBoth: number;
  contextOrderLengthAcceptor: number;
  contextOrderLengthProposer: number;
};

export type Measurement = {
  raw: RawValues;
  sizes: Sizes;
  addedIds: string[];
  removedIds: string[];
  textChangedIds: string[];
};

type Meta = {
  timeMs: number | null;
  sources: Record<string, string>;
};

function git(args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync("git", ["--no-pager", ...args], {
    cwd: mainStoreDir(),
    encoding: "utf8",
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function requireCommit(commit: string): void {
  const result = git(["rev-parse", "--verify", "--quiet", `${commit}^{commit}`]);
  if (result.status !== 0) {
    console.error(`找不到提交: ${commit}`);
    process.exit(1);
  }
}

function show(commit: string, path: string): string | null {
  const result = git(["show", `${commit}:${path}`]);
  if (result.status !== 0) {
    return null;
  }
  return result.stdout;
}

function lineCount(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") {
    parts.pop();
  }
  return parts.length;
}

function contextFileLines(commit: string, id: string, read=show): number {
  return lineCount(read(commit, `context/${id}.txt`) ?? "");
}

function sumContextLines(commit: string, ids: string[], read=show): number {
  let total = 0;
  for (const id of ids) {
    total += contextFileLines(commit, id, read);
  }
  return total;
}

function numstat(left: string, right: string, path: string): { added: number; deleted: number } {
  const result = git(["diff", "--numstat", left, right, "--", path]);
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    process.exit(result.status);
  }
  const line = result.stdout.split("\n").find((item) => item.trim().length > 0);
  if (line === undefined) {
    return { added: 0, deleted: 0 };
  }
  const [added, deleted] = line.split("\t");
  return {
    added: Number(added) || 0,
    deleted: Number(deleted) || 0,
  };
}

function contextIds(commit: string): string[] {
  const result = git(["ls-tree", "-r", "--name-only", commit, "context"]);
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    process.exit(result.status);
  }
  return result.stdout.split("\n").flatMap((line) => {
    const name = line.trim();
    if (!name.endsWith(".txt")) {
      return [];
    }
    return [name.slice("context/".length, -".txt".length)];
  });
}

function blob(commit: string, path: string): string | null {
  const result = git(["rev-parse", "--verify", "--quiet", `${commit}:${path}`]);
  if (result.status !== 0) {
    return null;
  }
  return result.stdout.trim();
}

function orderIds(commit: string, path: string, read=show): string[] {
  const text = read(commit, path) ?? "";
  return text.split("\n").map((item) => item.trim()).filter((item) => item.length > 0);
}

function sameIds(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function duplicateExtra(ids: string[]): number {
  return ids.length - new Set(ids).size;
}

export function contextAddedIds(commit: string): string[] {
  const text = show(commit, "prepare.jsonl") ?? "";
  const ids: string[] = [];
  for (const line of text.split("\n")) {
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
    const added = (record as { contextAdded?: unknown }).contextAdded;
    if (!Array.isArray(added)) {
      continue;
    }
    for (const id of added) {
      if (typeof id === "string" && id.length > 0 && !ids.includes(id)) {
        ids.push(id);
      }
    }
  }
  return ids;
}

function readMeta(commit: string, read=show): Meta {
  const text = read(commit, "meta.json");
  if (text === null || text.trim().length === 0) {
    return { timeMs: null, sources: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    console.error(`${commit} 的 meta.json 不是合法的 JSON`);
    process.exit(1);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    console.error(`${commit} 的 meta.json 不是对象`);
    process.exit(1);
  }
  const record = parsed as Record<string, unknown>;
  const sources = record.sources;
  return {
    timeMs: typeof record.timeMs === "number" ? record.timeMs : null,
    sources: sources !== null && typeof sources === "object" && !Array.isArray(sources)
      ? Object.fromEntries(Object.entries(sources).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : {},
  };
}

export function measure(acceptor: string, snapshot: string): Measurement {
  requireCommit(acceptor);
  requireCommit(snapshot);
  return measureFrom(acceptor, snapshot, {show, blob, numstat, contextIds});
}

// Batch and individual Git reads use exactly the same measurement rules.
export function measureFrom(acceptor:string, snapshot:string, reader: {
  show:typeof show; blob:typeof blob; numstat:typeof numstat; contextIds:typeof contextIds;
}): Measurement {
  const {show, blob, numstat, contextIds}=reader;

  const prompt = numstat(acceptor, snapshot, "system_prompt.txt");
  const userInput = numstat(acceptor, snapshot, "user_input.txt");
  const promptLinesAcceptor = lineCount(show(acceptor, "system_prompt.txt") ?? "");
  const promptLinesProposer = lineCount(show(snapshot, "system_prompt.txt") ?? "");
  const userLinesAcceptor = lineCount(show(acceptor, "user_input.txt") ?? "");
  const userLinesProposer = lineCount(show(snapshot, "user_input.txt") ?? "");

  const acceptorIds = contextIds(acceptor);
  const proposerIds = contextIds(snapshot);
  const acceptorSet = new Set(acceptorIds);
  const proposerSet = new Set(proposerIds);
  const both = acceptorIds.filter((id) => proposerSet.has(id));
  const addedIds = proposerIds.filter((id) => !acceptorSet.has(id));
  const removedIds = acceptorIds.filter((id) => !proposerSet.has(id));
  const textChangedIds: string[] = [];
  let sourceSameText = 0;
  let contextTextChangedLines = 0;
  let sourceChangedSameTextLines = 0;
  const acceptorMeta = readMeta(acceptor, show);
  const proposerMeta = readMeta(snapshot, show);
  for (const id of both) {
    const acceptorBlob = blob(acceptor, `context/${id}.txt`);
    const proposerBlob = blob(snapshot, `context/${id}.txt`);
    const sameText = acceptorBlob !== null && acceptorBlob === proposerBlob;
    if (!sameText) {
      textChangedIds.push(id);
      const stat = numstat(acceptor, snapshot, `context/${id}.txt`);
      contextTextChangedLines += stat.added + stat.deleted;
    }
    const acceptorSource = acceptorMeta.sources[id] ?? "";
    const proposerSource = proposerMeta.sources[id] ?? "";
    if (sameText && acceptorSource !== proposerSource) {
      sourceSameText += 1;
      sourceChangedSameTextLines += contextFileLines(acceptor, id, show);
    }
  }

  const promptOrderAcceptor = orderIds(acceptor, "prompt_order.txt", show);
  const promptOrderProposer = orderIds(snapshot, "prompt_order.txt", show);
  const contextOrderAcceptor = orderIds(acceptor, "context_order.txt", show);
  const contextOrderProposer = orderIds(snapshot, "context_order.txt", show);
  const modelOutAcceptor = blob(acceptor, "model-out.txt");
  const modelOutProposer = blob(snapshot, "model-out.txt");

  return {
    raw: {
      system_prompt_added: prompt.added,
      system_prompt_deleted: prompt.deleted,
      context_added: addedIds.length,
      context_removed: removedIds.length,
      context_text_changed: textChangedIds.length,
      prompt_order_changed: sameIds(promptOrderAcceptor, promptOrderProposer) ? 0 : 1,
      context_order_changed: sameIds(contextOrderAcceptor, contextOrderProposer) ? 0 : 1,
      context_duplicate_extra_acceptor: duplicateExtra(contextOrderAcceptor),
      context_duplicate_extra_proposer: duplicateExtra(contextOrderProposer),
      user_input_added: userInput.added,
      user_input_deleted: userInput.deleted,
      model_out_changed: modelOutAcceptor === modelOutProposer ? 0 : 1,
      source_changed_same_text: sourceSameText,
      time_ms_acceptor: acceptorMeta.timeMs,
      time_ms_proposer: proposerMeta.timeMs,
    },
    sizes: {
      systemPromptLinesAcceptor: promptLinesAcceptor,
      systemPromptLinesProposer: promptLinesProposer,
      userInputLinesAcceptor: userLinesAcceptor,
      userInputLinesProposer: userLinesProposer,
      contextFilesAcceptor: acceptorIds.length,
      contextFilesProposer: proposerIds.length,
      contextLinesAcceptor: sumContextLines(acceptor, acceptorIds, show),
      contextLinesProposer: sumContextLines(snapshot, proposerIds, show),
      contextAddedLines: sumContextLines(snapshot, addedIds, show),
      contextRemovedLines: sumContextLines(acceptor, removedIds, show),
      contextTextChangedLines,
      sourceChangedSameTextLines,
      contextOnBoth: both.length,
      contextOrderLengthAcceptor: contextOrderAcceptor.length,
      contextOrderLengthProposer: contextOrderProposer.length,
    },
    addedIds,
    removedIds,
    textChangedIds,
  };
}

export function main(): void {
  const [acceptor, snapshot] = process.argv.slice(2);
  if (acceptor === undefined || snapshot === undefined) {
    console.error("用法: npm run values -- <起始提交> <对比提交>");
    process.exit(1);
  }
  console.log(JSON.stringify(measure(acceptor, snapshot).raw, null, 2));
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main();
}
