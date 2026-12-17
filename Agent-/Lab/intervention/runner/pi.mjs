export default function observe(pi) {
  const bridge = globalThis[Symbol.for("ctn.branch")];
  if (!bridge) throw Error("Missing CTN branch transport");
  // The return value replaces the provider payload before the HTTP request.
  pi.on("before_provider_request", async ({payload}) => bridge.prepare(payload,"/chat/completions"));
  pi.on("tool_call",e=>bridge.checkTool(e.toolName,e.input));
  pi.on("provider_stream_event", event => bridge.event("provider_stream_event", {
    provider:event.provider, api:event.api, model:event.model
  }));
  for (const type of ["message_end","tool_execution_start","tool_execution_end","turn_end"]) {
    pi.on(type, event => {
      if (type !== "message_end" || event.message.role === "assistant") bridge.event(type, event);
    });
  }
}
