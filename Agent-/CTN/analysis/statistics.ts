// Group statistics on top of the existing action comparison.
// Δ subtracts the control group's own repeat-to-repeat fluctuation.
// G compares the late and early post-withdrawal request windows.
import {actionDiff} from "../trace/compare.ts";
import {verify} from "../audit/audit.ts";
import {groupRuns,groups,loadRuns,type Group,type Run} from "../audit/load.ts";
import type {Data} from "../trace/store.ts";

const windowTurns=[1,2,3,4,5];
type Distance={type:number;target:number;behavior:number};

function mean(values:number[]) {
  if(!values.length) return null;
  return values.reduce((sum,value)=>sum+value,0)/values.length;
}
function actionsAt(run:Run,k:number):Data[]|null {
  // verify() checks that k is consecutive. Missing requests stay missing.
  return run.steps[k-1]?.actions??null;
}
function distance(left:Data[],right:Data[]):Distance {
  const diff=actionDiff(left,right);
  const type=Number(diff.typeChanged), target=Number(diff.targetChanged);
  return {type,target,behavior:(type+target)/2};
}
function paired(rows:Run[],turn:number) {
  const found:Distance[]=[];
  for(let i=0;i<rows.length;i++) for(let j=i+1;j<rows.length;j++) {
    const left=actionsAt(rows[i],turn), right=actionsAt(rows[j],turn);
    if(left && right) found.push(distance(left,right));
  }
  return found;
}
function crossed(leftRows:Run[],rightRows:Run[],turn:number) {
  const found:Distance[]=[];
  for(const left of leftRows) for(const right of rightRows) {
    const a=actionsAt(left,turn), b=actionsAt(right,turn);
    if(a && b) found.push(distance(a,b));
  }
  return found;
}
function average(found:Distance[]) {
  return {
    type:mean(found.map(item=>item.type)),
    target:mean(found.map(item=>item.target)),
    behavior:mean(found.map(item=>item.behavior))
  };
}
function mulberry32(seed:number) {
  let state=seed>>>0;
  return ()=>{
    state=Math.imul(state,1664525)+1013904223>>>0;
    return state/4294967296;
  };
}
function resample<T>(rows:T[],random:()=>number) {
  return rows.map(()=>rows[Math.floor(random()*rows.length)]);
}
function interval(values:number[]) {
  if(!values.length) return {low:null,high:null};
  const sorted=[...values].sort((a,b)=>a-b);
  return {low:sorted[Math.floor(0.025*(sorted.length-1))],high:sorted[Math.ceil(0.975*(sorted.length-1))]};
}
function hashSeed(text:string) {
  let seed=2166136261;
  for(const char of text) seed=Math.imul(seed^char.charCodeAt(0),16777619);
  return seed>>>0;
}

function outcomes(rows:Run[]) {
  const exact=rows.map(row=>row.quality?.exact).filter((value):value is number=>value===0||value===1);
  const tokens=rows.filter(row=>row.inputTokens!=null&&row.outputTokens!=null)
    .map(row=>(row.inputTokens??0)+(row.outputTokens??0));
  const elapsed=rows.map(row=>row.elapsed).filter((value):value is number=>typeof value==="number"&&Number.isFinite(value));
  return {n:rows.length,passRate:mean(exact),tokens:mean(tokens),elapsed:mean(elapsed)};
}

function summarize(rows:Run[],draws:number) {
  verify(rows);
  const ref=rows[0];
  const byGroup=Object.fromEntries(groups.map(group=>[group,rows.filter(row=>row.group===group)])) as Record<Group,Run[]>;
  const seed=hashSeed(JSON.stringify([ref.domain,ref.q,ref.model,ref.harness,ref.mode]));
  const turns=windowTurns.map(turn=>{
    const control=byGroup.A;
    const natural=average(paired(control,turn)).behavior;
    const arms=Object.fromEntries(groups.map(group=>{
      const observed=group==="A"?natural:average(crossed(byGroup[group],control,turn)).behavior;
      const delta=observed==null||natural==null?null:observed-natural;
      return [group,{O:observed,delta,type:group==="A"?average(paired(control,turn)).type:average(crossed(byGroup[group],control,turn)).type,
        target:group==="A"?average(paired(control,turn)).target:average(crossed(byGroup[group],control,turn)).target}];
    }));
    const ci=Object.fromEntries(groups.filter(group=>group!=="A").map(group=>{
      if(arms[group].delta==null||draws<1) return [group,{low:null,high:null}];
      const random=mulberry32(seed+turn*97+group.charCodeAt(0));
      const samples:number[]=[];
      for(let draw=0;draw<draws;draw++) {
        const a=resample(control,random), g=resample(byGroup[group],random);
        const base=average(paired(a,turn)).behavior, seen=average(crossed(g,a,turn)).behavior;
        if(base!=null && seen!=null) samples.push(seen-base);
      }
      return [group,interval(samples)];
    }));
    return {k:turn,N:natural,arms,ci};
  });
  const gain=Object.fromEntries(groups.filter(group=>group!=="A").map(group=>{
    const [d2,d3,d4,d5]=turns.slice(1).map(t=>t.arms[group].delta);
    const G=d2==null||d3==null||d4==null||d5==null?null:(d4+d5)/2-(d2+d3)/2;
    return [group,G];
  }));
  return {
    domain:ref.domain??null,q:ref.q,model:ref.model,harness:ref.harness,mode:ref.mode,
    repeats:new Set(rows.map(row=>row.repeat)).size,
    choices:Object.fromEntries(groups.map(group=>[group,byGroup[group].map(run=>{
      const {actions,firstCallId}=run.steps[0];
      // Parallel execution can start in a different order than the model's list.
      const first=firstCallId!=null?actions.find(a=>a.callId===firstCallId):actions.length===1?actions[0]:null;
      return {repeat:run.repeat,first:first?{name:first.name,target:first.target??null}:null,
        types:[...new Set(actions.map(action=>String(action.name)))],
        targets:actions.map(action=>action.target??null)};
    })])),
    turns:turns.map(({k,N,arms,ci})=>({k,N,
      observed:Object.fromEntries(groups.map(group=>[group,byGroup[group].filter(run=>actionsAt(run,k)!=null).length])),
      delta:Object.fromEntries(groups.map(group=>[group,arms[group].delta])),
      type:Object.fromEntries(groups.map(group=>[group,arms[group].type])),
      target:Object.fromEntries(groups.map(group=>[group,arms[group].target])),ci})),
    G:gain,
    outcomes:Object.fromEntries(groups.map(group=>[group,outcomes(byGroup[group])]))
  };
}

export function statistics(dirs:string[],options:{draws?:number}={}) {
  const draws=options.draws??1000;
  const rows=dirs.flatMap(dir=>loadRuns(dir));
  const strata=groupRuns(rows).map(group=>summarize(group,draws));
  const agents=[];
  for(const left of strata) for(const right of strata) {
    if(String(left.harness)>=String(right.harness)) continue;
    if(left.domain!==right.domain||left.q!==right.q||left.model!==right.model||left.mode!==right.mode) continue;
    agents.push({
      domain:left.domain,q:left.q,model:left.model,
      harnesses:[left.harness,right.harness],
      turns:windowTurns.map(turn=>{
        const a=left.turns.find(item=>item.k===turn), b=right.turns.find(item=>item.k===turn);
        return {k:turn,effect:Object.fromEntries(groups.filter(group=>group!=="A").map(group=>{
          const deltaA=a?.delta[group], deltaB=b?.delta[group];
          return [group,deltaA==null||deltaB==null?null:deltaA-deltaB];
        }))};
      }),
      outcomes:{[left.harness]:left.outcomes,[right.harness]:right.outcomes}
    });
  }
  return {window:windowTurns,strata,agents};
}
