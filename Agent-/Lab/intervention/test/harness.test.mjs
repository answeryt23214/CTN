import test from "node:test";
import assert from "node:assert/strict";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {existsSync,mkdtempSync,readFileSync} from "node:fs";
import {inspectMany} from "../../../CTN/index.ts";

// Protocol fixtures exercise real Harness loops offline. They never measure model quality.
export function fixture(path,payload,file,k) {
  const model=payload.model, id="call"+k;
  const text="fixture complete";
  const chat=path.endsWith("completions");
  const args=JSON.stringify(chat?{path:file}:{file_path:file});
  if(chat) {
    const delta=file?{tool_calls:[{index:0,id,type:"function",function:{name:"read",arguments:args}}]}:{content:text};
    return [{delta:{role:"assistant",...delta},finish_reason:null},{delta:{},finish_reason:file?"tool_calls":"stop"}]
      .map(c=>"data: "+JSON.stringify({id,model,object:"chat.completion.chunk",created:1,choices:[{index:0,...c}]})+"\n\n").join("")+"data: [DONE]\n\n";
  }
  const block=file?{type:"tool_use",id,name:"read",input:{}}:{type:"text",text:""};
  return [
    {type:"message_start",message:{id,model,type:"message",role:"assistant",content:[],usage:{input_tokens:0,output_tokens:0}}},
    {type:"content_block_start",index:0,content_block:block},
    {type:"content_block_delta",index:0,delta:file?{type:"input_json_delta",partial_json:args}:{type:"text_delta",text}},
    {type:"content_block_stop",index:0},
    {type:"message_delta",delta:{stop_reason:file?"tool_use":"end_turn",stop_sequence:null},usage:{output_tokens:0}},
    {type:"message_stop"}
  ].map(event=>"event: "+event.type+"\ndata: "+JSON.stringify(event)+"\n\n").join("");
}

import {runExperiment,screenPilot} from "../runner/run.mjs";
import {deepsearchTask} from "../../deepsearch-experiment/run-batch.mjs";
import {loadRuns} from "../../../CTN/index.ts";
test("real Pi and DSH four-arm flow with offline transport",async()=>{
  const root=join(mkdtempSync(join(tmpdir(),"ctn-cli-")),"run");
  const item=deepsearchTask(1);
  const options={root,items:[item],harnesses:["pi","dsh"],model:"deepseek-flash",repeats:1,budget:5,
    send:({path,payload},k)=>({wire:fixture(path,payload,item.records[k-1]?.id,k)})};
  const totals=await runExperiment(options);
  assert.equal(totals.branches,8);
  assert.equal(totals.responses,40);
  assert.deepEqual(totals.exposures,{A:0,B:2,C:10,D:0});
  for(const row of loadRuns(root)){
    const frames=inspectMany(row.steps.map(s=>s.commit));
    const [first,second]=frames;
    for(const [i,f] of frames.entries()) {
      assert.equal(f.intervention.k,i+1);
      assert.equal(f.intervention.sham,row.group==="D"&&i===0);
      const swapped=row.group==="C"||(row.group==="B"&&i===0);
      const body=JSON.stringify(f.request);
      const [a,b]=item.records.map(r=>body.indexOf(r.id));
      assert.ok(a>=0&&b>=0);
      assert.equal(b<a,swapped);
    }
    assert.equal(row.steps[0].firstCallId,first.actions[0].callId);
    assert.equal(row.steps[0].turn,1);
    assert.equal(row.steps[0].swapped,row.group==="B"||row.group==="C");
    if(row.group==="D") assert.equal(row.steps[0].before,row.steps[0].after);
    assert.equal(first.actions[0].target,item.records[0].id);
    assert.match(JSON.stringify(first.feedback),/External web content/);
    assert.match(JSON.stringify(second.request),/External web content/);
    assert.equal(frames.at(-1).step.reason,"submit");
  }
  assert.deepEqual(await runExperiment({...options,resume:true}),totals);
});

test("independent pilot uses A only and retains short branches outside study results",async()=>{
  const root=join(mkdtempSync(join(tmpdir(),"ctn-screen-")),"pilot");
  const item=deepsearchTask(1);
  const options={root,pilot:true,items:[item],harnesses:["pi"],model:"deepseek-flash",repeats:1,budget:5,
    send:({path,payload},k)=>({wire:fixture(path,payload,k===1?item.records[0].id:null,k)})};
  const report=await runExperiment(options);
  assert.deepEqual(report,{questions:[],report:[{q:1,lengths:{pi:[2]},eligible:false}]});
  assert.equal(existsSync(join(root,"results.jsonl")),false);
  assert.deepEqual(await runExperiment({...options,resume:true}),report);
  await assert.rejects(runExperiment({...options,resume:true,pilot:false}),/configuration/);
  const config=JSON.parse(readFileSync(join(root,"config.json"),"utf8"));
  const row=JSON.parse(readFileSync(join(root,"pilot.jsonl"),"utf8"));
  row.steps=Array.from({length:5},(_,i)=>({...row.steps[0],k:i+1,reason:i===4?"submit":null}));
  assert.deepEqual(screenPilot(config,[row]).questions,[1]);
  assert.throws(()=>screenPilot(config,[{...row,group:"B"}]),/Incomplete pilot/);
  assert.throws(()=>screenPilot({...config,harnesses:["pi","dsh"]},[row]),/Incomplete pilot/);
});
