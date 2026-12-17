import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Trace,inspect,history,traceRoot,exportTrace,forkTrace,trajectory,recordDiff,releaseTrace,checkpoint,judge,clean} from "../index.ts";
import {classify} from "../index.ts";
import {spawnSync} from "node:child_process";
import {gitAt} from "../trace/store.ts";

test("message-internal order, duplicates, compression and provenance",()=>{
  const [a,b,c]=["a","b","c"].map(id=>({id,text:id,tokens:2}));
  const swap=recordDiff([a,b,c],[b,a,c]);
  assert.equal(swap.reorder.value,1/3);
  assert.deepEqual(swap.modified,[]);
  assert.equal(recordDiff([a,b],[b]).reorder.value,null);
  assert.equal(recordDiff([a,b,b],[b,a,b]).reorder.value,null);
  const d=recordDiff([a,b,c],[{...a,source:"read"},a,{id:"d",text:"bc",from:["b","c"],tokens:1}]);
  assert.equal(d.compressed[0].reduction,.75);
  assert.equal(d.duplicates[1].id.value,1/3);
  assert.deepEqual(d.removed,["b","c"]);
  assert.equal(clean({apiKey:"secret"}).apiKey,"[redacted]");
});

test("ten responses, one checkpoint, independent branches and no mutation of earlier objects",()=>{
  process.env.CTN_ROOT=mkdtempSync(join(tmpdir(),"ctn-test-"));
  const root=traceRoot(),base=forkTrace(root,"base");
  const trace=new Trace(base,{branch:"base"});
  const a={id:"a",text:"A"},b={id:"b",text:"B"};
  function step(rec,records,k) {
    rec.event({type:"request",payload:{messages:records,authorization:"secret"},records});
    if(k===2) rec.event({type:"request",retry:true,payload:{messages:records}});
    rec.event({type:"response",payload:{text:"",tool_calls:[{id:"tool"}]},inputTokens:15});
    rec.event({type:"action",name:"read",callId:"tool",target:records[0].id});
    assert.throws(()=>rec.event({type:"step_end"}));
    rec.event({type:"feedback",callId:"tool",result:"response"});
    return rec.event({type:"step_end"});
  }
  trace.event({type:"task",text:"hello"});
  for(let i=1;i<=10;i++) step(trace,[a,b],i);
  const rows=history("base");
  assert.equal(rows.length,11);
  assert.equal(rows.at(-1).step.k,10);
  assert.equal(rows[2].step.retries,1);
  const cp=checkpoint(base,{id:"point",request:{messages:[a,b]}});
  assert.equal(inspect(cp).checkpoint.restorable,false);
  const x=forkTrace(cp,"x"),y=forkTrace(cp,"y");
  const plugins=dir=>JSON.parse(readFileSync(join(dir,"plugins.json"),"utf8"));
  assert.deepEqual(plugins(x),plugins(base));
  const left=step(new Trace(x),[a,b],1), right=step(new Trace(y),[b,a],1);
  assert.equal(gitAt(x,"rev-parse","HEAD^"),cp);
  assert.equal(gitAt(y,"rev-parse","HEAD^"),cp);
  const change=trajectory("x","y").steps[0].diff;
  assert.equal(change.records.reorder.value,1);
  assert.equal(change.normalized.context_order_changed,1);
  assert.equal(change.actionsChanged,true);
  assert.equal(change.actionsTypeChanged,false);
  assert.equal(change.actionsTargetChanged,true);
  assert.equal(inspect(left).step.absolute,11);
  assert.equal(inspect(right).step.k,1);
  assert.equal(inspect(left).request.authorization,"[redacted]");
  assert.equal([...exportTrace("x")].length,11);
  const broken=new Trace(x);
  broken.event({type:"request",payload:{messages:[]}});
  assert.equal(inspect(broken.close()).step.kind,"incomplete");
  judge({commit:right,score:1});
  assert.equal(gitAt(y,"rev-parse","HEAD"),right);
  assert.throws(()=>forkTrace(cp,"../invalid"));
  for(const name of ["x","y","base"]) releaseTrace(name);
  assert.equal(inspect("y").commit,right);
});

test("record launches only the supplied Agent and preserves roles, score and snapshot",()=>{
  const dir=mkdtempSync(join(tmpdir(),"ctn-agent-"));
  process.env.CTN_ROOT=dir;
  const cli=(...args)=>spawnSync(process.execPath,[join(import.meta.dirname,"../ctn.ts"),"-C",dir,...args],
    {encoding:"utf8",env:{...process.env,DEEPSEEK_API_KEY:""}});
  const adapter=`
    require("node:fs").appendFileSync("calls",process.env.CTN_MODE+" "+process.env.CTN_TASK);
    console.log(JSON.stringify({type:"context",plugin:"search",id:"a",text:"Paris"}));
    console.log(JSON.stringify({type:"model",text:"Paris, Berlin"}));
    console.log(JSON.stringify({type:"answer",text:"Paris, Berlin"}));`;
  const run=cli("record","--question","1","--run","smoke","--task","cities",
    "--ground-truth","berlin, paris","--ground-truth-set","--",process.execPath,"-e",adapter);
  assert.equal(run.status,0,run.stderr);
  assert.equal(readFileSync(join(dir,"calls"),"utf8"),"proposer cities");
  const store=join(dir,"store"), commit=gitAt(store,"rev-parse","smoke-q01-proposer");
  assert.deepEqual(run.stdout.trim().split(/\r?\n/),["proposer "+commit,"proposer-score 1","--- proposer","Paris, Berlin"]);
  assert.equal(gitAt(store,"branch","--list","smoke-*","--format=%(refname:short)"),"smoke-q01-proposer");
  assert.deepEqual(classify(["search"],commit),{提交者:["search"],接受者:"模型"});
  assert.equal(JSON.parse(gitAt(store,"notes","show",commit)).score,1);
  assert.equal(history(commit).at(-1).step.available,false);
  assert.throws(()=>inspect(commit),/历史提交/);
});

test("removed commands and APIs are unavailable",async()=>{
  const api=await import("../index.ts");
  assert.equal("startPair" in api || "flushRuns" in api,false);
  for(const name of ["report","renderReport","analyze","analyzeDirectory","scheduleNormalize","flushNormalize"]) assert.equal(name in api,false);
  for(const name of ["pair","analyze","report"]) {
    const cli=spawnSync(process.execPath,[join(import.meta.dirname,"../ctn.ts"),name],{encoding:"utf8"});
    assert.equal(cli.status,1);
    assert.match(cli.stderr,/未知子命令/);
  }
});
