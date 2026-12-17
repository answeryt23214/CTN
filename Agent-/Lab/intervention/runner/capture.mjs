import {Trace,clean} from "../../../CTN/index.ts";
import {runAgent} from "./adapter.mjs";
import {digest} from "../perturb.mjs";

// Only normalized adapter events reach the recorder.
export async function captureAgent({dir,open,meta={},harness,home,work,task,send,transform,
  timeout,live=false,run=runAgent,model,swe=false,budget=100,files=[]}) {
  if(live===!!send) throw Error("Select exactly one provider mode");
  let trace,start,answer,wire,completed=false,elapsed=0,toolCount=0,inputTokens=0,outputTokens=0;
  let turn=1,turnClosed=false,firstCallId=null;
  const steps=[];
  function onEvent({type,data:d}) {
    if(type==="finish") {
      turnClosed=true;
      completed=d.completed;
      return;
    }
    if(!trace?.frame) return;
    if(type==="response") {
      if(["error","aborted","length"].includes(d.stopReason)) {
        const detail=String(d.errorMessage??"")
          .replace(/Bearer\s+\S+/gi,"Bearer [redacted]").replace(/\bsk-[A-Za-z0-9_-]{8,}/g,"[redacted]");
        throw Error("Model stopped: "+d.stopReason+(detail?": "+detail.slice(0,500):""));
      }
      const {message,usage}=d;
      if(live&&!(d.inputTokens>0&&d.outputTokens>0)) throw Error("Missing native token counts");
      inputTokens+=d.inputTokens;
      outputTokens+=d.outputTokens;
      trace.event({type:"response",payload:{message,usage,wire},inputTokens:d.inputTokens,
        outputTokens:d.outputTokens,modelMs:Date.now()-start});
      answer=d.answer;
      firstCallId=d.firstCallId;
    }
    if(type==="action") {
      trace.event({...d,type:"action"});
      toolCount++;
    }
    if(type==="feedback") trace.event({...d,type:"feedback"});
  }
  function finish(final) {
    const f=trace.frame;
    if(!f?.response||(!final&&!f.actions.length)) throw Error("Incomplete model turn or untracked retry");
    if(final) {
      if(!completed||f.actions.length||!answer?.trim()) throw Error("Harness did not submit a final answer");
      trace.event({type:"action",name:"submit",tool:false,callId:"submit",answer});
    }
    const wallMs=Date.now()-start;
    elapsed+=wallMs;
    const durations=f.feedback.map(t=>t.durationMs);
    const commit=trace.event({type:"step_end",wallMs,reason:final?"submit":null,
      toolMs:durations.every(Number.isFinite)?durations.reduce((a,b)=>a+b,0):null});
    const {before,after,swapped,eligible}=f.intervention??{};
    steps.push({k:f.step.k,turn:f.step.turn??null,commit,firstCallId,actions:f.actions,reason:f.step.reason,before,after,swapped,eligible,
      inputTokens:f.step.inputTokens,outputTokens:f.step.outputTokens,wallMs});
  }
  try {
    await run(harness,home,work,task,async (request,k)=>{
      if(k>1) finish(false);
      if(k>1 && turnClosed) { turn++; turnClosed=false; }
      if(k>budget) throw Error("Budget exceeded");
      const original=request.payload;
      if(model&&original.model!==model) throw Error("Unexpected model");
      if(!swe) {
        original.tools=original.tools.filter(t=>(t.function?.name??t.name)==="read");
        if(original.tools.length!==1) throw Error("Missing read tool");
      }
      if(k===1) {
        trace=new Trace(open?open(clean(original)):dir,{...meta,harness});
        trace.event({type:"task",text:task});
        trace.event({type:"system",text:JSON.stringify(original.system??original.messages.filter(m=>m.role==="system"))});
      }
      const data=transform?transform(original,k):{payload:original};
      const saved=clean(data);
      if(saved.intervention) {
        saved.intervention.before=digest(saved.intervention.original);
        saved.intervention.after=digest(saved.payload);
      }
      trace.event({type:"request",...saved,meta:{turn}});
      start=Date.now();
      wire=send?(await send({...request,payload:data.payload},k)).wire:undefined;
      return {payload:data.payload,wire};
    },timeout,{onEvent,live,model,swe,files});
    finish(true);
    return {steps,commits:steps.map(s=>s.commit),answer,elapsed,toolCount,inputTokens:live?inputTokens:null,
      outputTokens:live?outputTokens:null,worktree:trace.dir};
  } catch(error) {
    if(trace?.frame) trace.event({type:"error",message:error.message});
    throw error;
  }
}
