import pi from "./pi.mjs";
import dsh from "./dsh.mjs";

// Register native adapters here. The CLI and child process use the same list.
const adapters=new Map();
const callbacks={response:"onResponse",action:"onAction",feedback:"onFeedback",finish:"onFinish"};
for(const adapter of [pi,dsh]) {
  const {name,events}=adapter;
  if(!/^[a-z][a-z0-9_-]*$/.test(name)||adapters.has(name)||name==="both")
    throw Error("Invalid or duplicate harness: "+name);
  for(const method of ["start","beforeRequest",...Object.values(callbacks)]) {
    if(typeof adapter[method]!=="function") throw Error(name+" missing "+method);
  }
  const types=new Map();
  for(const [type,method] of Object.entries(callbacks)) {
    const native=events?.[type];
    if(!native||types.has(native)) throw Error(name+" invalid native event: "+type);
    types.set(native,data=>({type,data:adapter[method](data)}));
  }
  adapters.set(name,{...adapter,normalize:({type,data})=>types.get(type)?.(data)});
}

export const harnessNames=Object.freeze([...adapters.keys()]);
export function getAdapter(name) {
  const adapter=adapters.get(name);
  if(!adapter) throw Error("Unknown harness: "+name);
  return adapter;
}
