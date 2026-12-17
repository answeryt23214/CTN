import {isAgentLoopRequest} from "../../dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js";
// Cordis supplies settled messages, tool results and step boundaries.
// The loop request is frozen. Only the provider's serialized copy may be changed.
export default function ctnSession(ctx) {
  const bridge = globalThis[Symbol.for("ctn.branch")];
  if (!bridge) throw Error("Missing CTN branch transport");
  bridge.dsh = true;
  ctx.on("session/event", (session, event) => {
    if(event.type==="assistant/message") for(const part of event.data.message.content) {
      if(part.type==="tool-call") bridge.checkTool(part.name,JSON.parse(part.arguments));
    }
    if (["step/start","assistant/message","assistant/attempt","tool/call","tool/result","step/end","turn/end"].includes(event.type)) {
      bridge.event(event.type, event.data);
    }
  });
  ctx.on("llm/stream", (options, next) => {
    // options is the frozen loop request. next() does not accept a replacement.
    bridge.stream = isAgentLoopRequest(options);
    const produced = next();
    return (async function* response() {
      for await (const chunk of produced) {
        bridge.chunks = (bridge.chunks ?? 0) + 1;
        yield chunk;
      }
    })();
  });
}
