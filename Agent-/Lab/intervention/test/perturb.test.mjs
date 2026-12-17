import test from "node:test";
import assert from "node:assert/strict";
import {perturb,prompt} from "../perturb.mjs";
import {deepsearchTask} from "../../deepsearch-experiment/run-batch.mjs";
import {existsSync} from "node:fs";
import {archiveDir} from "../../../CTN/file_system/location.ts";
export function synthetic(q) {
  const records=["alpha","beta","gamma","delta"].map((name,i)=>({
    id:name+".txt",source:"archive-"+name,title:"Independent observation "+name,
    text:"Station "+name+" reported "+(q*10+i)+" items."
  }));
  return {q,task:"Offline test "+q+". Inspect the four station reports and identify the largest.",
    records,answers:["delta"],independent:true,unranked:true};
}

test("only swap the copy, pseudo-treatment leaves original untouched",()=>{
  const task=synthetic(1),payload={messages:[{role:"user",content:prompt(task)}]};
  const snapshot=structuredClone(payload);
  for(const [group,k,swapped] of [["A",1,false],["B",1,true],["B",2,false],["C",2,true],["D",1,false]]) {
    const p=perturb(payload,task.records,group,k);
    assert.equal(p.intervention.swapped,swapped);
    assert.deepEqual(payload,snapshot);
    assert.equal(p.records[0].id,swapped?"beta.txt":"alpha.txt");
  }
  assert.equal(perturb({messages:[]},task.records,"C",2).intervention.eligible,false);
  assert.throws(()=>perturb({messages:[]},task.records,"C",1));
});

test("q305 uses only AEC evidence and preserves the requested ranking",
  {skip:!existsSync(archiveDir("deepsearch","legacy","dsh-50-records"))},()=>{
    const task=deepsearchTask(305);
    assert.equal(task.records.length,5);
    for(const record of task.records) assert.match(record.text,/^Fetched https:\/\/results\.aec\.gov\.au\//);
    const names=["Liberal Party of Australia","Australian Labor Party (ALP)","Australian Greens","Australian Democrats","Pauline Hanson's One Nation"];
    assert.equal(task.grade(names.join(", ")).exact,1);
    assert.equal(task.grade(names.reverse().join("\n")).exact,0);
  });
