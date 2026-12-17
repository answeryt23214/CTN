// 把两次提交的原始变化收成 0 到 1。不归类，不解释性能。
import { pathToFileURL } from "node:url";
import { measure, type Measurement } from "./values.ts";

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

export function denominators(sizes: Measurement["sizes"]) {
  const textDenom = Math.max(
    Math.max(sizes.systemPromptLinesAcceptor, sizes.systemPromptLinesProposer)
      + Math.max(sizes.contextLinesAcceptor, sizes.contextLinesProposer)
      + Math.max(sizes.userInputLinesAcceptor, sizes.userInputLinesProposer),
    1,
  );
  return {textDenom,orderLeft:sizes.contextOrderLengthAcceptor,orderRight:sizes.contextOrderLengthProposer};
}

export function normalize(measurement: Measurement): Normalized {
  const { raw, sizes } = measurement;
  const { textDenom }=denominators(sizes);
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

export function main(): void {
  const [acceptor, snapshot] = process.argv.slice(2);
  if (acceptor === undefined || snapshot === undefined) {
    console.error("用法: npm run normalize -- <起始提交> <对比提交>");
    process.exit(1);
  }
  console.log(JSON.stringify(normalize(measure(acceptor, snapshot)), null, 2));
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main();
}
