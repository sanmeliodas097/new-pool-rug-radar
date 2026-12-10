#!/usr/bin/env python3
"""Spike CoinGecko Onchain API (demo/public, NO API key).
Saves raw responses to data/ and prints a summary of each endpoint.
Rate-limit friendly: 2s sleep between calls, ~5 calls total.
"""
import json
import os
import subprocess
import time

BASE = "https://api.coingecko.com/api/v3/onchain"
UA = "RugRadar-Hackathon-Spike/0.1 (Long Tail Hackathon research)"
DATA = os.path.dirname(os.path.abspath(__file__)) + "/data"
os.makedirs(DATA, exist_ok=True)


def get(path, out_name):
    out = os.path.join(DATA, out_name)
    r = subprocess.run(
        ["curl", "-s", "-A", UA, "-w", "\n%{http_code}", BASE + path, "-o", out],
        capture_output=True, text=True, timeout=60,
    )
    code = r.stdout.strip().splitlines()[-1] if r.stdout.strip() else "?"
    size = os.path.getsize(out) if os.path.exists(out) else 0
    print(f"{path} -> HTTP {code}, {size} bytes -> {out_name}")
    return code, out


def load(out):
    with open(out) as f:
        return json.load(f)


def show_pool(p, i=0):
    a = p.get("attributes", {})
    rel = p.get("relationships", {})
    bt = rel.get("base_token", {}).get("data", {})
    print(f"  [{i}] id={p.get('id')}")
    print(f"      name={a.get('name')}  dex={rel.get('dex', {}).get('data', {}).get('id')}")
    print(f"      created_at={a.get('pool_created_at')}  fdv_usd={a.get('fdv_usd')}  "
          f"reserve_usd={a.get('reserve_in_usd')}  vol24h={a.get('volume_usd', {}).get('h24')}")
    print(f"      base_token id={bt.get('id')}  txns24h={a.get('transactions', {}).get('h24')}")
    return bt.get("id")


print("== 1. GET /onchain/networks/solana/new_pools ==")
code1, f1 = get("/networks/solana/new_pools?page=1", "new_pools.json")
time.sleep(2)

print("== 2. GET /onchain/networks/solana/pools/megafilter (no key) ==")
code2, f2 = get("/networks/solana/pools/megafilter", "megafilter.json")
time.sleep(2)

pool_addr = None
token_addr = None
if code1 == "200":
    d = load(f1)
    print("new_pools top keys:", list(d.keys()) if isinstance(d, dict) else type(d))
    pools = d.get("data", []) if isinstance(d, dict) else []
    print(f"new_pools count: {len(pools)}")
    for i, p in enumerate(pools[:3]):
        tid = show_pool(p, i)
        if i == 0:
            pool_addr = p.get("id")
            token_addr = tid
    print("first pool attributes keys:", list(pools[0].get("attributes", {}).keys()) if pools else None)
else:
    print("new_pools FAILED, body head:")
    print(open(f1).read()[:500])

if code2 == "200":
    d2 = load(f2)
    pools2 = d2.get("data", []) if isinstance(d2, dict) else []
    print(f"megafilter count: {len(pools2)} (no key worked!)")
else:
    print("megafilter body head:")
    print(open(f2).read()[:500])

if token_addr:
    print(f"== 3. GET /onchain/networks/solana/tokens/{token_addr}/info ==")
    code3, f3 = get(f"/networks/solana/tokens/{token_addr}/info", "token_info.json")
    time.sleep(2)
    if code3 == "200":
        d3 = load(f3)
        print("token_info top keys:", list(d3.keys()) if isinstance(d3, dict) else type(d3))
        inner = d3.get("data", {})
        print("data keys:", list(inner.keys()) if isinstance(inner, dict) else type(inner))
        attrs = inner.get("attributes", {}) if isinstance(inner, dict) else {}
        print("attributes keys:", list(attrs.keys()))
        for k in ("holders", "holder_count", "top_holders", "fdv_usd", "total_supply",
                  "coingecko_coin_id", "description", "image_url", "gt_score"):
            if k in attrs:
                v = attrs[k]
                print(f"  {k}: {str(v)[:300]}")
        # look for any holder-ish field anywhere
        s = json.dumps(d3)
        for needle in ("holder", "top_10", "concentration"):
            print(f"  contains '{needle}': {needle in s.lower()}")
    else:
        print("token_info body head:")
        print(open(f3).read()[:500])
else:
    print("SKIP token info: no token address from new_pools")

if pool_addr:
    print(f"== 4. GET /onchain/networks/solana/pools/{pool_addr}/trades ==")
    code4, f4 = get(f"/networks/solana/pools/{pool_addr}/trades", "pool_trades.json")
    if code4 == "200":
        d4 = load(f4)
        trades = d4.get("data", []) if isinstance(d4, dict) else []
        print(f"trades count: {len(trades)}")
        if trades:
            t = trades[0]
            print("trade keys:", list(t.keys()))
            print("trade attributes keys:", list(t.get("attributes", {}).keys()))
            print("first trade:", json.dumps(t.get("attributes", {}), indent=1)[:800])
    else:
        print("pool_trades body head:")
        print(open(f4).read()[:500])
else:
    print("SKIP trades: no pool address from new_pools")

print("DONE")
