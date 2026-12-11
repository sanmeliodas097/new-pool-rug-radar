# Rug Radar — Risk Score Methodology v1

**Project:** Solana New-Pool Rug Radar — Long Tail hackathon (CoinGecko API × Superteam), Analytics track.
**Principle:** every point of the score must be traceable to a visible, public data field. No black box. A user can click any reason chip and see the number behind it.

## What the score is (and is not)

- The score is a **heuristic risk signal (0–100, higher = riskier)**, not a verdict. It answers: "given the public onchain data available right now, how many rug-like traits does this pool show?"
- It is **not** financial advice, not a honeypot detector, and not a guarantee. A "LOW" pool can still rug; a "HIGH" pool can still be legitimate (e.g. a fair launch with thin early liquidity).
- The score is computed in the browser from live API responses. Nothing is fabricated: if a field is missing, the score says so instead of inventing a value.

## Data sources

| Layer | Source | Key needed? |
|---|---|---|
| Feed (newest Solana pools) | CoinGecko demo API `GET /onchain/networks/solana/new_pools` — fallback: GeckoTerminal `GET /networks/solana/new_pools` (same shape, keyless) when the demo endpoint 401s, as it does since Dec 2026 | No |
| Survival snapshot (birth cohorts) | CoinGecko Pro API `GET /onchain/pools/megafilter` via `snapshot.py`, cached as `data/snapshot.json` | Yes — Analyst key, via the connector helper only (never in the repo) |
| Deep-check: token info, pool detail, trades | GeckoTerminal free API `https://api.geckoterminal.com/api/v2/...` | No |
| Deep-check (alternative path) | CoinGecko Pro API `https://pro-api.coingecko.com/api/v3/onchain/...` | Yes — Analyst key (optional, localStorage only) |

## v1 score — feed-only (computed for every pool, no key)

Max 90 points. Components, from `new_pools` attributes:

| # | Component | Field(s) | Points |
|---|---|---|---|
| 1 | **Liquidity thinness** | `reserve_in_usd` | null or < $1k: **+30** · $1–5k: +20 · $5–20k: +10 · ≥ $20k: 0 |
| 2 | **Pool age** | `pool_created_at` | < 2 min: **+15** · 2–10 min: +10 · 10–60 min: +5 · ≥ 60 min: 0 · unknown: +10 |
| 3 | **Trader concentration** | `transactions.h24.unique_traders` | 1 trader: **+20** · 2–3: +15 · 4–9: +8 · ≥ 10: 0 · no data: +10 |
| 4 | **Sell pressure** | `transactions.h24.buys` / `sells` | sells > 75% of trades: **+15** · 60–75%: +8 · else 0 · no trades yet: +10 |
| 5 | **Price action** | `price_change_percentage.h24` | < −50%: **+10** · −50%…−20%: +5 · else 0 |

Rationale: a fresh pool with <$1k liquidity, one trader, and mostly sells is the classic pre-rug shape. Age matters because a pool that has survived an hour with real traders has passed at least a minimal market test.

## v2 additions — deep-check (only when enrichment data exists)

Applied when the user clicks "Deep-check this pool". Each addition is capped; total score is capped at 100.

| Component | Field(s) | Points |
|---|---|---|
| Holder distribution missing | `token.info.holders.distribution_percentage == null` | +5 ("not indexed yet" — treated as unknown, not safe) |
| Holder concentration | `holders.distribution_percentage` | > 50%: +15 · 30–50%: +8 |
| Developer holding | `token.info.developer_holding_percentage` | > 20%: +10 · 10–20%: +5 |
| Mint authority active | `token.info.mint_authority` (anything but `"no"`) | +10 |
| Freeze authority active | `token.info.freeze_authority` (anything but `"no"`) | +10 |
| Honeypot flag | `token.info.is_honeypot` | `true`: +25 · `"unknown"`: +5 |
| Liquidity unlocked | `pool.locked_liquidity_percentage` | 0%: +10 · < 50%: +5 · ≥ 50%: 0 |
| Sell-dominated recent trades | last 15 trades from `pool.trades` | ≥ 80% sells: +10 |
| Anomalous trades | `trade.is_anomalous` | any: +5 |
| Repeat-trader dominance | `trade.tx_from_address` repeats ≥ 3× in last 15 | +5 |

**Reference only (never scored):** GeckoTerminal `gt_score` (0–100) and its sub-scores are shown on the card as an independent reference. Our score does not include it, to keep the methodology fully ours and auditable.

## Labels

| Score | Label | Meaning |
|---|---|---|
| 0–33 | LOW | Few rug-like traits in the data we can see. Still DYOR. |
| 34–66 | MEDIUM | Several warning traits. Check the reasons before touching it. |
| 67–100 | HIGH | Many rug-like traits. Treat as dangerous until proven otherwise. |

## Known limitations (be honest with the jury)

1. **Holder data lags.** For pools minutes old, `holders.distribution_percentage` is usually `null` — the indexer has not caught up. We score that as +5 (unknown), not 0. Holder concentration is the single most informative signal and the one we most often lack.
2. **The feed moves fast.** ~100 new Solana pools appear every ~3 minutes. The radar shows the freshest 20 and refreshes every 60s; anything older scrolls off unless deep-checked. This is by design (a "new-pool" radar), but it means the tool is a triage feed, not an archive.
3. **No contract simulation.** We do not simulate sells or read the token program. A honeypot with a clean-looking pool can slip past v1; the `is_honeypot` field (when populated) is the only guard, and it is often `"unknown"` for new tokens.
4. **Wash trading can fake the "healthy" signals.** Many unique traders and balanced buys/sells can be manufactured. The repeat-trader and anomalous-trade checks catch only the clumsy cases.
5. **Demo/free rate limits.** Keyless feed = 1 call/min (fine). GeckoTerminal free API is ~30 calls/min — deep-check is lazy (on click) and capped at 3 calls/pool for that reason. With an Analyst key (500 RPM, 500k calls) the same design can enrich more pools per refresh.
6. **Scores are relative to new pools.** Every pool in the feed is minutes old, so "age" and "liquidity" are judged on a new-pool scale, not against established tokens.

## Survival study

The dashboard's Survival section answers one question: **of the Solana
pools born N days ago, how many still hold real liquidity today?** It is a
birth-cohort study, not a live feed — the numbers come from a snapshot
(`data/snapshot.json`, generated by `snapshot.py`) so the static site works
with no key.

### Definitions

- **Birth cohort (age N days):** pools created in the 24h window
  (N−1)×24 to N×24 hours ago, selected with megafilter
  `pool_created_hour_min` / `pool_created_hour_max`. Ages sampled:
  1, 2, 3, 5, 7, 14, 21, 30 days.
- **Alive:** current `reserve_in_usd >= $10,000`. Numeric fields arrive from
  the API as strings and are parsed with float-or-0; `null` reserve counts as
  **not alive**. The threshold is arbitrary but fixed and disclosed — it
  separates pools with meaningful liquidity from dust.
- **Launchpad:** the pool's dex id (`relationships.dex.data.id`):
  pump-fun, letsbonk-fun, raydium-launchlab, moonshot, boop-fun,
  meteora-dbc, heaven, token-mill, memefun; any other dex (AMMs such as
  Raydium/Orca/Meteora, where graduated pools land) is grouped as "others".

### Sampling

- Per window: **first 10 pages (20 pools/page, up to 200 pools)**,
  `sort=pool_created_at_desc`. A full 24h birth window is ~48,000 pools
  (~2,000/hour), so full enumeration is infeasible — sampling is mandatory
  and is disclosed on the page.
- **Sort-bias note (read this before quoting the numbers):** within each
  24h window the sample is the **newest 200 pools** (newest-first sort),
  NOT a random sample of the window. If survival correlates with birth time
  inside the window, the estimate is biased. The bias is bounded by the
  window being only 24h wide, but the numbers are estimates, not a census.
- Megafilter returns **no total count** — only sampled pools are reported;
  no cohort size is claimed.
- Snapshot timestamp: **2026-12-10T09:01:49Z** (80 megafilter calls,
  0 failures, 1,600 pools sampled). Regenerate with `python3 snapshot.py`.

### Results (snapshot 10 Dec 2026, 09:01 UTC)

| Pool age | Sampled | Alive | Alive % |
|---|---|---|---|
| 1 day | 200 | 20 | 10.00% |
| 2 days | 200 | 2 | 1.00% |
| 3 days | 200 | 4 | 2.00% |
| 5 days | 200 | 9 | 4.50% |
| 7 days | 200 | 7 | **3.50%** |
| 14 days | 200 | 7 | 3.50% |
| 21 days | 200 | 11 | 5.50% |
| 30 days | 200 | 5 | **2.50%** |

Launchpads, all cohorts pooled (1,600 pools):

| Launchpad / DEX | Pools | Alive | Alive % |
|---|---|---|---|
| raydium-launchlab | 9 | 3 | 33.33% — tiny sample, do not over-read |
| others (incl. AMMs) | 453 | 56 | 12.36% |
| meteora-dbc | 42 | 2 | 4.76% |
| pump-fun | 1,095 | 4 | 0.37% |
| moonshot | 1 | 0 | 0.00% — n=1, meaningless |

Note the shape: survival collapses after day 1 (10% → 1–2%) and never
recovers — the 21-day 5.5% is within sampling noise of the 7/14/30-day
3–4% band (n=200 per cohort, so ±~2–3 points of noise). Pump.fun dominates
the sample (1,095/1,600 pools) and has the lowest survival; "others" is
higher mostly because it contains graduated pools now trading on AMMs.

### Limitations specific to the survival study

1. **Holder-data lag** applies here too: `reserve_in_usd` is a pool-level
   field and is populated for these ages, but holder-based explanations
   (why a pool died) are not in this snapshot — the study measures
   survival, it does not explain it.
2. **Survivorship of the metric, not of the token:** a pool can hold
   $10k+ reserve while its token is down 99% — "alive" means liquid, not
   valuable. Conversely a migrated/graduated pool may show its liquidity
   under a different pool id.
3. **One snapshot in time:** survival is measured at snapshot time only.
   A pool alive at day 7 may be dead at day 8. Re-run `snapshot.py` for a
   fresh read; do not treat the 10 Dec numbers as permanent.

## Version history

- **v2 (10 Dec 2026):** survival study (birth-cohort sampling via
  megafilter, alive = reserve ≥ $10k, 8 cohorts × 200 pools, headline
  3.5% @ 7d / 2.5% @ 30d) + Survival section on the dashboard.
- **v1 (2 Dec 2026):** feed-only score (5 components, max 90) + deep-check additions (10 components, cap 100). Spike-validated against live endpoints (see SPIKE.md).
