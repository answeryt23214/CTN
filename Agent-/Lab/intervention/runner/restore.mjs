// Only replay the verified, read-only prefix. Never replay an arbitrary tool from an imported trace.
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync} from "node:fs";
import {join,dirname} from "node:path";
import {checkpointPath,inspect,exportTrace,checkpoint,forkTrace,releaseTrace} from "../../../CTN/index.ts";
import {ctnRoot,internalDir} from "../../../CTN/file_system/location.ts";
import {runAgent} from "./adapter.mjs";

import {digest} from "../perturb.mjs";

export function restoreScene(ref) {
  const cp=inspect(ref).checkpoint;
  if(!cp?.restorable||!["initial-read-only","initial-container","offline-read-prefix"].includes(cp.scope))
    throw Error("不支持此现场");
  const state=JSON.parse(readFileSync(checkpointPath(cp.path),"utf8"));
  if(digest(state)!==cp.sha256) throw Error("现场校验失败");
  if(cp.scope==="initial-read-only") {
    const work=join(dirname(checkpointPath(cp.path)),"corpus");
    for(const [id,text] of state.files??[]) {
      if(!/^[a-z0-9_-]+\.txt$/i.test(id)||readFileSync(join(work,id),"utf8")!==text) throw Error("初始现场不一致");
    }
  }
  return state;
}

export function saveReadPoint(branch,n,name) {
  const steps=[...exportTrace(branch)];
  const next=steps[n];
  if(!Number.isInteger(n)||n<1||!next||next.step.mode!=="offline"||next.step.group!=="A")
    throw Error("需要原序只读轨迹和已记录的下一轮请求");
  const cp=next.checkpoint;
  if(!cp?.restorable||cp.scope!=="initial-read-only") throw Error("无可恢复的初始现场");
  const original=JSON.parse(readFileSync(checkpointPath(cp.path),"utf8"));
  if(digest(original)!==cp.sha256) throw Error("初始现场损坏");
  const state={...original,session:steps.slice(0,n).map(f=>f.commit),budget:original.budget-n};
  const dir=forkTrace(state.session.at(-1),name);
  const path=join(dirname(checkpointPath(cp.path)),name+".json");
  writeFileSync(path,JSON.stringify(state),{flag:"wx"});
  const id=checkpoint(dir,{id:name,request:next.request,path,sha256:digest(state),restorable:true,scope:"offline-read-prefix"});
  releaseTrace(name);
  return id;
}

// Harness prompts include the absolute cwd. Only allow the recorded corpus
// directory to change when replaying a relocated dataset.
function matchesRequest(payload, expected, work) {
  if (digest(payload)===digest(expected)) return true;
  const strings=[];
  JSON.stringify(expected,(_,v)=>{ if(typeof v==="string") strings.push(v); return v; });
  const text=strings.join("\n");
  const old=text.match(/<cwd>\s*([^\r\n<]+)\s*<\/cwd>/)?.[1]
    ?? text.match(/Current working directory: "([^"\r\n]+)"/)?.[1].replaceAll("\\\\","\\");
  if(!old || !old.replaceAll("\\","/").endsWith("/states/"+work.split(/[\\/]/).slice(-2).join("/"))) return false;
  const relocated=JSON.parse(JSON.stringify(payload,(_,v)=>{
    if(typeof v!=="string") return v;
    return v.replaceAll(JSON.stringify(work).slice(1,-1),()=>JSON.stringify(old).slice(1,-1))
      .replaceAll(work,()=>old).replaceAll(work.replaceAll("\\","/"),()=>old.replaceAll("\\","/"));
  }));
  return digest(relocated)===digest(expected);
}

// Only the verified offline prefix may precede the live continuation.
export async function restoreReadPoint(ref,continuation,fixture) {
  const cp=inspect(ref).checkpoint;
  if(cp?.scope!=="offline-read-prefix"||!cp.restorable) throw Error("不支持此现场");
  const state=restoreScene(ref);
  const work=join(dirname(checkpointPath(cp.path)),"corpus");
  for(const [id,text] of state.files) {
    if(!/^[a-z0-9_-]+\.txt$/i.test(id)||readFileSync(join(work,id),"utf8")!==text) throw Error("冻结语料不一致");
  }
  const prefix=state.session.map(inspect);
  const homes=internalDir(ctnRoot(),"homes");
  mkdirSync(homes,{recursive:true});
  const home=mkdtempSync(join(homes,"restore-"));
  let resumed=false;
  const events=await runAgent(state.harness,home,work,state.task,(msg,step)=>{
    const payload=msg.payload;
    payload.tools=payload.tools.filter(t=>(t.name??t.function?.name)==="read");
    const f=prefix[step-1];
    if(f) {
      const action=f.actions[0];
      if(f.actions.length!==1||action.name!=="read"||!state.files.some(([id])=>id===action.target)||
         !matchesRequest(payload,f.request,work)) throw Error("前缀无法复原");
      // Reconstruct the known local protocol fixture and check the saved bytes.
      const wire=fixture(msg.path,payload,action.target,step);
      if(f.response?.wire!==wire) throw Error("非本地只读响应");
      return wire;
    }
    const k=step-prefix.length;
    if(k>state.budget||k===1&&!matchesRequest(payload,cp.request,work)) throw Error("恢复请求或预算不一致");
    resumed=true;
    return continuation({...msg,payload},k);
  },180000,{files:state.files.map(([id])=>id)});
  if(!resumed) throw Error("未到达检查点");
  return events;
}
