#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
check_swe.py —— SWE-bench Pro 单题判分器（在官方 Docker 镜像里做 patch-replay）。

流程：起容器 → /app 复位到 base_commit → 应用待测补丁 → 应用 test_patch →
按语言跑测试 → fail_to_pass 全过且 pass_to_pass 不退化 → Ya=1，否则 0。

用法：
  python check_swe.py --instance <instance_id> --patch <补丁文件> --out <目录>
  python check_swe.py --instance <instance_id> --gold   --out <目录>     # 用数据集里的 gold patch 自检
  python check_swe.py --instance <instance_id> --empty  --out <目录>     # 空补丁，必须为 0
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATASET = HERE.parent / "benchmark" / "SWE-bench_Pro" / "swe-bench_pro.json"
TIMEOUT_S = 3000


def run(cmd, timeout=None, check=False):
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if check and proc.returncode != 0:
        raise RuntimeError(f"{' '.join(cmd[:3])}... 失败：{proc.stderr.strip()[:300]}")
    return proc


def load_instance(instance_id):
    data = json.loads(DATASET.read_text(encoding="utf-8"))
    rows = next(v for v in data.values() if isinstance(v, list))
    for row in rows:
        if row["instance_id"] == instance_id:
            return row
    raise SystemExit(f"数据集里没有 {instance_id}")


def docker_exec(name, script, timeout=None):
    return run(["docker", "exec", name, "bash", "-lc", script], timeout=timeout)


def parse_results(language, proc, f2p, p2p):
    """返回 {测试名: 'passed'|'failed'|'missing'}，只保留 F2P/P2P 关心的名字。"""
    out = proc.stdout + "\n" + proc.stderr
    status = {}
    wanted = set(f2p) | set(p2p)

    def mark(name, ok):
        if name in wanted:
            prev = status.get(name)
            # 同名多次出现：只要有一次失败就算失败
            status[name] = "failed" if (prev == "failed" or not ok) else "passed"

    if language in ("js", "ts"):
        # mocha json reporter。stdout 前面可能夹着应用自己打印的 JSON，逐个 `{` 尝试 raw_decode，取含 stats 的那个。
        decoder = json.JSONDecoder()
        report = None
        for m in re.finditer(r"(?m)^\s*\{", out):
            try:
                obj, _ = decoder.raw_decode(out, m.end() - 1)
            except json.JSONDecodeError:
                continue
            if isinstance(obj, dict) and "stats" in obj:
                report = obj
        if report:
            passed_titles = {t.get("fullTitle", "") for t in report.get("passes", [])}
            failed_titles = {t.get("fullTitle", "") for t in report.get("failures", [])}
            all_tests = report.get("tests", [])
            for name in wanted:
                segs = [s.strip() for s in name.split("|")]
                file_part, title_segs = segs[0], segs[1:]
                hit = None
                for t in all_tests:
                    ft = t.get("fullTitle", "")
                    if file_part and file_part not in (t.get("file") or ""):
                        continue
                    pos, ok = 0, True
                    for seg in title_segs:
                        idx = ft.find(seg, pos)
                        if idx < 0:
                            ok = False
                            break
                        pos = idx + len(seg)
                    if ok:
                        hit = ft
                        break
                if hit is None:
                    continue
                if hit in failed_titles:
                    mark(name, False)
                elif hit in passed_titles:
                    mark(name, True)
        else:
            # 退回到 spec 输出：✓ / ✗ 后跟标题
            for line in out.splitlines():
                mt = re.match(r"\s*(✓|✗|\d+\))\s+(.*)", line)
                if not mt:
                    continue
                ok = mt.group(1) == "✓"
                title = mt.group(2)
                for name in wanted:
                    segs = [s.strip() for s in name.split("|")][1:]
                    if segs and segs[-1] in title:
                        mark(name, ok)
    elif language == "python":
        # pytest -rA：PASSED/FAILED/ERROR 路径::...
        for line in out.splitlines():
            mt = re.match(r"^(PASSED|FAILED|ERROR)\s+(\S+)", line.strip())
            if mt:
                mark(mt.group(2).split(" ")[0], mt.group(1) == "PASSED")
    elif language == "go":
        # go test -v：--- PASS: TestName / --- FAIL: TestName
        for line in out.splitlines():
            mt = re.match(r"^\s*--- (PASS|FAIL): (\S+)", line)
            if mt:
                mark(mt.group(2), mt.group(1) == "PASS")

    for name in wanted:
        status.setdefault(name, "missing")
    return status, out


def start_services(name, language):
    """镜像里自带的服务（Redis 等）不会自动启动，测试前手动拉起。"""
    if language in ("js", "ts"):
        p = docker_exec(name, "redis-server --daemonize yes --save '' --appendonly no >/dev/null 2>&1; "
                             "for i in 1 2 3 4 5; do redis-cli ping && exit 0; sleep 1; done; exit 1")
        return p.returncode == 0
    return True


def test_command(language, files):
    if language in ("js", "ts"):
        return "npx --no-install mocha --reporter json --exit --timeout 60000 " + " ".join(files)
    if language == "python":
        return "python -m pytest -q -rA --tb=no -p no:cacheprovider " + " ".join(files)
    if language == "go":
        return "go test -v -count=1 ./... 2>&1"
    raise SystemExit(f"不支持的语言 {language}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--instance", required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--patch", help="待测补丁文件")
    group.add_argument("--gold", action="store_true", help="用数据集 gold patch 自检")
    group.add_argument("--empty", action="store_true", help="空补丁自检")
    parser.add_argument("--out", required=True)
    parser.add_argument("--keep", action="store_true", help="不删容器")
    args = parser.parse_args()

    inst = load_instance(args.instance)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    image = inst["docker_image"]
    language = inst["repo_language"]
    f2p = json.loads(inst["fail_to_pass"])
    p2p = json.loads(inst["pass_to_pass"])
    files = json.loads(inst["selected_test_files_to_run"])

    patch_text = inst["patch"] if args.gold else ("" if args.empty else Path(args.patch).read_text(encoding="utf-8", errors="replace"))
    patch_path = out_dir / "model.patch"
    patch_path.write_text(patch_text, encoding="utf-8", newline="\n")
    test_patch_path = out_dir / "test_patch.patch"
    test_patch_path.write_text(inst["test_patch"], encoding="utf-8", newline="\n")

    name = f"ctn-chk-{args.instance[-16:]}-{int(time.time()) % 100000}"
    started = time.time()
    result = {"instance_id": args.instance, "repo": inst["repo"], "language": language, "image": image,
              "f2p_count": len(f2p), "p2p_count": len(p2p), "Ya": 0, "reason": None, "seconds": None}
    log = []

    def L(line):
        log.append(line)

    try:
        run(["docker", "run", "-d", "--name", name, "--platform", "linux/amd64", "--cpus", "2", "--memory", "4096m",
             "--entrypoint", "sleep", image, "7200"], check=True)
        docker_exec(name, "mkdir -p /tests")
        run(["docker", "cp", str(patch_path), f"{name}:/tmp/model.patch"], check=True)
        run(["docker", "cp", str(test_patch_path), f"{name}:/tests/test_patch.patch"], check=True)

        base = inst["base_commit"]
        reset = (f"cd /app && git config core.autocrlf false && git config core.filemode false && "
                 f"git reset --hard {base} && git clean -fd")
        p = docker_exec(name, reset)
        L(f"[reset] exit={p.returncode}\n{p.stdout[-500:]}\n{p.stderr[-500:]}")

        if patch_text.strip():
            p = docker_exec(name, "cd /app && git apply --whitespace=nowarn /tmp/model.patch")
            L(f"[apply model] exit={p.returncode}\n{p.stdout[-800:]}\n{p.stderr[-800:]}")
            if p.returncode != 0:
                result["reason"] = "patch_apply_failed"
                return finish(result, out_dir, log, name, args.keep, started)

        p = docker_exec(name, "cd /app && git apply --whitespace=nowarn /tests/test_patch.patch")
        L(f"[apply tests] exit={p.returncode}\n{p.stdout[-500:]}\n{p.stderr[-500:]}")
        if p.returncode != 0:
            result["reason"] = "test_patch_apply_failed"
            return finish(result, out_dir, log, name, args.keep, started)

        ok = start_services(name, language)
        L(f"[services] ready={ok}")
        if not ok:
            result["reason"] = "service_start_failed"
            return finish(result, out_dir, log, name, args.keep, started)

        cmd = test_command(language, files)
        L(f"[test] {cmd}")
        try:
            p = docker_exec(name, f"cd /app && {cmd}", timeout=TIMEOUT_S)
            L(f"[test] exit={p.returncode}\n--- stdout tail ---\n{p.stdout[-6000:]}\n--- stderr tail ---\n{p.stderr[-2000:]}")
        except subprocess.TimeoutExpired:
            result["reason"] = "timeout"
            L("[test] 超时")
            return finish(result, out_dir, log, name, args.keep, started)

        status, _ = parse_results(language, p, f2p, p2p)
        result["tests"] = status
        missing = [t for t, s in status.items() if s == "missing"]
        failed = [t for t, s in status.items() if s == "failed"]
        result["missing"] = missing
        result["failed"] = failed
        if failed or missing:
            if failed:
                result["reason"] = "tests_failed"
            elif len(status) == len(missing):
                # 一条测试结果都没解析到：多半是整轮测试在初始化阶段就崩了（空补丁常见），不是单个用例失败
                result["reason"] = "test_run_error"
            else:
                result["reason"] = "tests_missing"
        else:
            result["Ya"] = 1
    except Exception as exc:  # noqa: BLE001
        result["reason"] = f"error: {exc}"
        L(f"[error] {exc}")
    return finish(result, out_dir, log, name, args.keep, started)


def finish(result, out_dir, log, name, keep, started):
    result["seconds"] = round(time.time() - started, 1)
    if not keep:
        run(["docker", "rm", "-f", name])
    (out_dir / "check.log").write_text("\n".join(log), encoding="utf-8")
    (out_dir / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: result[k] for k in ("instance_id", "Ya", "reason", "seconds")}, ensure_ascii=False))
    return result


if __name__ == "__main__":
    main()
