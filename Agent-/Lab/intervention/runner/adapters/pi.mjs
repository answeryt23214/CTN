import {join} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {action,response} from "./events.mjs";

export default {
  name:"pi",
  events:{response:"message_end",action:"tool_execution_start",feedback:"tool_execution_end",finish:"turn_end"},

  start({home,task,model,swe}) {
    return {
      cli:"pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
      args:["--mode","json","--no-session","--provider","deepseek","--model",model,
        "--thinking","high",...(!swe?["--tools","read"]:[]),"--extension",join(import.meta.dirname,"../pi.mjs"),"--",task],
      env:{PI_CODING_AGENT_DIR:home,PI_CODING_AGENT_SESSION_DIR:join(home,"sessions"),PI_SKIP_VERSION_CHECK:"1"},
      stdin:""
    };
  },

  // before_provider_request already returned the transformed payload.
  // Never apply the intervention a second time at fetch.
  beforeRequest({body,pending}) {
    if(!pending||!isDeepStrictEqual(body,pending.payload)) throw Error("Pi request diverged after extension");
  },
  onResponse(event) { return response(event,"toolCall"); },
  onAction(event) { return action(event.toolCallId,event.toolName,event.args); },
  onFeedback(event) {
    return {callId:event.toolCallId,result:event.result,failed:event.isError,durationMs:event.durationMs??null};
  },
  onFinish(event) { return {completed:event.message?.stopReason==="stop"}; }
};
