import { randomUUID } from "node:crypto";

export class TextBlock {
  type = "text" as const;
  id: string;
  constructor(public text: string, id = randomUUID().replace(/-/g, "")) {
    this.id = id;
  }
}

export class ThinkingBlock {
  type = "thinking" as const;
  id: string;
  extra: Record<string, unknown> = {};
  constructor(public thinking: string, id = randomUUID().replace(/-/g, "")) {
    this.id = id;
  }
}

export class HintBlock {
  type = "hint" as const;
  id: string;
  source: string | null = null;
  constructor(public hint: string | unknown[], id = randomUUID().replace(/-/g, "")) {
    this.id = id;
  }
}

export class Base64Source {
  type = "base64" as const;
  constructor(public data: string, public media_type: string) {}
}

export class URLSource {
  type = "url" as const;
  constructor(public url: string, public media_type: string) {}
}

export class DataBlock {
  type = "data" as const;
  id: string;
  name: string | null = null;
  constructor(public source: Base64Source | URLSource, id = randomUUID().replace(/-/g, "")) {
    this.id = id;
  }
}

export enum ToolCallState {
  Pending = "pending",
  Asking = "asking",
  Allowed = "allowed",
  Submitted = "submitted",
  Finished = "finished",
}

export class ToolCallBlock {
  type = "tool_call" as const;
  state = ToolCallState.Pending;
  suggested_rules: unknown[] = [];
  constructor(public id: string, public name: string, public input: string) {}
}

export enum ToolResultState {
  Success = "success",
  Error = "error",
  Interrupted = "interrupted",
  Denied = "denied",
  Running = "running",
}

export class ToolResultBlock {
  type = "tool_result" as const;
  state = ToolResultState.Running;
  metadata: Record<string, unknown> = {};
  constructor(public id: string, public name: string, public output: string | unknown[]) {}
}
