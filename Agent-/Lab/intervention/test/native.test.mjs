import test from "node:test";
import assert from "node:assert/strict";
import {deepFreeze} from "../../dsh/node_modules/@deepseek-ai/dsh-util-values/lib/index.js";
import {isAgentLoopRequest,markAgentLoopRequest} from "../../dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js";
import {outgoingBody} from "../runner/adapter.mjs";
import {getAdapter,harnessNames} from "../runner/adapters/index.mjs";
import observe from "../runner/pi.mjs";
import ctnSession from "../runner/dsh.mjs";
import {pending,sampleQuestions} from "../../deepsearch-experiment/run-batch.mjs";
import {sweQuestions,sweTask} from "../../swe/run-swe.mjs";

test("registered adapters expose the same model, tool and finish events",()=>{
  assert.deepEqual(harnessNames,["pi","dsh"]);
  assert.throws(()=>getAdapter("unknown"),/Unknown harness/);
  const pi=getAdapter("pi"),dsh=getAdapter("dsh");
  const native=(adapter,type,data)=>adapter.normalize({type,data});
  const p=native(pi,"message_end",{message:{usage:{input:3,output:7,cacheRead:2,cacheWrite:1},
    content:[{type:"text",text:"ok"},{type:"toolCall",id:"a"},{type:"toolCall",id:"b"}]}});
  const d=native(dsh,"assistant/message",{usage:{inputTokens:3,outputTokens:7,cacheReadTokens:2,cacheWriteTokens:1},
    message:{content:[{type:"text",text:"ok"},{type:"tool-call",id:"a"},{type:"tool-call",id:"b"}]}});
  for(const event of [p,d]) {
    assert.equal(event.type,"response");
    const {inputTokens,outputTokens,firstCallId,answer}=event.data;
    assert.deepEqual([inputTokens,outputTokens,firstCallId,answer],[6,7,"a","ok"]);
  }
  const args={path:"x.txt"};
  assert.deepEqual(native(pi,"tool_execution_start",{toolName:"read",toolCallId:"a",args}),
    native(dsh,"tool/call",{name:"read",callId:"a",arguments:JSON.stringify(args)}));
  const result=[{type:"text",text:"evidence"}];
  assert.deepEqual(native(pi,"tool_execution_end",{toolCallId:"a",result,isError:false}),
    native(dsh,"tool/result",{message:{toolCallId:"a",content:result,isError:false}}));
  assert.deepEqual(native(pi,"turn_end",{message:{stopReason:"stop"}}),
    native(dsh,"turn/end",{reason:{kind:"completed"}}));
  assert.equal(native(pi,"turn_end",{message:{stopReason:"toolUse"}}).data.completed,false);
  assert.equal(native(dsh,"step/end",{}),undefined);
});

test("provider boundary verifies Pi payload and requires a single DSH preparation",async()=>{
  const body={model:"deepseek-flash",messages:[]};
  const pi=getAdapter("pi"),dsh=getAdapter("dsh");
  assert.throws(()=>pi.beforeRequest({body}),/diverged/);
  assert.throws(()=>pi.beforeRequest({body,pending:{payload:{}}}),/diverged/);
  pi.beforeRequest({body,pending:{payload:structuredClone(body)}});
  const prepared=[];
  const bridge={dsh:true,stream:true,prepare:(...args)=>prepared.push(args)};
  const request={body,path:"/messages",bridge};
  await assert.rejects(dsh.beforeRequest({...request,body:{dsh_session_log:true}}),/telemetry/);
  await dsh.beforeRequest(request);
  await assert.rejects(dsh.beforeRequest(request),/hook missing/);
  assert.deepEqual(prepared,[[body,"/messages"]]);
});

test("native DSH and Pi boundaries",async()=>{
  const request=markAgentLoopRequest(deepFreeze({
    model:"deepseek-flash",messages:[{role:"user",content:"alpha\nbeta"}]
  }));
  assert.equal(isAgentLoopRequest(request),true);
  assert.throws(()=>{ request.messages[0].content="beta\nalpha"; });
  const copy=structuredClone(request);
  copy.messages[0].content="beta\nalpha";
  assert.equal(outgoingBody(request,copy),copy);
  assert.equal(outgoingBody(request,structuredClone(request)),request);

  const seen=[];
  const key=Symbol.for("ctn.branch");
  const previous=globalThis[key];
  globalThis[key]={
    prepare:async payload=>({...payload,messages:[{role:"user",content:"swapped"}]}),
    checkTool(){},
    event(type){ seen.push(type); }
  };
  try {
    const handlers={};
    observe({on(type,fn){ (handlers[type]??=[]).push(fn); }});
    const payload={model:"deepseek-flash",messages:[{role:"user",content:"original"}]};
    const replaced=await handlers.before_provider_request[0]({payload});
    assert.equal(replaced.messages[0].content,"swapped");
    assert.equal(payload.messages[0].content,"original");
    handlers.provider_stream_event[0]({provider:"deepseek",api:"openai-completions",model:"deepseek-flash"});
    handlers.turn_end[0]({message:{role:"assistant",stopReason:"stop",content:[]}});
    assert.deepEqual(seen,["provider_stream_event","turn_end"]);

    const bridge={stream:false,chunks:0,event(){},checkTool(){}};
    globalThis[key]=bridge;
    let hooked;
    ctnSession({on(name,fn){ if(name==="llm/stream") hooked=fn; }});
    const frozen=markAgentLoopRequest(deepFreeze({model:"deepseek-flash",messages:[]}));
    const stream=hooked(frozen,async function* next(){ yield {type:"chunk"}; yield {type:"done"}; });
    const chunks=[];
    for await (const chunk of stream) chunks.push(chunk.type);
    assert.equal(bridge.stream,true);
    assert.equal(bridge.chunks,2);
    assert.deepEqual(chunks,["chunk","done"]);
    assert.throws(()=>{ frozen.messages.push({role:"user"}); });
  } finally {
    if(previous===undefined) delete globalThis[key];
    else globalThis[key]=previous;
  }
});

test("question sampling is stable and SWE scheduling is importable",()=>{
  assert.deepEqual(sampleQuestions(3,20261210),sampleQuestions(3,20261210));
  assert.equal(sampleQuestions(3,20261210).length,3);
  assert.equal(sweQuestions().length,50);
  const item=sweTask(1,{task:"Fix the repository.",records:[
    {id:"ref-1.txt",source:"repo",title:"first file",text:"one"},
    {id:"ref-2.txt",source:"repo",title:"second file",text:"two"}
  ]});
  assert.equal(item.domain,"swe");
  assert.equal(item.records.length,2);
  assert.equal(pending([{q:1,harness:"dsh",group:"A",repeat:1}],[1],["dsh"],1).length,3);
});
