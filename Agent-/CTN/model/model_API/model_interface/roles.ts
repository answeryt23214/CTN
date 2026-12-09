const toVendor: Record<string, string> = {
  user_msg: "user",
  model_msg: "assistant",
  tool_msg: "tool",
  system_msg: "system",
};

const toKernel: Record<string, string> = {
  user: "user_msg",
  assistant: "model_msg",
  model: "model_msg",
  tool: "tool_msg",
  system: "system_msg",
};

export function vendorRole(role: unknown): string {
  const text = role === null || role === undefined ? "" : String(role);
  return toVendor[text] ?? text;
}

export function kernelRole(role: unknown): string {
  const text = role === null || role === undefined ? "" : String(role);
  if (text in toVendor) {
    return text;
  }
  return toKernel[text] ?? text;
}
