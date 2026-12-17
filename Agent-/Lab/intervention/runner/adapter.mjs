import {createInterface} from "node:readline";
import {fork} from "node:child_process";
import {mkdirSync} from "node:fs";
import {join,resolve} from "node:path";
import {getAdapter} from "./adapters/index.mjs";
import {isDeepStrictEqual} from "node:util";

const here=import.meta.dirname;

export function outgoingBody(seen,replacement) {
  return isDeepStrictEqual(seen,replacement)?seen:replacement;
}
const lab=resolve(here,"../..");
const key=Symbol.for("ctn.branch");

// The native clients keep authentication, retry policy and SSE decoding.
// IPC only carries the anonymous request body, decision and native events.
function installBridge() {
  const adapter=getAdapter(process.env.CTN_CHILD);
  const offline=process.env.CTN_OFFLINE==="1";
  const original=globalThis.fetch;
  let pending,preparing=false;
  const allowed=new Set(JSON.parse(process.env.CTN_READ_FILES??"[]").map(p=>resolve(p)));
  const bridge=globalThis[key]={
    checkTool(name,args) {
      if(process.env.CTN_SWE==="1") return;
      const path=args?.file_path??args?.path;
      if(name==="read" && typeof path==="string" && allowed.has(resolve(path))) return;
      process.stderr.write("Blocked tool "+name+" "+(typeof path==="string"?path:"")+"\n");
      process.exit(73);
    },
    event(type,data) { process.send({event:{type,data}}); },
    async prepare(payload,path) {
      if(preparing||pending) throw Error("Concurrent model requests in one branch");
      preparing=true;
      try {
        pending=await new Promise((done,fail)=>{
          process.once("message",msg=>msg.error?fail(Error(msg.error)):done(msg));
          process.send({payload,path});
        });
        return pending.payload;
      } finally { preparing=false; }
    }
  };
  async function transport(resource,init) {
    const req=new Request(resource,init);
    const url=new URL(req.url);
    if (url.origin!=="https://api.deepseek.com" || !/\/(messages|chat\/completions)$/.test(url.pathname)) {
      if (offline || /\/(messages|chat\/completions)$/.test(url.pathname)) return new Response("offline",{status:403});
      return original(resource,init);
    }
    const body=await req.clone().json();
    await adapter.beforeRequest({bridge,body,path:url.pathname,pending});
    if(!pending?.payload) throw Error("Missing prepared model request");
    const reply=pending;
    pending=null;
    if(offline) {
      if(typeof reply.wire!=="string") throw Error("No offline response");
      return new Response(reply.wire,{headers:{"content-type":"text/event-stream","x-request-id":"ctn"}});
    }
    if(reply.wire!==undefined) throw Error("Offline reply in live mode");
    const headers=new Headers(req.headers);
    headers.delete("content-length");
    // undici rejects a rebuilt Request with ERR_INVALID_URL. Send the URL and the
    // serialized copy directly. That copy is the intervention when it differs.
    const forwarded={method:req.method,headers,body:JSON.stringify(outgoingBody(body,reply.payload))};
    if(req.signal) forwarded.signal=req.signal;
    return original(url.href,forwarded);
  }
  Object.defineProperty(globalThis,"fetch",{get:()=>transport,set:()=>{},configurable:false});
}
if(process.send && process.env.CTN_CHILD) installBridge();

export function runAgent(harness,home,work,task,provide,timeout=90000,options={}) {
  const adapter=getAdapter(harness);
  const {live=false,model="deepseek-flash",swe=false,onEvent}=options;
  mkdirSync(home,{recursive:true});
  const launch=adapter.start({home,work,task,model,swe,live});
  const env={...process.env,...launch.env,NODE_COMPILE_CACHE:join(home,"..",".cache"),
    CTN_READ_FILES:JSON.stringify(options.files??[]),CTN_SWE:swe?"1":"0",CTN_CHILD:harness,CTN_OFFLINE:live?"0":"1"};
  for(const k of Object.keys(env)) if(/(TOKEN|CREDENTIAL|SECRET|API_KEY|PASSWORD)/i.test(k)) delete env[k];
  env.DEEPSEEK_API_KEY=live?process.env.DEEPSEEK_API_KEY:"offline-test-only";
  if (!env.DEEPSEEK_API_KEY) throw Error("Missing DEEPSEEK_API_KEY");
  const child=fork(join(lab,launch.cli),launch.args,{cwd:work,env,silent:true,windowsHide:true,execArgv:["--import",import.meta.url]});
  child.stdin.on("error",()=>{});
  child.stdin.end(launch.stdin);
  return new Promise((done,reject)=>{
    let stderr="",failure,requests=0;
    const events=[];
    const stop=err=>{failure??=err; child.kill()};
    const timer=setTimeout(()=>stop(Error("Agent timeout")),timeout);
    child.stdout.setEncoding("utf8");
    createInterface({input:child.stdout,crlfDelay:Infinity}).on("line",line=>{
      if(!line.startsWith("{")) return;
      try { events.push(JSON.parse(line)); } catch { stop(Error("invalid Harness JSONL")); }
    });
    child.stderr.on("data",buf=>{stderr=(stderr+buf).slice(-1600)});
    child.on("error",stop);
    child.on("message",async msg=>{
      try {
        if(msg.event) {
          const event=adapter.normalize(msg.event);
          if(event) onEvent?.(event);
          return;
        }
        if(!msg.payload) return;
        const data=await provide(msg,++requests,events);
        if(child.connected) child.send(typeof data==="string"?{payload:msg.payload,wire:data}:data);
      } catch(err) {stop(err)}
    });
    child.on("close",code=>{
      clearTimeout(timer);
      if(failure) return reject(failure);
      if(code || !requests) return reject(Error(harness+" exit "+code+" "+stderr+" "+JSON.stringify(events.at(-1)??{}).slice(-500)));
      done(events);
    });
  });
}
