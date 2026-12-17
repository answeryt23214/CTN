import { isDeepStrictEqual as equal } from "node:util";
import { measure } from "../diff/values.ts";
import { normalize,denominators } from "../diff/normalize.ts";
import { inspect, history, type Entry, type Frame, type Data } from "./store.ts";

function ratio(count:number,total:number) {
  return {count,total,value:total?count/total:null};
}
function duplicates(items:Entry[]) {
  const unique=new Map(items.map(x=>[x.id,x.text]));
  return {id:ratio(items.length-unique.size,items.length),
    sameText:ratio(unique.size-new Set(unique.values()).size,unique.size)};
}
export function recordDiff(left:Entry[],right:Entry[]) {
  const a=new Map(left.map(r=>[r.id,r])), b=new Map(right.map(r=>[r.id,r]));
  const added=[...b.keys()].filter(id=>!a.has(id)), removed=[...a.keys()].filter(id=>!b.has(id));
  const modified:string[]=[],provenance:string[]=[];
  const compressed=[];
  for(const r of b.values()) {
    const old=a.get(r.id);
    if(old && old.text!==r.text) modified.push(r.id);
    else if(old && old.source!==r.source) provenance.push(r.id);
    if(!r.from?.length || equal(r,old)) continue;
    const sources=r.from.map(id=>a.get(id));
    if(sources.some(x=>!x)) continue;
    const before=sources.reduce((n,s)=>n+(s?.tokens??NaN),0);
    compressed.push({id:r.id,from:r.from,before:Number.isFinite(before)?before:null,after:r.tokens??null,
      reduction:before>0 && r.tokens!=null?1-r.tokens/before:null});
  }
  let count=0,total=0;
  const ambiguous:string[]=[];
  for(const list of new Set(left.map(r=>r.list??""))) {
    const ids=(rows:Entry[])=>rows.filter(r=>(r.list??"")===list).map(r=>r.id);
    const x=ids(left),y=ids(right);
    const common=x.filter(id=>y.includes(id));
    if(new Set(common).size!==common.length||y.filter(id=>x.includes(id)).length!==common.length) {
      ambiguous.push(list);
      continue;
    }
    const pos=common.map(id=>y.indexOf(id));
    for(let i=0;i<pos.length;i++) for(let j=i+1;j<pos.length;j++) {
      total++;
      if(pos[i]>pos[j]) count++;
    }
  }
  const ids=new Set([...a.keys(),...b.keys()]);
  const shares={
    added:ratio(added.length,ids.size),removed:ratio(removed.length,ids.size),
    modified:ratio(modified.length,ids.size),provenance:ratio(provenance.length,ids.size)
  };
  return {added,removed,modified,provenance,compressed,shares,duplicates:[duplicates(left),duplicates(right)],
    reorder:{...ratio(count,total),ambiguous,reason:total?null:ambiguous.length?"ambiguous":"insufficient_common_records"}};
}
export function actionKey(actions:Data[],mode:"type"|"target"|"full"="full") {
  return actions.map(a=>({name:a.name,args:mode==="full"?a.args:undefined,target:mode==="type"?undefined:a.target})).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
}
export function actionDiff(left:Data[],right:Data[]) {
  const typeChanged=!equal(actionKey(left,"type"),actionKey(right,"type"));
  const targetChanged=!equal(actionKey(left,"target"),actionKey(right,"target"));
  return {typeChanged,targetChanged,changed:!equal(actionKey(left),actionKey(right))};
}
export function frameDiff(a:Frame,b:Frame) {
  const actions=actionDiff(a.actions,b.actions);
  return {records:a.records&&b.records?recordDiff(a.records,b.records):null,
    requestChanged:!equal(a.request,b.request),actionsChanged:actions.changed,
    actionsTypeChanged:actions.typeChanged,actionsTargetChanged:actions.targetChanged,
    termination:[a.step.reason,b.step.reason],interventions:[a.intervention,b.intervention]};
}
export function compareTrace(left:string,right:string) {
  const a=inspect(left),b=inspect(right);
  const m=measure(a.commit,b.commit);
  return {version:1,left:a.commit,right:b.commit,...frameDiff(a,b),raw:m.raw,sizes:m.sizes,
    denominators:denominators(m.sizes),normalized:normalize(m)};
}
export function trajectory(left:string,right:string) {
  const a=history(left),b=history(right);
  const cp=a.slice().reverse().find(x=>x.step.kind==="checkpoint"&&b.some(y=>y.commit===x.commit));
  if(!cp) throw Error("找不到共同检查点");
  function tail(rows:typeof a) {
    const result=rows.slice(rows.findIndex(x=>x.commit===cp!.commit)+1);
    if(result.some(x=>x.step.kind==="checkpoint")) throw Error("分支包含后续检查点，请指定相同区间");
    return result;
  }
  const x=tail(a),y=tail(b);
  const steps:Data[]=[];
  for(let i=0;i<Math.max(x.length,y.length);i++) {
    const l=x[i]?.commit,r=y[i]?.commit;
    steps.push({k:i+1,left:l??null,right:r??null,diff:l&&r?compareTrace(l,r):null});
  }
  return {checkpoint:cp.commit,steps};
}
