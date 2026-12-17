/**
 * SWE 线公用部分：读题、把镜像里的 base 代码导出到宿主、取 agent 留下的补丁。
 * agent 在宿主运行，只有判分在容器里，所以这里的仓库来自官方镜像，不联网。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveSweRun } from "../../CTN/file_system/location.ts";

export const sweRoot = dirname(fileURLToPath(import.meta.url));
export const labRoot = join(sweRoot, "..");
export const agentRoot = join(sweRoot, "..", "..");
export const cacheRoot = join(sweRoot, "cache");
export const workRoot = join(sweRoot, "work");

export function runDirectory(id, agents = []) {
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || id.includes("..")) throw new Error("运行编号格式无效");
  return resolveSweRun(id, agents);
}

let datasetRows = null;

export function loadEnv(file = join(agentRoot, ".env")) {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#") || !trimmed.includes("=")) {
      continue;
    }
    const mark = trimmed.indexOf("=");
    const key = trimmed.slice(0, mark).trim();
    let value = trimmed.slice(mark + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function readSample() {
  return JSON.parse(readFileSync(join(sweRoot, "sample.json"), "utf8"));
}

export function readInstance(instanceId) {
  if (datasetRows === null) {
    const data = JSON.parse(readFileSync(join(labRoot, "benchmark", "SWE-bench_Pro", "swe-bench_pro.json"), "utf8"));
    datasetRows = Object.values(data).find(Array.isArray);
  }
  for (const row of datasetRows) {
    if (row.instance_id === instanceId) {
      return row;
    }
  }
  throw new Error(`数据集里没有 ${instanceId}`);
}

export function runProcess(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
    timeout: options.timeoutMs,
    windowsHide: true,
    shell: false,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? result.error?.message ?? "",
  };
}

function git(cwd, args) {
  return runProcess("git", ["-c", "core.autocrlf=false", "-c", "core.filemode=false", "-c", "core.longpaths=true", ...args], { cwd });
}

/**
 * dsh 在 Windows 上的沙箱要改工作区的安全属性，这要求当前用户对工作区目录有“完全控制”。
 * 非系统盘默认只给“修改”，所以启动前检查一次，缺了就补上。只动 work 这一个目录，子目录继承。
 */
export function ensureWorkspaceAcl(root) {
  if (process.platform !== "win32") {
    return "";
  }
  mkdirSync(root, { recursive: true });
  const shown = runProcess("icacls", [root]);
  if (shown.status !== 0) {
    return `icacls 查询失败：${shown.stderr.trim().slice(0, 200)}`;
  }
  const user = runProcess("whoami").stdout.trim();
  const fullControl = new RegExp(`^${escapeRegExp(user)}:\\(F\\)|^${escapeRegExp(user)}:\\(OI\\)\\(CI\\)\\(F\\)`, "m");
  if (fullControl.test(shown.stdout)) {
    return "";
  }
  const granted = runProcess("icacls", [root, "/grant", `${user}:(OI)(CI)F`]);
  if (granted.status !== 0) {
    throw new Error(`无法给工作区目录 ${root} 补“完全控制”权限：${granted.stderr.trim().slice(0, 300)}。可以手动执行：icacls "${root}" /grant "${env.USERNAME}:(OI)(CI)F"`);
  }
  return `已给 ${root} 补上当前用户的完全控制权限`;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 从官方镜像里导出 base_commit 的源码包并缓存。镜像自带的 .git 历史不导出：
 * 历史里有之后的修复提交，交给 agent 会泄露答案。
 */
export function ensureBaseTar(instance) {
  mkdirSync(cacheRoot, { recursive: true });
  const tarPath = join(cacheRoot, `${instance.instance_id}.tar.gz`);
  if (existsSync(tarPath) && statSync(tarPath).size > 0) {
    const names = listFilesInTar(tarPath);
    return { tarPath, names, files: names === null ? null : names.length };
  }
  const name = `ctn-prep-${Date.now()}`;
  const started = runProcess("docker", ["run", "-d", "--name", name, "--platform", "linux/amd64", "--entrypoint", "sleep", instance.docker_image, "900"]);
  if (started.status !== 0) {
    throw new Error(`起不了镜像 ${instance.docker_image}：${started.stderr.trim()}`);
  }
  try {
    const archived = runProcess("docker", ["exec", name, "bash", "-lc",
      `cd /app && git archive --format=tar.gz -o /tmp/base.tar.gz ${instance.base_commit} && git ls-tree -r --name-only ${instance.base_commit} | wc -l`], { timeoutMs: 600_000 });
    if (archived.status !== 0) {
      throw new Error(`镜像里导不出 ${instance.base_commit}：${archived.stderr.trim()}`);
    }
    const copied = runProcess("docker", ["cp", `${name}:/tmp/base.tar.gz`, tarPath], { timeoutMs: 600_000 });
    if (copied.status !== 0) {
      throw new Error(`取不回源码包：${copied.stderr.trim()}`);
    }
    const names = listFilesInTar(tarPath);
    return { tarPath, names, files: Number(archived.stdout.trim()) };
  } finally {
    runProcess("docker", ["rm", "-f", name]);
  }
}

function listFilesInTar(tarPath) {
  const listed = runProcess("tar", ["-tzf", tarPath], { timeoutMs: 600_000 });
  if (listed.status !== 0) {
    return null;
  }
  // tar 在 Windows 上输出的行尾带回车，先去掉再判断；目录条目以斜杠结尾，不算文件。
  return listed.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "" && !line.endsWith("/"));
}

/**
 * 在 dir/repo 放一份干净的 base 代码，建成只有一个提交的新仓库。返回仓库路径和这个提交的哈希。
 * agent 之后即使自己提交，补丁仍然相对这个哈希计算。
 */
export function prepareWorkspace(instance, dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const { tarPath, names, files } = ensureBaseTar(instance);
  const repoDir = join(dir, "repo");
  mkdirSync(repoDir);
  const extracted = runProcess("tar", ["-xzf", tarPath, "-C", repoDir], { timeoutMs: 600_000 });
  if (extracted.status !== 0 && !existsSync(repoDir)) {
    throw new Error(`解压失败：${extracted.stderr.trim()}`);
  }
  const init = git(repoDir, ["init", "-q"]);
  if (init.status !== 0) {
    throw new Error(`git init 失败：${init.stderr.trim()}`);
  }
  git(repoDir, ["config", "user.name", "ctn"]);
  git(repoDir, ["config", "user.email", "ctn@localhost"]);
  // 源码包里只有已跟踪的文件，强制加入：仓库的 .gitignore 会挡住其中一些已被跟踪的文件（如 public/logo.png）。
  git(repoDir, ["add", "-A", "-f"]);
  const committed = git(repoDir, ["commit", "-q", "-m", `base ${instance.base_commit}`]);
  if (committed.status !== 0) {
    throw new Error(`base 提交失败：${committed.stderr.trim()}`);
  }
  const sha = git(repoDir, ["rev-parse", "HEAD"]).stdout.trim();
  const tracked = Number(git(repoDir, ["ls-files"]).stdout.split("\n").filter((line) => line !== "").length);
  // 有少数文件在 Windows 上建不出来（多是指向目录的链接），记下名字，便于判断是否影响做题。
  const present = new Set(git(repoDir, ["ls-files"]).stdout.split("\n").map((line) => line.trim()));
  const missing = (names ?? []).filter((name) => !present.has(name));
  return {
    repoDir, baseSha: sha, files, tracked,
    missingFiles: missing.slice(0, 10),
    tarWarning: extracted.status === 0 ? "" : extracted.stderr.slice(0, 500),
  };
}

/**
 * 清掉遗留的 git 锁文件。agent 在沙箱里跑 git 时，因为目录不允许删除子项，锁文件建了却删不掉，
 * 之后取补丁会被 git 当成“还有别的 git 在运行”而拒绝。取补丁发生在 agent 退出之后，
 * 所以只要锁文件不是刚刚生成的，就可以认定是遗留的。
 */
function removeStaleLock(repoDir, minAgeMs = 5000) {
  const lock = join(repoDir, ".git", "index.lock");
  if (!existsSync(lock)) {
    return;
  }
  if (Date.now() - statSync(lock).mtimeMs < minAgeMs) {
    return;
  }
  try {
    rmSync(lock, { force: true });
  } catch {
    // 删不掉也不影响后续：取补丁失败的原因会写进结果里。
  }
}

/** 取 agent 在工作区里留下的改动。新增文件也算，agent 自己建的提交不影响。 */
export function gitDiff(repoDir, baseSha) {
  removeStaleLock(repoDir);
  let added = git(repoDir, ["add", "-A"]);
  if (added.status !== 0 && existsSync(join(repoDir, ".git", "index.lock"))) {
    // dsh 在受限环境里跑过 git 之后会留下删不掉的锁文件，这里再清一次后重试。
    removeStaleLock(repoDir, 0);
    added = git(repoDir, ["add", "-A"]);
  }
  const changed = git(repoDir, ["diff", "--cached", "--name-status", baseSha]).stdout.trim();
  const diff = git(repoDir, ["diff", "--cached", "--binary", "--no-color", baseSha]);
  git(repoDir, ["reset", "-q"]);
  const statusNote = git(repoDir, ["status", "--porcelain"]);
  return {
    patch: diff.stdout,
    changedFiles: changed === "" ? [] : changed.split("\n"),
    failed: added.status !== 0 || diff.status !== 0,
    error: [added.status !== 0 ? `git add 失败：${added.stderr.trim().slice(0, 300)}` : "",
      diff.status !== 0 ? `git diff 失败：${diff.stderr.trim().slice(0, 300)}` : ""].filter((item) => item !== "").join("；"),
    statusBefore: statusNote.stdout.trim().split("\n").filter((line) => line !== "").slice(0, 20),
  };
}
