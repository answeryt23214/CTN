import { startAgentContainer, probeContainer, stopContainer } from "./container.mjs";
const id = process.argv[2];
const a = startAgentContainer(`ghcr.io/scaleapi/swe-bench_pro-v2:${id}`, "ctn-probe-test");
const p = probeContainer(a.name, a.repoDir, id);
console.log(JSON.stringify(p, null, 2));
stopContainer(a.name);
process.exit(p.ok ? 0 : 2);