import {readFileSync, readdirSync} from "node:fs";
import {join, resolve} from "node:path";
import {existingResults} from "../file_system/location.ts";
import type {Data} from "../trace/store.ts";

export type Group = "A" | "B" | "C" | "D";
export type Step = {
  k: number; turn?: number | null; firstCallId?: string | null; commit: string; actions: Data[]; reason: string | null;
  swapped: boolean; eligible: boolean; before: string; after: string;
  inputTokens?: number | null; outputTokens?: number | null; wallMs?: number | null;
};
export type Run = {
  q: string | number; point: string; mode: string; model: string; harness: string;
  taskHash?:string; domain?: string; group: Group; repeat: number; branch: string; steps: Step[];
  tokenCheck?: string; reason?: string; quality?: {f1?: number; exact?: number} | null;
  elapsed?: number; inputTokens?: number | null; outputTokens?: number | null; toolCount?: number;
};
export const groups:Group[] = ["A","B","C","D"];

export function roots(dir:string) {
  const path=resolve(dir);
  if(existingResults(path)) return [path];
  const sub=readdirSync(path,{withFileTypes:true}).filter(d=>d.isDirectory());
  const questions=sub.filter(d=>/^q\d+$/.test(d.name)).map(d=>join(path,d.name));
  if(questions.length) return questions;
  const experiments=sub.map(d=>join(path,d.name)).filter(p=>existingResults(p));
  if(!experiments.length) throw Error("找不到 results.jsonl、runs.jsonl 或分题目录 "+path);
  return experiments;
}
export function groupRuns(rows:Run[]) {
  const map=new Map<string,Run[]>();
  for(const row of rows) {
    const key=JSON.stringify([row.domain??"",row.q,row.model,row.harness,row.mode]);
    const list=map.get(key)??[];
    list.push(row);
    map.set(key,list);
  }
  return [...map.values()];
}
export function loadRuns(dir:string): Run[] {
  return roots(dir).flatMap(root=>{
    const file=existingResults(root);
    if(!file) throw Error("找不到实验结果 "+root);
    const lines=readFileSync(file,"utf8").trim().split(/\r?\n/).filter(Boolean);
    if(!lines.length) throw Error("空实验文件 "+file);
    return lines.map((s,i)=>{
      try { return JSON.parse(s) as Run; }
      catch { throw Error(file+" 第 "+(i+1)+" 行不是有效 JSON"); }
    });
  });
}
