import {readFileSync} from "node:fs";
import {join} from "node:path";
import {matchesGroundTruth} from "../../CTN/runner/record.ts";
import {archiveDir,experimentDir,questionDir} from "../../CTN/file_system/location.ts";

const read=file=>readFileSync(file,"utf8");
const dataset=JSON.parse(read(join(import.meta.dirname,"../benchmark/deepsearch_qa/test/deepsearch_qa.json"))).eval;
export const questions=JSON.parse(read(join(import.meta.dirname,"questions-50.json")));

export function sampleQuestions(count,seed=20261210,pool=questions) {
  if(!Number.isInteger(count)||count<1||count>pool.length||!Number.isInteger(seed)) throw Error("Invalid sample");
  const copy=[...pool];
  let state=seed>>>0;
  const random=()=>{ state=Math.imul(state,1664525)+1013904223>>>0; return state/4294967296; };
  for(let i=copy.length-1;i>0;i--) {
    const j=Math.floor(random()*(i+1));
    [copy[i],copy[j]]=[copy[j],copy[i]];
  }
  return copy.slice(0,count).sort((a,b)=>a-b);
}

export function pending(rows,qs,harnesses,repeats,arms=["A","B","C","D"]) {
  const done=new Set(rows.map(row=>[row.q,row.harness,row.group,row.repeat].join(":")));
  const left=[];
  for(const q of qs) for(const harness of harnesses) for(let repeat=1;repeat<=repeats;repeat++) for(const group of arms) {
    if(!done.has([q,harness,group,repeat].join(":"))) left.push({q,harness,group,repeat});
  }
  return left;
}

// References are selected before observing any branch. Only the named evidence
// files are copied, never the earlier model's answer or its execution history.
const reviewed={
  1:{run:"20261217-165623_deepsearch_dsh",records:[
    {id:"web_search-18.txt",source:"Migration Observatory",title:"Foreign-born population as share of total population"},
    {id:"web_fetch-4.txt",source:"ocindex.net",title:"Organised Crime Index data downloads"},
    {id:"pwsh-23.txt",source:"Organised Crime Index tables",title:"2021 and 2023 criminality and resilience by country"},
    {id:"web_search-1.txt",source:"OECD",title:"International Migration Outlook statistical annex"}
  ]},
  // Independent AEC state tables, national totals and the party register.
  // Only these public downloads are exposed, never the archived agent's answer.
  305:{run:"legacy-dsh-q305",records:[
    {id:"web_fetch-19.txt",source:"results.aec.gov.au",title:"House first preferences by party, Western Australia"},
    {id:"web_fetch-20.txt",source:"results.aec.gov.au",title:"House first preferences by party, Queensland"},
    {id:"web_fetch-21.txt",source:"results.aec.gov.au",title:"House first preferences by party, South Australia"},
    {id:"web_fetch-11.txt",source:"results.aec.gov.au",title:"National House first preferences by party and vote type"},
    {id:"web_fetch-18.txt",source:"results.aec.gov.au",title:"Political party abbreviations and registered names"}
  ]}
};
export function deepsearchTask(q,entry=reviewed[q]) {
  const item=dataset[q-1];
  if(!item?.problem||!item.answer?.trim()||!entry) throw Error("Missing question or reviewed catalogue for q"+q);
  const dir=q===305&&entry.run==="legacy-dsh-q305"?archiveDir("deepsearch","legacy","dsh-50-records","store","q305","proposer"):
    questionDir(experimentDir(entry.run),q);
  if(read(join(dir,"task.txt")).trim()!==item.problem.trim()) throw Error("Evidence belongs to another task");
  const records=entry.records.map(r=>{
    if(!/^[\w-]+\.txt$/.test(r.id)) throw Error("Invalid evidence id");
    const text=read(join(dir,"context",r.id));
    if(!text.trim()) throw Error("Empty evidence");
    return {...r,text};
  });
  // Q305 explicitly requests descending vote order. Its reference uses newlines.
  if(q===305) {
    const names=text=>text.toLowerCase().replaceAll("’","'").split(/[,\r\n]+/)
      .map(s=>s.trim().replace(/^australian labor party \(alp\)$/,"australian labor party")).filter(Boolean);
    return {domain:"deepsearch",q,task:item.problem,records,source:entry.run,
      grade:answer=>({exact:Number(JSON.stringify(names(answer))===JSON.stringify(names(item.answer))),method:"ordered-names"})};
  }
  return {domain:"deepsearch",q,task:item.problem,records,source:entry.run,
    grade:answer=>({exact:Number(matchesGroundTruth(answer,item.answer,item.answer_type==="Set Answer")),
      method:"ctn-ground-truth"})};
}
