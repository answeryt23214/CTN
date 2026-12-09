// 当前这次准备和接受写到哪个工作区。并行的两条跑法各自一份。
import { AsyncLocalStorage } from "node:async_hooks";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const current = new AsyncLocalStorage<string>();

export function ctnRoot(): string {
  if (process.env.CTN_ROOT !== undefined && process.env.CTN_ROOT.length > 0) {
    return process.env.CTN_ROOT;
  }
  return join(dirname(fileURLToPath(import.meta.url)), "..");
}

export function storeDir(): string {
  return current.getStore() ?? mainStoreDir();
}

export function mainStoreDir(): string {
  return join(ctnRoot(), "store");
}

export function withStore<T>(dir: string, fn: () => T): T {
  return current.run(dir, fn);
}
