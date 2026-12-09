import { measure as measureCommits, type Measurement } from "./diff/values.ts";
import { scheduleNormalize } from "./diff/normalize.ts";

export { prepare, registerPlugins } from "./node/prepare.ts";
export type { PrepareInput, PrepareRecord } from "./node/prepare.ts";
export { beginObservation, observeLine, recordTask } from "./runner/observe.ts";
export type { AnswerReport, ContextReport, ErrorReport, ModelReport, Observation, OrderReport, SystemReport } from "./runner/observe.ts";
export { accept, NothingToAccept } from "./file_system/accept.ts";
export type { AcceptInput } from "./file_system/accept.ts";
export { classify } from "./file_system/classify.ts";
export type { Roles } from "./file_system/classify.ts";
export { startPair, flushRuns } from "./file_system/pair.ts";
export type { PairInput, PairRunResult, RunMode } from "./file_system/pair.ts";
export { judge } from "./file_system/judge.ts";
export type { JudgeInput, Judgment } from "./file_system/judge.ts";
export type { Measurement, RawValues, Sizes } from "./diff/values.ts";
export { normalize, scheduleNormalize, flushNormalize } from "./diff/normalize.ts";
export type { NormalizeJob } from "./diff/normalize.ts";

export function measure(acceptor: string, snapshot: string, title?: string): Measurement {
  const measurement = measureCommits(acceptor, snapshot);
  scheduleNormalize({
    title,
    acceptor,
    proposer: snapshot,
    measurement,
  });
  return measurement;
}
