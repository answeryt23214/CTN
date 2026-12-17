import { createInterface } from "node:readline";
import { existsSync } from "node:fs";
import { Trace } from "./record.ts";
import { traceRoot,openTrace,forkTrace,traceDir,history,inspect,exportTrace,releaseTrace } from "./store.ts";
import { compareTrace,trajectory } from "./compare.ts";

export async function traceCommand(command:string,args:string[]) {
  const [a,b]=args.filter(v=>v!=="--structured");
  if(!a || (["trajectory","compare","fork"].includes(command)&&!b)) throw Error("缺少分支名或提交号");
  const print=(x:unknown)=>console.log(JSON.stringify(x));
  switch(command) {
    case "fork": return print({dir:forkTrace(a,b)});
    case "history": return print(history(a));
    case "inspect": return print(inspect(a));
    case "compare": return print(compareTrace(a,b));
    case "trajectory": return print(trajectory(a,b));
    case "export": {
      let n=0;
      for(const f of exportTrace(a)) { print(f); n++; }
      if(!n) throw Error("无逐轮记录可导出");
      return;
    }
    case "release": return releaseTrace(a);
  }
  const dir=existsSync(traceDir(a))?openTrace(a):forkTrace(traceRoot(),a);
  const trace=new Trace(dir,{branch:a});
  try {
    for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
      if(!line.trim()) continue;
      const event=JSON.parse(line);
      if(command==="checkpoint") event.type="checkpoint";
      const id=trace.event(event);
      if(id) print({commit:id});
    }
  } finally {
    const incomplete=trace.close();
    if(incomplete) throw Error("事件流中断，已保留 "+incomplete);
  }
}
