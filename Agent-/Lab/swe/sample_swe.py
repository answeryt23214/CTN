#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
sample_swe.py —— SWE-bench Pro 抽题（三段式、固定种子）。

规则（README 口径）：题集按原始顺序三等分，每段内用固定种子随机抽，合计 n 题。
同时保证三种语言（go / python / js|ts）各有覆盖，hard 题不强制配额，只记录。

用法：
  python sample_swe.py --n 50 --seed 20261210 --out sample.json
  python sample_swe.py --n 50 --seed 20261210 --verify 10 --out sample.json
"""
import argparse
import json
import random
from collections import Counter
from pathlib import Path

DATASET = Path(__file__).resolve().parents[1] / "benchmark" / "SWE-bench_Pro" / "swe-bench_pro.json"
KEYS = ["instance_id", "repo", "base_commit", "docker_image", "repo_language", "hard", "version"]


def lang_bucket(language: str) -> str:
    return "js" if language in ("js", "ts") else language


def pick_from(segment, k, rng):
    return sorted(rng.sample(segment, k), key=lambda r: r["instance_id"])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--n", type=int, default=50)
    parser.add_argument("--seed", type=int, default=20261210)
    parser.add_argument("--verify", type=int, default=0, help="从正式样本里再选 n 题作为验证轮子集")
    parser.add_argument("--out", default="sample.json")
    args = parser.parse_args()

    data = json.loads(DATASET.read_text(encoding="utf-8"))
    rows = next(v for v in data.values() if isinstance(v, list))

    # 三段：按原始顺序切，前两段各 n//3，最后一段兜底
    total = len(rows)
    bounds = [(0, total // 3), (total // 3, 2 * total // 3), (2 * total // 3, total)]
    quota = [args.n // 3, args.n // 3, args.n - 2 * (args.n // 3)]

    rng = random.Random(args.seed)
    picked = []
    for (start, end), k in zip(bounds, quota):
        seg = rows[start:end]
        picked.extend(pick_from(seg, k, rng))

    lang_count = Counter(lang_bucket(r["repo_language"]) for r in picked)
    missing = {"go", "python", "js"} - set(lang_count)
    if missing:
        raise SystemExit(f"样本缺少语言 {sorted(missing)}，换种子或调配额")

    result = {
        "dataset": str(DATASET.name),
        "seed": args.seed,
        "n": args.n,
        "segments": [{"start": s, "end": e, "quota": q} for (s, e), q in zip(bounds, quota)],
        "language_mix": dict(lang_count),
        "hard_count": sum(1 for r in picked if r["hard"]),
        "repo_mix": dict(Counter(r["repo"] for r in picked)),
        "samples": [{k: r[k] for k in KEYS} for r in picked],
    }

    if args.verify:
        vrng = random.Random(args.seed + 1)
        verify = sorted(vrng.sample(range(len(picked)), args.verify))
        result["verify_indices"] = verify
        result["verify_ids"] = [picked[i]["instance_id"] for i in verify]

    out_path = Path(args.out)
    out_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"写出 {out_path}：{len(picked)} 题，语言 {dict(lang_count)}，hard {result['hard_count']} 题，"
          f"仓库 {len(result['repo_mix'])} 个")
    if args.verify:
        print(f"验证轮 {args.verify} 题（索引 {result['verify_indices']}）")


if __name__ == "__main__":
    main()
