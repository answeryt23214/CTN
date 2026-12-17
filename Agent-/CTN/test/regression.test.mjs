import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {archiveDir} from "../file_system/location.ts";
import {audit} from "../index.ts";

const read=file=>readFileSync(file,"utf8").replace(/^\uFEFF/,"").trim();
const validation=archiveDir("intervention","offline-validation");
test("verify all offline Git commits and checkpoints",{skip:!existsSync(validation)},()=>{
  const {branches,responses,cases,feedback}=audit(validation);
  assert.deepEqual([branches,responses,cases,feedback],[240,1200,20,960]);
});

const legacy=archiveDir("deepsearch","legacy");
for(const agent of ["pi","dsh"]) {
  test(agent+" historical scores and snapshots",{skip:!existsSync(legacy)},()=>{
    const base=join(legacy,agent+"-50-records");
    const {rows}=JSON.parse(read(join(legacy,agent+"-50-summary.json")));
    const index=read(join(base,"index.csv.txt")).split(/\r?\n/).slice(1);
    assert.equal(rows.length,50);
    assert.equal(index.length,50);
    assert.equal(new Set(rows.map(r=>r.question)).size,50);
    for(const row of rows){
      const entry=index.find(line=>line.startsWith(row.question+",")).split(",");
      assert.deepEqual(entry.slice(2,4),[row.acceptor,row.proposer]);
      assert.ok(existsSync(join(base,entry[6])));
      for(const role of ["acceptor","proposer"]){
        const dir=join(base,"store","q"+row.question,role);
        assert.ok(read(join(dir,"task.txt")));
        JSON.parse(read(join(dir,"meta.json.txt")));
      }
    }
  });
}

const delivery=archiveDir("swe","delivery");
test("SWE delivery contains all 50 archived triplets",{skip:!existsSync(delivery)},()=>{
  const rows=read(join(delivery,"runs.jsonl")).split(/\r?\n/).map(line=>JSON.parse(line));
  assert.equal(rows.length,150);
  const tasks=Map.groupBy(rows,r=>r.question_id);
  assert.equal(tasks.size,50);
  for(const group of tasks.values()) assert.deepEqual(group.map(r=>r.harness).sort(),["dsh","none","pi"]);
});
