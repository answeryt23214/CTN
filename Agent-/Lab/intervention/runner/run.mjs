import {join,resolve} from "node:path";
import {existsSync,mkdirSync,readFileSync,writeFileSync,appendFileSync} from "node:fs";
import {parseArgs} from "node:util";
import {fileURLToPath} from "node:url";
import {traceRoot,forkTrace,checkpoint,releaseTrace,clean,inspect,gitAt,audit,loadRuns,verify} from "../../../CTN/index.ts";
import {restoreScene} from "./restore.mjs";
import {armDir,experimentDir,experimentName,internalDir,openExperiment,publishQuestionView,questionDir,resultsFile,
  mainStoreDir,stamp,writeConfig} from "../../../CTN/file_system/location.ts";
import {captureAgent} from "./capture.mjs";
import {getAdapter,harnessNames} from "./adapters/index.mjs";
import {prompt,perturb,digest} from "../perturb.mjs";
import {deepsearchTask,pending,questions,sampleQuestions} from "../../deepsearch-experiment/run-batch.mjs";

const json=path=>JSON.parse(readFileSync(path,"utf8"));
const pilotRows=root=>readFileSync(join(root,"pilot.jsonl"),"utf8").trim().split(/\r?\n/).map(line=>JSON.parse(line));
function validate(item) {
  const records=item.records;
  if(records.length<2||new Set(records.map(r=>r.id)).size!==records.length||
     records.some(r=>!/^[\w.-]+$/.test(r.id)||!r.title||!r.source)||
     (item.domain==="deepsearch"&&new Set(records.map(r=>r.text)).size!==records.length))
    throw Error("Expected distinct, reviewed, unordered records");
}

// Screen on independent control runs only. Never filter completed study branches.
export function screenPilot(config,rows) {
  const report=config.tasks.map(({q,digest:hash})=>{
    const lengths={};
    for(const harness of config.harnesses) {
      const runs=rows.filter(r=>r.q===q&&r.harness===harness);
      if(runs.length!==config.repeats||runs.some(r=>r.group!=="A"||r.taskHash!==hash||r.model!==config.model||
        r.domain!==config.domain||r.repeat<1||r.repeat>config.repeats||
        r.mode!==config.mode||r.steps.at(-1)?.reason!=="submit")) throw Error("Incomplete pilot q"+q+" "+harness);
      verify(runs);
      lengths[harness]=runs.map(r=>r.steps.length);
    }
    return {q,lengths,eligible:Object.values(lengths).flat().every(n=>n>=5)};
  });
  return {report,questions:report.filter(r=>r.eligible).map(r=>r.q)};
}

export async function runExperiment({root,items,harnesses,repeats,model,budget,send,resume=false,pilot=false,fromPilot=null}) {
  const live=!send;
  if(!harnesses.length||new Set(harnesses).size!==harnesses.length) throw Error("Invalid harness list");
  harnesses.forEach(getAdapter);
  if(!items.length||!Number.isSafeInteger(repeats)||repeats<(live&&!pilot?2:1)||!Number.isSafeInteger(budget)||budget<(pilot?5:1))
    throw Error("Invalid questions, repeats or step budget");
  items.forEach(validate);
  const config={kind:pilot?"rq2-pilot":"intervention",fromPilot,unit:"model-request",mode:live?"live":"offline",domain:items[0].domain,
    tasks:items.map(item=>({q:item.q,source:item.source,digest:digest(item)})),harnesses,repeats,model,budget};
  if(resume) {
    if(digest(json(join(root,"config.json")))!==digest(config)) throw Error("Resume configuration or materials changed");
  } else {
    mkdirSync(root);
    openExperiment(root);
    writeConfig(root,config);
  }
  process.env.CTN_ROOT=root;
  const base=traceRoot();
  const refs=new Set(gitAt(mainStoreDir(),"for-each-ref","--format=%(refname:short)","refs/heads").split("\n"));
  const file=pilot?join(root,"pilot.jsonl"):resultsFile(root);
  const rows=!existsSync(file)?[]:pilot?pilotRows(root):loadRuns(root);
  const groups=pilot?["A"]:["A","B","C","D"];
  console.log(root);
  const left=pending(rows,items.map(item=>item.q),harnesses,repeats,groups);
  if(resume) console.log("remaining",left.length);
  for(const item of items) for(const harness of harnesses) {
    const {domain,q,records}=item;
    const swe=domain==="swe";
    const task=prompt(item);
    const id=harness+"-q"+q;
    const state=join(internalDir(root,"states"),id);
    const path=join(state,"snapshot.json"),work=join(state,"corpus");
    mkdirSync(work,{recursive:true});
    publishQuestionView(questionDir(root,q),"",{task});
    const files=swe?[]:records.map(r=>[r.id,r.text]);
    const snapshot={harness,task,session:[],budget,files,source:item.source,model,tools:swe?"repository":["read"]};
    const sha256=digest(snapshot);
    if(!existsSync(path)) writeFileSync(path,JSON.stringify(snapshot),{flag:"wx"});
    for(const [file,text] of files) if(!existsSync(join(work,file))) writeFileSync(join(work,file),text,{flag:"wx"});
    let point,initial;
    if(refs.has(id)) {
      const state=restoreScene(id);
      const cp=inspect(id);
      if(cp.checkpoint?.sha256!==sha256||digest(state)!==sha256) throw Error("Invalid checkpoint");
      point=cp.commit;
      initial=digest(cp.request);
    }
    for(let repeat=1;repeat<=repeats;repeat++) for(let j=0;j<groups.length;j++) {
      const group=groups[(j+repeat-1)%groups.length];
      const key=id+"-"+group+"-"+repeat;
      if(rows.some(r=>r.harness===harness&&r.q===q&&r.group===group&&r.repeat===repeat)) continue;
      if(digest(json(path))!==sha256||files.some(([file,text])=>readFileSync(join(work,file),"utf8")!==text))
        throw Error("Snapshot changed");
      let branch=key,n=1;
      const homes=internalDir(root,"homes");
      while(refs.has(branch)||existsSync(join(homes,branch))) branch=key+"-retry"+(++n);
      const view=armDir(root,q,harness,group,repeat);
      const meta={mode:config.mode,domain,q,harness,model,group,repeat,branch,taskHash:digest(item)};
      const env=swe?await item.start(branch,view):{};
      console.log("Starting",branch);
      try {
        const result=await captureAgent({meta,harness,home:join(homes,branch),work,task,model,live,swe,send,
          files:files.map(([file])=>file),budget,run:env.run,timeout:swe?3000000:600000,
          open(original) {
            if(!point) {
              initial=digest(original);
              point=checkpoint(forkTrace(base,id),{id,request:original,path,sha256,restorable:true,
                scope:swe?"initial-container":"initial-read-only"});
              releaseTrace(id);
            }
            if(digest(original)!==initial) throw Error("Different pre-intervention request "+branch);
            return forkTrace(point,branch);
          },
          transform:(original,k)=>perturb(original,records,group,k)
        });
        const {worktree,commits,...metrics}=result;
        const quality=live?await (env.grade??item.grade)(metrics.answer,metrics.steps):null;
        const row=clean({...meta,point,...metrics,quality,tokenCheck:live?"native-first-input":"unverified-offline"});
        publishQuestionView(view,worktree,{task,answer:row.answer,result:row});
        appendFileSync(file,JSON.stringify(row)+"\n");
        rows.push(row);
        console.log("Completed",branch,row.steps.length,"steps",row.steps[0].inputTokens,"initial tokens");
      } catch(e) {
        mkdirSync(view,{recursive:true});
        appendFileSync(join(view,"errors.jsonl"),JSON.stringify(clean({branch,message:e.message}))+"\n");
        throw e;
      } finally {env.close?.()}
    }
  }
  if(pilot) {
    const report=screenPilot(config,rows);
    writeFileSync(join(root,"screen.json"),JSON.stringify(report,null,2)+"\n");
    return report;
  }
  return audit(root);
}

async function main() {
  const str={type:"string"},flag={type:"boolean"};
  const {values:v}=parseArgs({options:{domain:str,questions:str,sample:str,seed:str,harness:str,model:str,repeats:str,budget:str,
    resume:str,catalog:str,live:flag,"dry-run":flag,pilot:flag,"from-pilot":str}});
  const pilot=!!v.pilot,fromPilot=v["from-pilot"]??null;
  if(fromPilot&&(pilot||v.questions||v.sample)) throw Error("--from-pilot selects the questions");
  const prior=fromPilot?json(join(experimentDir(fromPilot),"config.json")):null;
  const domain=v.domain??"deepsearch",model=v.model??"deepseek-flash";
  const harnesses=!v.harness||v.harness==="both"?harnessNames:[v.harness];
  harnesses.forEach(getAdapter);
  const repeats=Number(v.repeats??(pilot?1:3)),budget=Number(v.budget??(domain==="swe"?100:20));
  if((pilot||prior)&&(domain!=="deepsearch"||budget<5)) throw Error("RQ2 screening requires DeepSearch and budget >= 5");
  if(prior&&(prior.kind!=="rq2-pilot"||prior.unit!=="model-request"||prior.mode!=="live"||prior.domain!==domain||
    prior.model!==model||prior.budget!==budget||digest(prior.harnesses)!==digest(harnesses))) throw Error("Pilot settings mismatch");
  if(!["swe","deepsearch"].includes(domain)||
    !/^deepseek-[\w.-]+$/.test(model)||!Number.isSafeInteger(repeats)||repeats<(pilot?1:2)||!Number.isSafeInteger(budget)||budget<1)
    throw Error("Invalid domain, harness, model, repeats or budget");
  if(v.sample&&v.questions) throw Error("Use either --sample or --questions");
  const task=domain==="swe"?(await import("../../swe/run-swe.mjs")).sweTask:deepsearchTask;
  const pool=domain==="swe"?(await import("../../swe/run-swe.mjs")).sweQuestions():questions;
  const qs=prior?screenPilot(prior,pilotRows(experimentDir(fromPilot))).questions:
    v.sample?sampleQuestions(Number(v.sample),Number(v.seed??20261210),pool):
    v.questions==="manifest"?pool:(v.questions??"1").split(",").map(Number);
  if(!qs.length) throw Error("No questions reached request 5 in every pilot branch");
  if(new Set(qs).size!==qs.length||qs.some(q=>!Number.isSafeInteger(q)||q<1)) throw Error("Invalid question numbers");
  const catalogue=v.catalog?json(v.catalog):null;
  const items=qs.map(q=>{
    if(catalogue&&!catalogue[q]) throw Error("Missing reviewed catalogue for q"+q);
    return task(q,catalogue?.[q]);
  });
  items.forEach(validate);
  if(prior&&items.some(item=>prior.tasks.find(t=>t.q===item.q)?.digest!==digest(item))) throw Error("Pilot materials changed");
  console.log({domain,qs,model,harnesses,repeats,budget,pilot,fromPilot,branches:qs.length*harnesses.length*(pilot?1:4)*repeats});
  if(!v.live||v["dry-run"]) return;
  const env=resolve(import.meta.dirname,"../../../.env");
  if(existsSync(env)) process.loadEnvFile(env);
  if(!process.env.DEEPSEEK_API_KEY) throw Error("Missing DEEPSEEK_API_KEY");
  const root=experimentDir(v.resume??experimentName(stamp(),pilot?"rq2-pilot":"intervention-"+domain));
  console.log(await runExperiment({root,items,harnesses,repeats,model,budget,resume:!!v.resume,pilot,fromPilot}));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main();
