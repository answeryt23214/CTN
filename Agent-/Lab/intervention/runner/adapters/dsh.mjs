import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {action,response} from "./events.mjs";

export default {
  name:"dsh",
  events:{response:"assistant/message",action:"tool/call",feedback:"tool/result",finish:"turn/end"},

  start({home,task,model}) {
    const patch=join(home,"ctn.yml");
    const file=new URL("../dsh.mjs",import.meta.url).href;
    const yaml=readFileSync(new URL("../headless.yml",import.meta.url),"utf8").replaceAll("\r\n","\n");
    writeFileSync(patch,yaml+
      "\n- id: agent-default-model\n  config:\n    provider: deepseek-official\n    model: "+JSON.stringify(model)+
      "\n- insert:\n    - id: ctn-session\n      name: "+JSON.stringify(file)+"\n");
    return {
      cli:"dsh/node_modules/@deepseek-ai/dsh/lib/bin.js",
      args:["--profile","headless","--patch",patch,"--json","--permission-mode","workspace-write","-"],
      env:{DSH_HOME:home,DSH_TELEMETRY_DISABLED:"1"},stdin:task
    };
  },

  // The native loop is frozen. Prepare only its serialized provider copy.
  async beforeRequest({bridge,body,path}) {
    if(!bridge.dsh||!bridge.stream) throw Error("DSH native hook missing");
    if(body.dsh_session_log) throw Error("Unexpected session telemetry");
    bridge.stream=false;
    await bridge.prepare(body,path);
  },
  onResponse(event) { return response(event,"tool-call"); },
  onAction(event) {
    const args=event.args??(typeof event.arguments==="string"?JSON.parse(event.arguments):event.arguments);
    return action(event.callId,event.name,args);
  },
  onFeedback(event) {
    return {callId:event.toolCallId??event.message.toolCallId,result:event.result??event.message.content,
      failed:event.isError??event.message?.isError,durationMs:event.durationMs??null};
  },
  onFinish(event) { return {completed:event.reason?.kind==="completed"}; }
};
