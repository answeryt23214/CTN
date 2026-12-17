// 唯一的命令行入口。先确定仓库目录，再执行子命令。
import { resolve } from "node:path";
import { ctnDir } from "./file_system/location.ts";

const usage = `用法: ctn [-C <目录>] <子命令>

子命令: init prepare accept judge look compare values normalize
单次: record --question <序号> (--task <原文> | --task-file <路径>) [--run <编号>] [--ground-truth <标准答案>] [--ground-truth-set] -- <Agent 命令>
实验: audit <目录> | stats <目录> [其他实验目录...]
逐轮: trace <branch> checkpoint <branch> fork <commit> <branch> history <branch>
      inspect <commit> compare <A> <B> --structured trajectory <A> <B> export <branch> release <branch>
`;

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let index = 0;
  let root = ctnDir;
  while (index < argv.length && argv[index] === "-C") {
    const next = argv[index + 1];
    if (next === undefined) {
      fail("-C 后面需要目录");
    }
    root = resolve(next);
    index += 2;
  }
  const command = argv[index];
  const rest = argv.slice(index + 1);
  if (command === undefined || command === "--help") {
    console.log(usage);
    return;
  }
  if (command === "stats") {
    if(!rest.length) fail("用法: ctn stats <目录> ...");
    const { statistics } = await import("./analysis/statistics.ts");
    console.log(JSON.stringify(statistics(rest.map(p=>resolve(index?root:process.cwd(),p))),null,2));
    return;
  }
  if (command === "audit") {
    if (rest.length !== 1) fail("用法: ctn audit <目录>");
    const { audit } = await import("./audit/audit.ts");
    console.log(JSON.stringify(audit(resolve(index ? root : process.cwd(), rest[0]))));
    return;
  }
  process.env.CTN_ROOT = root;
  process.chdir(root);
  process.argv = [process.execPath, "ctn", ...rest];
  if (["trace","checkpoint","fork","history","inspect","trajectory","export","release"].includes(command)
    || (command === "compare" && rest.includes("--structured"))) {
    const { traceCommand } = await import("./trace/cli.ts");
    return traceCommand(command, rest);
  }
  switch (command) {
    case "init": {
      const mod = await import("./file_system/init.ts");
      mod.initStore();
      return;
    }
    case "prepare": {
      const mod = await import("./node/write.ts");
      mod.main();
      return;
    }
    case "accept": {
      const mod = await import("./file_system/save.ts");
      mod.main();
      return;
    }
    case "judge": {
      const mod = await import("./file_system/judge.ts");
      mod.main();
      return;
    }
    case "look": {
      const mod = await import("./file_system/look.ts");
      mod.main();
      return;
    }
    case "compare": {
      const mod = await import("./diff/compare.ts");
      mod.main();
      return;
    }
    case "values": {
      const mod = await import("./diff/values.ts");
      mod.main();
      return;
    }
    case "normalize": {
      const mod = await import("./diff/normalize.ts");
      mod.main();
      return;
    }
    case "record": {
      const { recordAgent } = await import("./runner/record.ts");
      return recordAgent(rest);
    }
    default:
      fail(`未知子命令: ${command}\n\n${usage}`);
  }
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
