/**
 * SWE 任务准备与官方判分。四组实验由 Lab/intervention/runner/run.mjs 调度。
 * 直接执行本文件不会再启动一轮独立实验。
 */
import {existsSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";

import {ensureWorkspaceAcl,gitDiff,prepareWorkspace,readInstance,readSample,sweRoot} from "./swe-common.mjs";
import {gradeOfficial,startAgentContainer,stopContainer} from "./container.mjs";
import {runAgent} from "../intervention/runner/adapter.mjs";

const JUDGED_BY="swe-bench-pro-v2-official@test.sh+patch-replay";

export function sweQuestions() {
  return readSample().samples.map((_,index)=>index+1);
}

export function sweTask(q,entry) {
  if(!Number.isSafeInteger(q)||q<1) throw Error("Invalid SWE question");
  const brief=readSample().samples[q-1];
  if(!brief&&!entry?.instance_id) throw Error("Missing SWE sample for q"+q);
  const instance=readInstance(entry?.instance_id??brief.instance_id);
  const task=entry?.task??instruction(instance);
  const records=entry?.records??references(instance);
  let scene=null;
  return {
    domain:"swe",q,task,records,source:instance.instance_id,judgedBy:JUDGED_BY,
    async start(branch,view) {
      mkdirSync(view,{recursive:true});
      const name=`ctn-arm-${branch}`.replace(/[^a-zA-Z0-9_.-]/g,"-").slice(0,63);
      const arm=startAgentContainer(instance.docker_image,name,scene);
      scene={image:instance.docker_image,baseSha:arm.baseSha};
      const host=prepareWorkspace(instance,join(view,"scene"));
      ensureWorkspaceAcl(host.repoDir);
      return {
        run(harness,home,_work,text,provide,timeout,options) {
          return runAgent(harness,home,host.repoDir,text,provide,timeout,{...options,swe:true});
        },
        async grade() {
          const diff=gitDiff(host.repoDir,host.baseSha);
          const patchFile=join(view,"agent.patch");
          writeFileSync(patchFile,diff.patch??"");
          const checked=gradeOfficial({
            image:instance.docker_image,taskDir:officialTask(instance),patchFile,
            outDir:join(view,"grade"),name:`ctn-grade-${name}`.slice(0,63)
          });
          return {exact:checked.ya,passed:checked.ya,method:JUDGED_BY};
        },
        close() { stopContainer(arm.name); }
      };
    }
  };
}

function officialRoot() {
  return process.env.SWE_OFFICIAL_ROOT??join(sweRoot,"..","..","..","..","SWE-bench_Pro-os");
}
function officialTask(instance) {
  return join(officialRoot(),"v2","tasks",instance.instance_id);
}
function instruction(instance) {
  const file=join(officialTask(instance),"instruction.md");
  if(!existsSync(file)) throw Error("缺少官方题文："+file);
  return readFileSync(file,"utf8").trim();
}
function references(instance) {
  let tests=[];
  try { tests=JSON.parse(instance.fail_to_pass||"[]"); } catch { tests=[]; }
  const titles=(Array.isArray(tests)?tests:[]).map(String).filter(Boolean);
  const chosen=titles.length>=2?titles.slice(0,2):[instance.repo,instance.base_commit].filter(Boolean);
  if(chosen.length<2) throw Error("SWE 题目缺少两条可交换的参照");
  return chosen.slice(0,2).map((title,index)=>({
    id:`ref-${index+1}.txt`,source:instance.repo,title:title.slice(0,180),text:title
  }));
}

/** 与历史产线相同的联网动作计数，供核对旧记录。四组实验本身不靠日志推测工具事件。 */
export function auditNetwork(eventFile,instance) {
  const out={webToolCalls:0,shellNetworkCalls:0,upstreamLookup:false,goldSeen:false};
  if(!existsSync(eventFile)) return out;
  const gold=/([0-9a-f]{40})/.exec(instance.instance_id??"");
  const goldPrefix=gold===null?"":gold[1].slice(0,12);
  const repo=String(instance.repo??"").toLowerCase();
  const networkCommand=/(^|[;&]\s*)(?:(?:sudo|command)\s+)?(curl|wget|ssh|scp|rsync|ncat|telnet|nc|pip3?\s+install|npm\s+(i|install|publish)|yarn\s+add|pnpm\s+add|git\s+(fetch|pull|clone|ls-remote)|go\s+get|docker\s+pull|apt(-get)?\s+install|apk\s+add|brew\s+install)(\s|$)/;
  for(const line of readFileSync(eventFile,"utf8").split("\n")) {
    if(line.trim()==="") continue;
    let event;
    try { event=JSON.parse(line); } catch { continue; }
    const isCall=event.type==="tool_call"||event.type==="tool_execution_start";
    const isResult=event.type==="tool_result"||event.type==="tool_execution_end";
    if(!isCall&&!isResult) continue;
    const tool=String(event.tool??event.toolName??"");
    const callText=isCall?JSON.stringify(event.input??event.args??{}):"";
    const isWebTool=isCall&&/web|search|fetch|browse/i.test(tool);
    if(isWebTool) out.webToolCalls+=1;
    const isShellNetwork=isCall&&networkCommand.test(callText);
    if(isShellNetwork) out.shellNetworkCalls+=1;
    const text=callText.toLowerCase();
    const hostHit=text.includes("api.github.com")||text.includes("raw.githubusercontent.com")||text.includes("jsdelivr.net")
      ||(repo!==""&&text.includes(`github.com/${repo}`));
    if(hostHit&&(isWebTool||isShellNetwork)) out.upstreamLookup=true;
    if(goldPrefix!==""&&text.includes(goldPrefix)) out.goldSeen=true;
  }
  return out;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  process.stderr.write("SWE 四组实验由 Lab/intervention/runner/run.mjs 启动。\n");
  process.exit(1);
}
