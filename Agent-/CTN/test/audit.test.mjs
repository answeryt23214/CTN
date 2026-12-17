import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {Trace,forkTrace,checkpoint,inspect,checkpointPath,traceRoot,verify,audit,loadRuns} from "../index.ts";
import {interventionDiff} from "../audit/audit.ts";

test("missing steps, duplicate repetitions and unverified token counts",()=>{
  const row={mode:"offline",q:1,harness:"pi",model:"m",point:"cp",group:"A",repeat:1,
    steps:[{commit:"x",k:1,eligible:true,swapped:false,before:"a",after:"a",actions:[]}]};
  assert.throws(()=>verify([row,row]),/duplicate/);
  assert.throws(()=>verify([{...row,steps:[]}]),/missing/);
  assert.throws(()=>verify([{...row,mode:"real"}]),/token/);
  assert.throws(()=>interventionDiff({intervention:{pair:["x","y"],original:{},eligible:false},
    records:[],request:{hidden:"mutation"}}));
});

test("audit reads real Git history without generating files",()=>{
  const dir=mkdtempSync(join(tmpdir(),"ctn-audit-"));
  process.env.CTN_ROOT=dir;
  const base=traceRoot();
  const payload={messages:[{role:"user",content:"one\ntwo"}]};
  const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
  const point=checkpoint(forkTrace(base,"base"),{id:"point",request:payload,path:join(dir,"states","sample.json")});
  assert.equal(inspect(point).checkpoint.path,"states/sample.json");
  const rows=[];
  for(const group of "ABCD"){
    const branch="case-"+group;
    const meta={q:1,mode:"offline",model:"fake",harness:"demo",group,branch,repeat:1};
    const trace=new Trace(forkTrace(point,branch),meta);
    const swapped=group==="B"||group==="C";
    const records=[{id:"1",text:"one",list:"catalogue"},{id:"2",text:"two",list:"catalogue"}];
    const request=structuredClone(payload);
    if(swapped) {records.reverse();request.messages[0].content="two\none"}
    const step={k:1,eligible:true,swapped,before:digest(payload),after:digest(request)};
    trace.event({type:"request",payload:request,records,intervention:{...step,group,pair:["1","2"],original:payload}});
    trace.event({type:"response",payload:{text:"done"}});
    const commit=trace.event({type:"step_end",reason:"submit"});
    rows.push({...meta,point,steps:[{...step,actions:[],commit,reason:"submit"}]});
  }
  const file=join(dir,"runs.jsonl");
  writeFileSync(file,rows.map(r=>JSON.stringify(r)).join("\n"));
  assert.deepEqual(loadRuns(dir),rows);
  assert.equal(audit(dir).branches,4);
  for(const name of ["audit.json","changes.jsonl","evolution.csv","summary.json","report.html","log"])
    assert.ok(!existsSync(join(dir,name)));
  rows[0].steps[0].commit=rows[1].steps[0].commit;
  writeFileSync(file,rows.map(r=>JSON.stringify(r)).join("\n"));
  assert.throws(()=>audit(dir),/run identity/);
});

test("resolve relocated snapshots only inside the requested root",()=>{
  const dir=mkdtempSync(join(tmpdir(),"ctn-path-"));
  for(const file of ["states/a/file.json","C:\\old\\states\\a\\file.json","/old/states/a/file.json"])
    assert.equal(checkpointPath(file,dir),join(dir,"states/a/file.json"));
  assert.throws(()=>checkpointPath("../file.json",dir));
});
