import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {actionDiff,groupRuns,statistics} from "../index.ts";

function step(turn,name,target) {
  return {k:turn,turn,commit:"c"+turn,actions:[{name,target,callId:name}],reason:turn===5?"submit":null,
    swapped:false,eligible:true,before:"a",after:"a"};
}
function run(harness,group,repeat,first) {
  return {q:1,domain:"deepsearch",mode:"offline",model:"deepseek-flash",harness,group,repeat,point:"p",branch:harness+"-"+group+"-"+repeat,
    steps:[step(1,"read",first),step(2,"read","two"),step(3,"read","three"),step(4,"read","four"),step(5,"submit","done")].map(s=>{
      const swapped=group==="C"||group==="B"&&s.k===1;
      return {...s,turn:harness==="dsh"?1:s.k,swapped,after:swapped?"b":"a"};
    }),
    quality:{exact:group==="A"?1:0},inputTokens:10,outputTokens:4,elapsed:20};
}

test("action type and target are compared independently",()=>{
  const diff=actionDiff([{name:"read",target:"a"}],[{name:"read",target:"b"}]);
  assert.equal(diff.typeChanged,false);
  assert.equal(diff.targetChanged,true);
  assert.equal(actionDiff([{name:"read",target:"a"}],[{name:"search",target:"a"}]).typeChanged,true);
});

test("delta removes control fluctuation on each request within one native turn",()=>{
  const rows=[];
  for(const harness of ["dsh","pi"]) for(const repeat of [1,2]) {
    rows.push(run(harness,"A",repeat,"alpha"));
    rows.push(run(harness,"B",repeat,harness==="dsh"?"beta":"alpha"));
    rows.push(run(harness,"C",repeat,"beta"));
    rows.push(run(harness,"D",repeat,"alpha"));
  }
  const dir=mkdtempSync(join(tmpdir(),"ctn-stats-"));
  writeFileSync(join(dir,"results.jsonl"),rows.map(row=>JSON.stringify(row)).join("\n"));
  const report=statistics([dir],{draws:40});
  assert.equal(groupRuns(rows).length,2);
  const dsh=report.strata.find(item=>item.harness==="dsh");
  assert.equal(dsh.turns[0].N,0);
  assert.equal(dsh.turns[0].delta.A,0);
  assert.equal(dsh.turns[0].delta.B,0.5);
  assert.equal(dsh.turns[0].delta.D,0);
  assert.equal(dsh.turns[0].type.B,0);
  assert.equal(dsh.turns[0].target.B,1);
  assert.equal(dsh.turns[1].delta.B,0);
  assert.equal(dsh.G.B,0);
  assert.equal(dsh.turns[0].ci.B.low,0.5);
  assert.equal(dsh.outcomes.A.passRate,1);
  assert.equal(report.agents.length,1);
  assert.equal(report.agents[0].turns[0].effect.B,0.5);
  const cli=spawnSync(process.execPath,[join(import.meta.dirname,"../ctn.ts"),"stats",dir],{encoding:"utf8"});
  assert.equal(cli.status,0,cli.stderr);
  assert.equal(JSON.parse(cli.stdout).strata.length,2);
});

test("G needs both post-withdrawal windows, first listed tool is independent of execution order",()=>{
  const dir=mkdtempSync(join(tmpdir(),"ctn-window-"));
  const a=run("dsh","A",1,"a"), b=run("dsh","B",1,"a");
  const rows=[a,run("dsh","A",2,"a"),b];
  function report() {
    writeFileSync(join(dir,"results.jsonl"),rows.map(r=>JSON.stringify(r)).join("\n"));
    return statistics([dir],{draws:0}).strata[0];
  }
  b.steps[1].actions[0].target="different";
  assert.equal(report().G.B,-0.25); // even when delta1 is zero
  b.steps[0].actions.push({callId:"second",name:"read",target:"b"});
  b.steps[0].firstCallId="second";
  const choice=report().choices.B[0];
  assert.equal(choice.first.target,"b");
  assert.deepEqual(choice.targets,["a","b"]);
  b.steps.pop();
  assert.equal(report().G.B,null);
  assert.equal(report().turns[4].observed.B,0);
  Object.assign(b.steps[1],{swapped:true,after:"b"});
  assert.throws(report,/exposure mismatch.*dsh-B-1 k=2/);
});
