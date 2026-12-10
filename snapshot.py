#!/usr/bin/env python3
"""Survival snapshot for Rug Radar — Long Tail hackathon, Phase 2 (10 Dec 2026).

Enumerates birth cohorts of Solana pools at ages 1, 2, 3, 5, 7, 14, 21, 30
days via the CoinGecko Pro Onchain megafilter (GET, query params) and scores
each sampled pool as alive iff reserve_in_usd >= $10,000.

All HTTP goes through the connector helper (coingecko.py `call`), exactly
like spike_key.py — the API key only ever reaches requests via the helper's
surrogate exchange and is never read, printed, or stored here.

Per window: first 10 pages (20 pools/page = up to 200 pools), sort =
pool_created_at_desc, 24h birth window via pool_created_hour_min/max.
~80 calls total (Analyst plan: 500k total, 500 RPM).

Usage: python3 snapshot.py   (run from the build/ directory)
Output: data/snapshot.json + raw pages cached under data/raw/
"""
import importlib.util
import json
import os
import sys
import time
from datetime import datetime, timezone

HELPER = "/home/hatch/workspace/custom-connectors/custom.coingecko/bin/coingecko.py"
spec = importlib.util.spec_from_file_location("cg_helper", HELPER)
cg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cg)

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
RAW = os.path.join(DATA, "raw")
os.makedirs(RAW, exist_ok=True)

AGES_DAYS = [1, 2, 3, 5, 7, 14, 21, 30]
PAGES_PER_WINDOW = 10
ALIVE_THRESHOLD_USD = 10000
SLEEP_S = 0.3

LAUNCHPADS = [
    "pump-fun", "letsbonk-fun", "raydium-launchlab", "moonshot", "boop-fun",
    "meteora-dbc", "heaven", "token-mill", "memefun",
]


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def dex_of(pool):
    try:
        return pool["relationships"]["dex"]["data"]["id"]
    except (KeyError, TypeError):
        return None


def bucket(dex):
    return dex if dex in LAUNCHPADS else "others"


def main():
    generated_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    windows = []
    per_window_launchpads = {}
    agg = {}  # dex -> {"pools": n, "alive": n}
    failures = []
    total_calls = 0

    for age in AGES_DAYS:
        hour_min = (age - 1) * 24
        hour_max = age * 24
        pools = []
        for page in range(1, PAGES_PER_WINDOW + 1):
            path = (
                "/api/v3/onchain/pools/megafilter"
                "?networks=solana"
                f"&pool_created_hour_min={hour_min}"
                f"&pool_created_hour_max={hour_max}"
                "&sort=pool_created_at_desc"
                f"&page={page}"
            )
            status, out = cg.call("GET", path)
            total_calls += 1
            raw_name = f"cohort_{age}d_p{page}.json"
            with open(os.path.join(RAW, raw_name), "w") as f:
                json.dump({"status": status, "path": path, "data": out}, f, indent=2)
            if status != 200:
                failures.append(
                    {"age_days": age, "page": page, "status": status,
                     "detail": str(out)[:300]})
                print(f"  age {age}d p{page}: HTTP {status} (recorded, continuing)")
            else:
                page_pools = out.get("data", []) if isinstance(out, dict) else []
                pools.extend(page_pools)
                print(f"  age {age}d p{page}: {len(page_pools)} pools")
                if len(page_pools) < 20:
                    # Fewer than a full page: window exhausted, stop paging.
                    print(f"  age {age}d: page {page} short ({len(page_pools)}), "
                          "window exhausted")
                    # Still sleep once for politeness, then break.
                    time.sleep(SLEEP_S)
                    break
            time.sleep(SLEEP_S)

        alive = sum(1 for p in pools
                    if num(p.get("attributes", {}).get("reserve_in_usd"))
                    >= ALIVE_THRESHOLD_USD)
        n = len(pools)
        windows.append({
            "age_days": age,
            "hour_min": hour_min,
            "hour_max": hour_max,
            "sample_size": n,
            "alive_count": alive,
            "alive_pct": round(100.0 * alive / n, 2) if n else 0.0,
        })
        # Per-window launchpad breakdown.
        lp = {}
        for p in pools:
            key = bucket(dex_of(p))
            entry = lp.setdefault(key, {"pools": 0, "alive": 0})
            entry["pools"] += 1
            if num(p.get("attributes", {}).get("reserve_in_usd")) >= ALIVE_THRESHOLD_USD:
                entry["alive"] += 1
            agg_entry = agg.setdefault(key, {"pools": 0, "alive": 0})
            agg_entry["pools"] += 1
            if num(p.get("attributes", {}).get("reserve_in_usd")) >= ALIVE_THRESHOLD_USD:
                agg_entry["alive"] += 1
        per_window_launchpads[str(age)] = {
            k: {"pools": v["pools"], "alive": v["alive"],
                "alive_pct": round(100.0 * v["alive"] / v["pools"], 2)
                if v["pools"] else 0.0}
            for k, v in sorted(lp.items())
        }
        print(f"== age {age}d: {alive}/{n} alive "
              f"({100.0 * alive / n:.2f}%)" if n else f"== age {age}d: 0 pools")

    launchpads = [
        {"dex": k, "pools": v["pools"], "alive": v["alive"],
         "alive_pct": round(100.0 * v["alive"] / v["pools"], 2)
         if v["pools"] else 0.0}
        for k, v in sorted(agg.items(),
                           key=lambda kv: (-(kv[1]["alive"] / kv[1]["pools"]
                                            if kv[1]["pools"] else 0),
                                           -kv[1]["pools"]))
    ]

    snapshot = {
        "generated_at": generated_at,
        "alive_threshold_usd": ALIVE_THRESHOLD_USD,
        "pages_per_window": PAGES_PER_WINDOW,
        "sort": "pool_created_at_desc",
        "networks": ["solana"],
        "total_calls": total_calls,
        "total_pools_sampled": sum(w["sample_size"] for w in windows),
        "methodology": (
            "Birth-cohort survival sample from CoinGecko Pro Onchain megafilter "
            "(GET). Each window is a 24h birth cohort (age N days = pools created "
            "(N-1)*24 to N*24 hours ago, via pool_created_hour_min/max), "
            "first 10 pages (20 pools/page, up to 200 pools) sorted "
            "pool_created_at_desc (newest-first within the window — NOT a random "
            "sample; see METHODOLOGY.md sort-bias note). Alive = current "
            "reserve_in_usd >= $10,000 (numeric fields arrive as strings, parsed "
            "with float-or-0; null counts as not alive). Launchpad = dex id from "
            "the pool's dex relationship; unlisted dexes grouped as 'others'. "
            "No total cohort count is returned by megafilter, so only sampled "
            "pools are reported."
        ),
        "windows": windows,
        "launchpads": launchpads,
        "per_window_launchpads": per_window_launchpads,
        "failures": failures,
    }
    with open(os.path.join(DATA, "snapshot.json"), "w") as f:
        json.dump(snapshot, f, indent=2)

    print()
    print("SUMMARY (alive = reserve_in_usd >= $10k):")
    print(f"{'age':>4}  {'sample':>6}  {'alive':>5}  {'alive %':>7}")
    for w in windows:
        print(f"{w['age_days']:>3}d  {w['sample_size']:>6}  "
              f"{w['alive_count']:>5}  {w['alive_pct']:>6.2f}%")
    print(f"total calls: {total_calls}, failures: {len(failures)}")
    print(f"snapshot written to data/snapshot.json (generated_at {generated_at})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
