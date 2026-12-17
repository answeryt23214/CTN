import {strict as assert} from "node:assert";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {inspectMany,gitAt,checkpointPath,type Data,type Frame} from "../trace/store.ts";
import {storeDirFor} from "../file_system/location.ts";
import {recordDiff} from "../trace/compare.ts";
import {roots,loadRuns,groups,type Run} from "./load.ts";

const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
export function verify(rows:Run[]) {
  if(!rows.length) throw Error("empty runs");
  const ref=rows[0],seen=new Set(),requests:Record<string,string>={};
  if(rows.some(r=>!r.steps?.length)) throw Error("missing steps");
  for(const r of rows) {
    if(!r.mode||!r.model||!r.harness||r.q==null||!r.point||!Number.isInteger(r.repeat)) throw Error("missing run identity");
    if((["q","model","harness","mode","point","domain"] as const).some(f=>r[f]!==ref[f])) throw Error("mixed strata");
    const key=r.group+"-"+r.repeat;
    if(!groups.includes(r.group)||seen.has(key)) throw Error("duplicate/invalid arm");
    seen.add(key);
    for(const [i,s] of r.steps.entries()) {
      if(!Array.isArray(s.actions)||typeof s.swapped!=="boolean"||typeof s.eligible!=="boolean"||s.k!==i+1||!s.before||!s.after||!s.commit) throw Error("invalid step");
      if(s.turn!=null && (!Number.isInteger(s.turn) || s.turn<1 || s.turn>s.k)) throw Error("invalid turn");
      if(!i && (!s.eligible || s.before!==ref.steps[0].before)) throw Error("checkpoint drift");
      const expected=s.eligible&&(r.group==="C"||r.group==="B"&&s.k===1);
      if(expected!==s.swapped||s.swapped===(s.before===s.after))
        throw Error(`exposure mismatch: ${r.branch} k=${s.k} expected swapped=${expected}, got ${s.swapped}`);
      if(r.group==="D" && s.before!==s.after) throw Error("sham changed the prompt");
      if(!i) {
        requests[String(s.swapped)]??=s.after;
        if(requests[String(s.swapped)]!==s.after) throw Error("first request mismatch");
      }
    }
    if(r.mode!=="offline"&&r.tokenCheck!=="native-first-input") throw Error("unverified token equality");
  }
}


// Check the exact change on the wire without using the experiment's perturbation code.
export function interventionDiff(f:Frame) {
  const info=f.intervention;
  assert(info&&Array.isArray(info.pair)&&info.pair.length===2&&info.pair[0]!==info.pair[1]);
  const [a,b]=info.pair as string[];
  const records=f.records??[];
  const member=records.find(r=>r.id===a||r.id===b);
  const list=member?member.list:info.list??"catalogue";
  const visible=records.filter(r=>r.list===list);
  const before=visible.slice();
  const expected=structuredClone(info.original);
  if(info.eligible) {
    const first=info.swapped?b:a,second=info.swapped?a:b;
    const i=visible.findIndex(r=>r.id===first);
    assert(i>=0 && visible[i+1]?.id===second,"pair missing or out of order");
    if(info.swapped) [before[i],before[i+1]]=[before[i+1],before[i]];
    const one=before[i].text,two=before[i+1].text;
    const target=one+"\n"+two;
    let matches=0;
    function exchange(v:unknown):unknown {
      if(typeof v==="string" && v.includes(target)) {
        matches+=v.split(target).length-1;
        return info!.swapped?v.replace(target,()=>two+"\n"+one):v;
      }
      if(Array.isArray(v)) return v.map(exchange);
      if(v&&typeof v==="object") return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,exchange(x)]));
      return v;
    }
    const reconstructed=exchange(expected);
    assert.equal(matches,1,"ambiguous or missing record pair");
    assert.deepEqual(reconstructed,f.request,"unexpected request mutation");
  } else {
    assert.deepEqual(expected,f.request);
    assert(!visible.some(r=>r.id===a)||!visible.some(r=>r.id===b),"inconsistent exposure");
  }
  const local=recordDiff(before,visible);
  if(!info.eligible) local.reorder={...local.reorder,value:null,reason:"pair_not_present"};
  if(info.eligible) assert.equal(local.reorder.count,Number(info.swapped));
  return local;
}

export function inspectExperiment(dir:string) {
  const totals={cases:0,branches:0,responses:0,actions:0,feedback:0,checks:0,exposures:{A:0,B:0,C:0,D:0}};
  const data:Run[]=[];
  const points=new Set<string>();
  for (const root of roots(dir)) {
    const store=storeDirFor(root);
    const rows=loadRuns(root);
    data.push(...rows);
    const git=(...args:string[])=>gitAt(store,...args);
    const parents=new Map(git("rev-list","--branches","--parents").split("\n").map(line=>line.split(" ") as [string,string]));
    const heads=new Map(git("for-each-ref","--format=%(refname:short) %(objectname)","refs/heads").split("\n").map(line=>line.split(" ") as [string,string]));
    for(const [point,runs] of Map.groupBy(rows,r=>r.point)) {
      verify(runs);
      const identity=JSON.stringify([runs[0].mode,runs[0].domain,runs[0].model,runs[0].harness,runs[0].q]);
      if(points.has(identity)) throw Error("duplicate question or multiple checkpoints "+identity);
      points.add(identity);
      assert.equal(new Set(runs.map(r=>r.group)).size,4);
      const [cp]=inspectMany([point],store);
      assert.equal(cp.step.kind,"checkpoint");
      assert(cp.checkpoint);
      if(cp.checkpoint.restorable) {
        const state=JSON.parse(readFileSync(checkpointPath(cp.checkpoint.path,root),"utf8"));
        assert.equal(digest(state),cp.checkpoint.sha256);
      }
      totals.cases++;
      const ids=runs.flatMap(run=>run.steps.map(s=>s.commit));
      const batch=inspectMany(ids,store);
      const branches=new Set<string>();
      let pair:string[]|undefined,firstInput:number|undefined;
      if(runs[0].mode==="live") {
        const count=runs.length/4;
        assert(Number.isInteger(count)&&count>=2,"need balanced repeats");
        for(const r of runs) assert(r.repeat>=1&&r.repeat<=count&&r.taskHash&&r.taskHash===runs[0].taskHash,"unbalanced repeats or changed task");
      }
      for(const run of runs) {
        let parent=point;
        assert(run.branch&&!branches.has(run.branch),"duplicate branch");
        const list=batch.splice(0,run.steps.length);
        branches.add(run.branch);
        let input=0,output=0,elapsed=0;
        totals.branches++;
        for(const [i,f] of list.entries()) {
          const s=run.steps[i];
          assert.equal(parents.get(f.commit),parent);
          parent=f.commit;
          assert.equal(f.step.k,i+1);
          if(run.mode==="live") {
            assert.equal(f.step.taskHash,run.taskHash);
            assert(f.step.inputTokens>0&&f.step.outputTokens>0,"missing native usage");
            if(!i) {
              firstInput??=f.step.inputTokens;
              assert.equal(f.step.inputTokens,firstInput,"unequal initial prompt token counts");
            }
            input+=f.step.inputTokens;
            output+=f.step.outputTokens;
            elapsed+=f.step.wallMs;
            assert.equal(f.step.reason,i===list.length-1?"submit":null);
          }
          for(const key of ["branch","harness","q","group","repeat","mode","model"] as const)
            assert.equal(f.step[key],run[key],"run identity mismatch: "+key);
          assert.equal(f.step.checkpointId,cp.checkpoint.id);
          assert.equal(f.step.reason,s.reason);
          assert(f.intervention && f.records,"missing intervention or records");
          assert.equal(f.intervention.eligible,s.eligible);
          if(f.intervention.before!=null) assert.equal(f.intervention.before,s.before);
          if(f.intervention.after!=null) assert.equal(f.intervention.after,s.after);
          assert.equal(f.intervention.group,run.group);
          assert.equal(f.intervention.k,s.k,`${run.branch} intervention k=${s.k}`);
          if(run.mode==="live"||f.intervention.sham!=null)
            assert.equal(f.intervention.sham,run.group==="D"&&s.k===1,`${run.branch} sham k=${s.k}`);
          if(s.firstCallId!==undefined) {
            const first=f.response?.message?.content?.find((part:Data)=>part.type==="toolCall"||part.type==="tool-call");
            assert.equal(s.firstCallId,first?.id??null,"first tool call mismatch");
            if(first) assert(f.actions.some(a=>a.callId===first.id),"unmatched first tool call");
          }
          if(s.turn!=null) assert.equal(f.step.turn,s.turn);
          pair??=f.intervention.pair;
          assert.deepEqual(f.intervention.pair,pair);
          assert.equal(f.step.kind,"response");
          assert.deepEqual(f.actions,s.actions);
          assert.equal(digest(f.request),s.after);
          assert.equal(digest(f.intervention.original),s.before);
          if(!i) assert.equal(digest(cp.request),s.before);
          assert.equal(f.intervention.swapped,s.swapped);
          assert.deepEqual(f.actions.filter(a=>a.tool!==false).map(a=>a.callId).sort(),f.feedback.map(x=>x.callId).sort());
          totals.responses++;
          totals.actions+=f.actions.length;
          totals.feedback+=f.feedback.length;
          totals.exposures[run.group]+=Number(s.swapped);
          interventionDiff(f);
          totals.checks++;
        }
        if(run.mode==="live") {
          assert.equal(input,run.inputTokens);
          assert.equal(output,run.outputTokens);
          assert.equal(elapsed,run.elapsed);
          assert([0,1].includes(run.quality?.exact??-1),"missing grade");
        }
        assert.equal(parent,heads.get(run.branch));
      }
    }
    if(heads.size<2) throw Error("missing experiment branches");
  }
  if(!totals.branches) throw Error("no runs");
  return {totals,rows:data};
}

export function audit(dir:string) {
  return inspectExperiment(dir).totals;
}
