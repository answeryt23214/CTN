import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { mainStoreDir, ctnRoot, withStore, traceWorktree, relocateCheckpoint } from "../file_system/location.ts";
import { createWorktree } from "../file_system/worktree.ts";
import { accept } from "../file_system/accept.ts";
import { initStore } from "../file_system/init.ts";

export type Data = Record<string, any>;
export type Entry = { id: string; text: string; source?: string; list?: string; tokens?: number; from?: string[] };
export type Frame = {
  step: Data; request: Data; response: Data | null; actions: Data[]; feedback: Data[];
  intervention: Data | null; records: Entry[] | null; attempts: Data[];
};
export const fields = ["step","request","response","actions","feedback","intervention","records","attempts"] as const;
export function gitAt(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd:dir, encoding:"utf8", windowsHide:true,
    stdio:["ignore","pipe","pipe"], maxBuffer:256*1024*1024 }).trimEnd();
}
export function resolveCommit(ref: string) {
  return gitAt(mainStoreDir(),"rev-parse","--verify","--end-of-options",ref+"^{commit}");
}
export function traceRoot(): string {
  if (!existsSync(join(mainStoreDir(),".git"))) initStore(true);
  const store = mainStoreDir();
  if (!gitAt(store,"rev-list","--all","--max-count=1")) {
    if (gitAt(store,"ls-files","--cached") || gitAt(store,"ls-files","--others","--exclude-standard").split("\n")
      .some(f=>!["context/.gitkeep","system_prompt.txt","user_input.txt","prompt_order.txt",
        "context_order.txt","prepare.jsonl","task.txt","plugins.json","meta.json"].includes(f)) || readFileSync(join(store,"prepare.jsonl"),"utf8").trim()) {
      throw Error("非空仓库需要手动建立初始提交");
    }
    return withStore(store,()=>accept({message:"CTN init"}));
  }
  return gitAt(store,"rev-list","--first-parent","--max-parents=0","HEAD");
}
export function traceDir(branch:string) {
  return traceWorktree(branch, ctnRoot());
}
export function forkTrace(ref:string, branch:string) {
  const dir=traceDir(branch);
  createWorktree(branch, dir, resolveCommit(ref));
  return dir;
}
export function openTrace(branch:string) {
  const dir=traceDir(branch);
  if (!existsSync(join(dir,".git")) || gitAt(dir,"branch","--show-current")!==branch)
    throw Error("工作区与分支不符");
  if (gitAt(dir,"status","--porcelain")) throw Error("工作区有未提交数据，请先检查");
  return dir;
}
export function releaseTrace(branch:string) {
  gitAt(mainStoreDir(),"worktree","remove",openTrace(branch));
}
export function clean<T>(data:T):T {
  return JSON.parse(JSON.stringify(data,(k,v)=>{
    if (/^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[_-]?key|password|access_token|refresh_token|client_secret)$/i.test(k)) return "[redacted]";
    if (typeof v!=="string") return v;
    return v.replace(/Bearer\s+[\w.+/=-]+|\bsk-[A-Za-z0-9_-]{16,}/gi,"[redacted]");
  }));
}
export function put(dir:string,name:string,value:unknown) {
  writeFileSync(join(dir,name+".json"),JSON.stringify(clean(value),null,2)+"\n");
}
export function get<T>(dir:string,name:string):T|null {
  const file=join(dir,name+".json");
  return existsSync(file)?JSON.parse(readFileSync(file,"utf8")):null;
}
// 旧提交中保存的是原机器上的绝对路径。只将 states 下的后缀映射到当前实验目录。
export function checkpointPath(path: string, root = ctnRoot()): string {
  return relocateCheckpoint(path, root);
}

export function checkpoint(dir:string, data:Data) {
  if (!data.request || !data.id) throw Error("检查点缺少 id 或干预前请求");
  const previous=get<Data>(dir,"step");
  const point:Data = {...data,version:1,restorable:!!(data.restorable && data.path && /^[a-f0-9]{64}$/i.test(data.sha256))};
  if (data.path) {
    point.path = relative(ctnRoot(), checkpointPath(data.path)).split(sep).join("/");
  }
  put(dir,"checkpoint",point);
  put(dir,"step",{version:1,kind:"checkpoint",id:data.id,absolute:previous?.absolute??0,k:0});
  return withStore(dir,()=>accept({message:"CTN checkpoint "+String(data.id).slice(0,120)}));
}

// Use git objects, not a checkout, so reads cannot disturb a running branch.
export function readBlobs(paths:string[],store=mainStoreDir()) {
  if (!paths.length) return [];
  const bytes=execFileSync("git",["cat-file","--batch"],{cwd:store,
    input:paths.join("\n")+"\n",windowsHide:true,maxBuffer:256*1024*1024});
  let offset=0;
  return paths.map(()=>{
    const end=bytes.indexOf(10,offset);
    const header=bytes.toString("ascii",offset,end);
    offset=end+1;
    if (header.endsWith(" missing")) return null;
    const size=Number(header.split(" ")[2]);
    if (!Number.isSafeInteger(size)) throw Error("Git 对象长度错误");
    const body=bytes.toString("utf8",offset,offset+size);
    offset+=size+1;
    return body;
  });
}
function objects(paths:string[],store=mainStoreDir()) {
  return readBlobs(paths,store).map(body=>body==null?null:JSON.parse(body));
}
export function history(ref:string) {
  const ids=gitAt(mainStoreDir(),"rev-list","--first-parent","--reverse",resolveCommit(ref)).split("\n");
  const steps=objects(ids.map(id=>id+":step.json"));
  return ids.map((commit,i)=>({commit,step:steps[i]??{kind:"legacy",available:false}}));
}
export function inspect(ref:string): ReturnTypeShape {
  return inspectMany([resolveCommit(ref)])[0];
}
export function inspectMany(commits:string[],store=mainStoreDir()):ReturnTypeShape[] {
  if (commits.some(id=>!/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(id))) throw Error("批量读取需要完整提交号");
  const names=[...fields,"checkpoint"];
  const all=objects(commits.flatMap(id=>names.map(n=>id+":"+n+".json")),store);
  return commits.map((commit,i)=>decode(commit,names,all.slice(i*names.length,(i+1)*names.length)));
}
function decode(commit:string,names:string[],values:any[]): ReturnTypeShape {
  if (!values[0]?.version) throw Error("历史提交无逐轮数据");
  const row=Object.fromEntries(names.map((n,i)=>[n,values[i]]));
  if (row.step.kind==="checkpoint") return {commit,step:row.step,checkpoint:row.checkpoint,
    request:row.checkpoint.request,response:null,actions:[],feedback:[],attempts:[],intervention:null,records:null};
  return {commit,...row} as ReturnTypeShape;
}
type ReturnTypeShape=Frame & {commit:string;checkpoint:Data|null};
export function* exportTrace(ref:string) {
  const ids=history(ref).filter(x=>["response","incomplete"].includes(x.step.kind)).map(x=>x.commit);
  for(let i=0;i<ids.length;i+=10) yield* inspectMany(ids.slice(i,i+10));
}
