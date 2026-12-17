import { withStore } from "../file_system/location.ts";
import { accept } from "../file_system/accept.ts";
import { beginObservation,observeLine,recordTask } from "../runner/observe.ts";
import { prepare } from "../node/prepare.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clean, get, put, checkpoint, fields, type Data, type Frame } from "./store.ts";

function amount(x:unknown) {
  return typeof x==="number" && Number.isFinite(x) && x>=0?x:null;
}
export class Trace {
  dir:string;
  meta:Data;
  obs=beginObservation([]);
  frame:Frame|null=null;
  previous:Data;
  pending:Data[]=[];
  constructor(dir:string, meta:Data={}) {
    this.dir=dir;
    this.meta=clean(meta);
    this.previous=get<Data>(dir,"step")??{};
    for (const line of readFileSync(join(dir,"prepare.jsonl"),"utf8").split("\n").filter(Boolean)) {
      const event=JSON.parse(line);
      for (const id of event.contextAdded??[]) this.obs.knownIds.add(id);
      for (const id of event.contextRemoved??[]) this.obs.knownIds.delete(id);
    }
  }
  event(raw:Data):string|undefined {
    const e=clean(raw);
    if (e.type==="checkpoint") {
      if(this.frame) throw Error("请在请求前创建检查点");
      this.flushPending();
      const hash=checkpoint(this.dir,e);
      this.previous=get<Data>(this.dir,"step")!;
      return hash;
    }
    if (["task","prepare","context","system","order","model","answer"].includes(e.type)) {
      this.pending.push(e);
      return;
    }
    if(e.type==="request") {
      if(!e.payload || typeof e.payload!=="object") throw Error("request 缺少 payload");
      if(e.retry && !this.frame) throw Error("重试缺少原请求");
      if(this.frame) {
        if (!e.retry || this.frame.response) throw Error("上一轮尚未结束");
        this.frame.attempts.push({request:this.frame.request,error:e.reason??null});
        this.frame.request=e.payload;
        if(e.records!==undefined) this.frame.records=e.records;
        if(e.intervention!==undefined) this.frame.intervention=e.intervention;
        return;
      }
      this.frame={
        step:{...this.meta,...e.meta,version:1,kind:"response",k:(this.previous.k??0)+1,
          absolute:(this.previous.absolute??0)+1,checkpointId:get<Data>(this.dir,"checkpoint")?.id??null},
        request:e.payload,response:null,records:e.records??null,attempts:[],actions:[],feedback:[],intervention:e.intervention??null
      };
      return;
    }
    const f=this.frame;
    if(!f) throw Error("事件必须位于 request 之后: "+e.type);
    switch(e.type) {
      case "intervention": f.intervention=e; return;
      case "response":
        if(f.response || !e.payload || typeof e.payload!=="object") throw Error("无效或重复的 response");
        f.response=e.payload;
        Object.assign(f.step,{inputTokens:amount(e.inputTokens),outputTokens:amount(e.outputTokens),modelMs:amount(e.modelMs)});
        return;
      case "action":
        if(!f.response || !e.name || !e.callId || f.actions.some(a=>a.callId===e.callId)) throw Error("动作需要响应、名称和唯一 callId");
        f.actions.push(e); return;
      case "feedback":
        if(!f.actions.some(a=>a.callId===e.callId) || f.feedback.some(a=>a.callId===e.callId)) throw Error("反馈缺少配对或重复");
        f.feedback.push(e); return;
      case "error": return this.finish({reason:"fault",error:e.message??"error"},true);
      case "step_end":
        if(!f.response || f.actions.some(a=>a.tool!==false&&!f.feedback.some(b=>b.callId===a.callId)))
          throw Error("响应或工具反馈不完整");
        return this.finish(e,false);
      default: throw Error("未知事件 "+e.type);
    }
  }
  close() {
    if(this.frame) return this.finish({reason:"fault",error:"事件流中断"},true);
    return undefined;
  }
  private flushPending() {
    withStore(this.dir,()=>{
      for(const line of this.pending) {
        if(line.type==="task") recordTask(this.obs,line.text);
        else observeLine(this.obs,line);
      }
    });
    this.pending=[];
  }
  private finish(e:Data,incomplete:boolean) {
    const f=this.frame!;
    const dir=this.dir;
    Object.assign(f.step,{kind:incomplete?"incomplete":"response",reason:e.reason??null,error:e.error??null,
      wallMs:amount(e.wallMs),toolMs:amount(e.toolMs),retries:f.attempts.length});
    const id=withStore(dir,()=>{
      this.flushPending();
      if(f.records) {
        const ids=new Map<string,string>();
        const old=get<Frame["records"]>(dir,"records")??[];
        for(const r of f.records) {
          if(!/^[\w.-]+$/.test(r.id) || typeof r.text!=="string") throw Error("非法上下文记录");
          if(ids.has(r.id) && ids.get(r.id)!==r.text) throw Error("同 ID 内容冲突");
          ids.set(r.id,r.text);
        }
        const remove=old.filter(r=>!ids.has(r.id)).map(r=>r.id);
        if(remove.length) prepare({plugin:"trace",remove:remove.join(",")});
        for(const r of f.records) {
          const prior=old.find(p=>p.id===r.id);
          if(!prior||prior.text!==r.text||prior.source!==r.source)
            observeLine(this.obs,{type:"context",plugin:"trace",...r,source:r.source??""});
        }
        prepare({plugin:"trace",contextOrder:f.records.map(r=>r.id).join(",")});
      }
      prepare({plugin:"trace",modelIn:JSON.stringify(f.request,null,2)});
      prepare({plugin:"model",modelOut:JSON.stringify(f.response,null,2),
        timeMs:f.step.modelMs,outputTokens:f.step.outputTokens});
      for(const field of fields) put(dir,field,f[field]);
      return accept({message:"CTN "+f.step.kind+" "+f.step.absolute+" k="+f.step.k});
    });
    this.previous=f.step;
    this.pending=[];
    this.frame=null;
    return id;
  }
}
