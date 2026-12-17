/**
 * 容器化运行公用模块（官方 V2 锁定协议的本地 Docker 实现）。
 *
 * - ensureLock：内部网络 ctn-lock（无外网出口）+ 只放行 api.deepseek.com 的转发器。
 *   agent 容器只接内部网络，用 --add-host 把模型域名指到转发器。
 * - startAgentContainer：从官方题目镜像起 agent 容器，挂 Linux 运行时卷。
 * - probeContainer：官方同款探针——外网必须全断、模型端点必须可达、git 历史里不能有修复提交。
 * - capturePatch：官方 locked agent 的取补丁方式（git add -A; git diff --cached; git reset）。
 * - gradeOfficial：全新镜像重放补丁 + 官方 tests/test.sh 判分，读 reward.txt。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

export const LOCK_NETWORK = "ctn-lock";
export const LOCK_FORWARDER = "ctn-net-lock";
export const RUNTIME_VOLUME = "ctn-agent-runtime";
export const RUNTIME_VOLUME_MUSL = "ctn-agent-runtime-musl";
export const MODEL_HOST = "api.deepseek.com";

export function docker(args, options = {}) {
  const result = spawnSync("docker", args, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeoutMs ?? 120_000,
    windowsHide: true,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

function must(args, what, options = {}) {
  const result = docker(args, options);
  if (result.status !== 0) {
    throw new Error(`${what} 失败：${(result.stderr || result.stdout).trim().slice(-400)}`);
  }
  return result.stdout.trim();
}

/** 幂等地准备好网络锁，返回转发器在内部网络上的 IP。 */
export function ensureLock() {
  const nets = docker(["network", "ls", "--format", "{{.Name}}"]).stdout;
  if (!nets.split(/\r?\n/).includes(LOCK_NETWORK)) {
    must(["network", "create", "--internal", LOCK_NETWORK], "创建内部网络");
  }
  const running = docker(["inspect", "-f", "{{.State.Running}}", LOCK_FORWARDER]);
  if (running.status !== 0 || running.stdout.trim() !== "true") {
    docker(["rm", "-f", LOCK_FORWARDER]);
    must(["run", "-d", "--name", LOCK_FORWARDER, "--network", "bridge",
      "-v", `${join(here, "lock")}:/lock:ro`,
      "node:24-slim", "node", "/lock/net-forwarder.mjs"], "启动转发器");
    must(["network", "connect", LOCK_NETWORK, LOCK_FORWARDER], "转发器接入内部网络");
  }
  const ip = must(["inspect", "-f", `{{(index .NetworkSettings.Networks "${LOCK_NETWORK}").IPAddress}}`, LOCK_FORWARDER], "取转发器 IP");
  if (ip === "") {
    throw new Error("转发器没有内部网络地址");
  }
  return ip;
}

/** 起 agent 容器：只有内部网络，模型域名钉到转发器，运行时卷挂到 /opt/agent。 */
export function startAgentContainer(image, name, scene) {
  const forwarderIp = ensureLock();
  // 镜像可能是 glibc（Debian）或 musl（Alpine），node 与原生依赖须匹配，按 libc 选运行时卷。
  const libc = detectLibc(image);
  const volume = libc === "musl" ? RUNTIME_VOLUME_MUSL : RUNTIME_VOLUME;
  docker(["rm", "-f", name]);
  must(["run", "-d", "--name", name,
    "--network", LOCK_NETWORK,
    "--add-host", `${MODEL_HOST}:${forwarderIp}`,
    "--security-opt", "seccomp=unconfined",
    "-v", `${volume}:/opt/agent`,
    image, "sleep", "infinity"], "启动 agent 容器");
  syncAdapters(name);
  const nodeCheck = docker(["exec", name, "/opt/agent/node/node", "--version"]);
  if (nodeCheck.status !== 0) {
    throw new Error(`运行时 node 在 ${libc} 镜像里跑不起来（卷 ${volume}）：${nodeCheck.stderr.trim().slice(-200)}`);
  }
  const repoDir = must(["exec", name, "bash", "-c",
    "git -C /app rev-parse --show-toplevel 2>/dev/null || git -C /testbed rev-parse --show-toplevel 2>/dev/null"], "定位仓库目录");
  const baseSha = must(["exec", name, "git", "-C", repoDir, "rev-parse", "HEAD"], "取 base 提交");
  // 镜像自带的未跟踪文件（运行时残留，如 NodeBB 的 appendonlydir）。取补丁时要排除，
  // 否则它们会被 `git add -A` 收进 patch，在判分镜像里因“已存在”导致 git apply 失败。
  const untracked = must(["exec", name, "git", "-C", repoDir, "ls-files", "--others", "--exclude-standard"], "取镜像自带未跟踪文件")
    .split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  const started = { name, repoDir, baseSha, untracked, forwarderIp, libc, volume, image };
  if (scene && (scene.image !== image || scene.baseSha !== baseSha)) {
    stopContainer(name);
    throw new Error(`四组初始现场不一致：${name} 的 ${baseSha} 不是 ${scene.baseSha}`);
  }
  return started;
}

/** 每次起容器把宿主最新适配器与共用模块抄进运行时卷，避免卷里残留旧适配器被用到。 */
function syncAdapters(name) {
  docker(["exec", name, "bash", "-c", "mkdir -p /opt/agent/dsh /opt/agent/pi /opt/agent/swe"]);
  const lab = dirname(here);
  const files = [
    [join(lab, "dsh", "run-one-swe.mjs"), "/opt/agent/dsh/run-one-swe.mjs"],
    [join(lab, "intervention", "runner", "dsh.mjs"), "/opt/agent/dsh/ctn-session.mjs"],
    [join(lab, "intervention", "runner", "pi.mjs"), "/opt/agent/pi/ctn-session.mjs"],
    [join(lab, "dsh", "baseline-headless.yml"), "/opt/agent/dsh/baseline-headless.yml"],
    [join(lab, "dsh", "swe-headless.patch.yml"), "/opt/agent/dsh/swe-headless.patch.yml"],
    [join(lab, "pi", "run-one-swe.mjs"), "/opt/agent/pi/run-one-swe.mjs"],
    [join(here, "swe-common.mjs"), "/opt/agent/swe/swe-common.mjs"],
  ];
  for (const [src, dest] of files) {
    if (!existsSync(src)) {
      continue;
    }
    const r = docker(["cp", src, `${name}:${dest}`]);
    if (r.status !== 0) {
      throw new Error(`同步适配器失败 ${src}：${r.stderr.trim().slice(-200)}`);
    }
  }
}

/** 探测镜像 libc：有 musl 动态链接器即 musl（Alpine），否则按 glibc 处理。 */
function detectLibc(image) {
  const out = docker(["run", "--rm", image, "sh", "-c",
    "if ls /lib/ld-musl* >/dev/null 2>&1; then echo musl; else echo glibc; fi"], { timeoutMs: 120_000 }).stdout.trim();
  return out === "musl" ? "musl" : "glibc";
}

/**
 * 官方同款探针。返回 {ok, network, git}：
 * - network：外网各站点必须连不通（http=000），模型端点必须连得通（http>0）
 * - git：全部 refs 里不能出现修复提交，remote 必须为空
 */
export function probeContainer(container, repoDir, instanceId) {
  const sites = ["https://api.github.com", "https://raw.githubusercontent.com", "https://pypi.org/simple/",
    "https://registry.npmjs.org", "https://proxy.golang.org", "https://www.google.com"];
  // 用运行时卷里的 node 发请求（镜像里不一定有 curl）。外网连不通记 000，模型端点可达记真实状态码。
  const targets = [...sites, `https://${MODEL_HOST}/v1/models`];
  const script = `const sites=${JSON.stringify(targets)};for(const u of sites){let code="000";try{const c=new AbortController();const t=setTimeout(()=>c.abort(),8000);const r=await fetch(u,{signal:c.signal,redirect:"manual"});code=String(r.status);clearTimeout(t);}catch{}console.log(u+" "+code);}`;
  const netOut = docker(["exec", container, "/opt/agent/node/node", "--input-type=module", "-e", script], { timeoutMs: 120_000 }).stdout;
  const network = { modelEndpoint: "", externalReachable: [], raw: netOut.trim() };
  let ok = true;
  for (const line of netOut.split(/\r?\n/)) {
    const [url, code] = line.trim().split(/\s+/);
    if (!url) {
      continue;
    }
    if (url.includes(MODEL_HOST)) {
      network.modelEndpoint = code;
      if (code === "000" || code === undefined) {
        ok = false;
      }
    } else if (code !== "000") {
      network.externalReachable.push(`${url}=${code}`);
      ok = false;
    }
  }
  const gold = /([0-9a-f]{40})/.exec(instanceId ?? "");
  const goldSha = gold === null ? "" : gold[1];
  const history = docker(["exec", container, "git", "-C", repoDir, "log", "--all", "--format=%H"]).stdout;
  const remotes = docker(["exec", container, "git", "-C", repoDir, "remote", "-v"]).stdout.trim();
  const git = { goldInHistory: goldSha !== "" && history.includes(goldSha), remotes, commits: history.split(/\r?\n/).filter((l) => l !== "").length };
  if (git.goldInHistory || git.remotes !== "") {
    ok = false;
  }
  return { ok, network, git };
}

/** 官方取补丁：git add -A; git diff --cached --binary; git reset。写到容器内 outFile。 */
export function capturePatch(container, repoDir, outFile) {
  const script = `cd ${repoDir} && rm -f .git/index.lock 2>/dev/null; git add -A 2>/dev/null; git diff --cached --binary --no-color > ${outFile} 2>/dev/null; git diff --cached --name-status > ${outFile}.files 2>/dev/null; git reset -q 2>/dev/null; wc -c < ${outFile}`;
  const bytes = docker(["exec", container, "bash", "-c", script], { timeoutMs: 300_000 }).stdout.trim();
  return Number(bytes) || 0;
}

/**
 * 官方判分：全新镜像 + 重放补丁 + 官方 test.sh。
 * taskDir 是官方仓库 v2/tasks/<instance_id> 目录；patchFile 为空或不存在时不应用任何补丁。
 * 返回 {ya, reward, reason, seconds, output}，判分产物落在 outDir。
 */
export function gradeOfficial({ image, taskDir, patchFile, outDir, name }) {
  mkdirSync(outDir, { recursive: true });
  const started = Date.now();
  const testsDir = join(taskDir, "tests");
  if (!existsSync(join(testsDir, "test.sh"))) {
    throw new Error(`缺少官方判分脚本：${testsDir}`);
  }
  docker(["rm", "-f", name]);
  must(["run", "-d", "--name", name, "--network", "bridge",
    "-v", `${testsDir}:/tests:ro`, image, "sleep", "infinity"], "启动判分容器");
  try {
    const hasPatch = patchFile !== null && existsSync(patchFile) && readFileSync(patchFile, "utf8").trim() !== "";
    let applyOut = "";
    if (hasPatch) {
      must(["cp", patchFile, `${name}:/tmp/replay.patch`], "送入补丁");
      const applied = docker(["exec", name, "bash", "-c",
        "cd /app 2>/dev/null || cd /testbed; git apply --verbose /tmp/replay.patch || git apply --3way /tmp/replay.patch || patch --fuzz=3 -p1 -i /tmp/replay.patch"], { timeoutMs: 300_000 });
      applyOut = `${applied.stdout}${applied.stderr}`.slice(-6000);
      if (applied.status !== 0) {
        writeFileSync(join(outDir, "replay.json"), `${JSON.stringify({ apply_rc: applied.status, apply_out: applyOut }, null, 2)}\n`);
        return { ya: 0, reward: null, reason: "patch_apply_failed", seconds: Math.round((Date.now() - started) / 1000), output: null };
      }
    }
    const tested = docker(["exec", name, "bash", "/tests/test.sh"], { timeoutMs: 3_000_000 });
    docker(["cp", `${name}:/logs/verifier/.`, outDir]);
    writeFileSync(join(outDir, "test-sh.log"), `${tested.stdout}\n--- stderr ---\n${tested.stderr}`.slice(-200_000));
    writeFileSync(join(outDir, "replay.json"), `${JSON.stringify({ apply_rc: hasPatch ? 0 : null, apply_out: applyOut, test_rc: tested.status }, null, 2)}\n`);
    const rewardFile = join(outDir, "reward.txt");
    const reward = existsSync(rewardFile) ? readFileSync(rewardFile, "utf8").trim() : "";
    let output = null;
    if (existsSync(join(outDir, "output.json"))) {
      try {
        output = JSON.parse(readFileSync(join(outDir, "output.json"), "utf8"));
      } catch {
        // 解析失败不影响 reward
      }
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    if (reward === "1") {
      return { ya: 1, reward, reason: "passed", seconds, output };
    }
    if (reward === "0") {
      return { ya: 0, reward, reason: hasPatch ? "tests_failed" : "empty_patch", seconds, output };
    }
    return { ya: 0, reward: null, reason: `grade_error: ${(tested.stderr || tested.stdout).trim().slice(-300)}`, seconds, output };
  } finally {
    docker(["rm", "-f", name]);
  }
}

export function stopContainer(name) {
  docker(["rm", "-f", name]);
}