# Spike report — CoinGecko Onchain API (2 Dec 2026)

Spike script: `spike.py` (run 2 Dec 2026 ~10:37–10:40 WIB). All calls made **without any API key** from the public demo / GeckoTerminal endpoints. Raw responses saved in `data/`.

## Result table

| Endpoint | Base | No-key result | Notes |
|---|---|---|---|
| `GET /onchain/networks/solana/new_pools?page=N` | `api.coingecko.com/api/v3` | **200** — 20 pools/page, pagination works | The feed. Fields: `name`, `pool_created_at`, `fdv_usd`, `market_cap_usd`, `reserve_in_usd`, `volume_usd.h24`, `transactions.h24` (buys/sells/buyers/sellers/unique_traders), `price_change_percentage.h24`, `base_token_price_usd`. `fdv_usd` is often `null` for minutes-old pools. `dex` in relationships (`pump-fun`, `letsbonk-fun`, …). |
| `GET /onchain/networks/solana/trending_pools` | `api.coingecko.com/api/v3` | **200** | Same pool attribute shape. Useful as a second feed view later. |
| `GET /onchain/networks/solana/pools/megafilter` | `api.coingecko.com/api/v3` | **401** — "Requests without API key are not allowed for this endpoint" | Needs Analyst key. The intended enumeration/sort endpoint — locked until the key arrives. |
| `GET /onchain/networks/solana/tokens/{addr}/info` | `api.coingecko.com/api/v3` | **401** (same message) | Needs Analyst key on the CoinGecko host. |
| `GET /onchain/networks/solana/pools/{addr}/trades` | `api.coingecko.com/api/v3` | **401** (same message) | Needs Analyst key on the CoinGecko host. |
| `GET /onchain/networks/solana/pools/{addr}` | `api.coingecko.com/api/v3` | **401** (same message) | Needs Analyst key on the CoinGecko host. |
| `GET /onchain/networks/solana/tokens/{addr}/pools` | `api.coingecko.com/api/v3` | **401** (same message) | Needs Analyst key on the CoinGecko host. |
| `GET /networks/solana/tokens/{addr}/info` | `api.geckoterminal.com/api/v2` | **200** | **Keyless fallback works.** Attributes include `holders {count, distribution_percentage, last_updated}`, `developer_holding_percentage`, `is_honeypot`, `gt_score` + `gt_score_details`, `mint_authority`, `freeze_authority`, `launchpad_details {graduation_percentage, completed}`, `gt_verified`, socials. |
| `GET /networks/solana/pools/{addr}/trades` | `api.geckoterminal.com/api/v2` | **200** — 15 trades | Attributes: `kind` (buy/sell), `volume_in_usd`, `price_to_in_usd`, `tx_from_address`, `block_number`, `block_timestamp`, **`is_anomalous`**. |
| `GET /networks/solana/pools/{addr}` | `api.geckoterminal.com/api/v2` | **200** | Pool attributes **plus `locked_liquidity_percentage`** and `launchpad_details` — the lock signal is available keyless here. |
| `GET /networks/solana/tokens/{addr}` | `api.geckoterminal.com/api/v2` | **200** | Basic token data (`price_usd`, `fdv_usd`, `total_supply`, `coingecko_coin_id`). |

## Key findings

1. **The feed works keyless.** `new_pools` (and `trending_pools`) return 200 without a key. The v1 feed-only score is buildable today, no key required.
2. **Everything else 401s on the CoinGecko host without a key.** `megafilter`, token info, trades, single pool, token pools — all need a key on `api.coingecko.com`.
3. **GeckoTerminal v2 is the keyless escape hatch.** The same paths (minus `/onchain`) return 200 with full data on `api.geckoterminal.com/api/v2` — including the three fields the risk score needs most: holder distribution, honeypot flag, and locked-liquidity %. (This matches the installed CoinGecko Agent Skill's note: "Keyless can't call /onchain (it returns 401), so use https://api.geckoterminal.com/api/v2".)
4. **Holder data lags for brand-new tokens.** For a ~0-minute-old token (`PUPPE`) and a ~3-minute-old token (`MooHan`), `holders.distribution_percentage` was `null` and `holders.count` was `null`. `developer_holding_percentage` did populate (0.0 for MooHan), as did `mint_authority: "no"` / `freeze_authority: "no"`, `is_honeypot: "unknown"`, and `gt_score` (3.1 and 21.8, with sub-scores). Methodology v1 treats missing holder data as +5 (unknown), not as safe.
5. **The feed moves extremely fast.** Page 1 → page 5 of `new_pools` spans only ~3 minutes (~100 pools). A 60s refresh showing the freshest 20 is the right cadence; deeper history needs `megafilter` (Analyst key) or an archive job.
6. **Trades are rich.** 15 trades per call with `is_anomalous` flags and full `tx_from_address` — enough for sell-pressure, repeat-trader, and wash-pattern checks without any key (via GeckoTerminal).
7. **Locked liquidity is visible keyless.** `locked_liquidity_percentage` comes back on the GeckoTerminal pool endpoint — a core rug signal, no key needed.

## Quota estimates

| Mode | Calls | Notes |
|---|---|---|
| Feed refresh (60s) | 1 call/min = 60/hr, 1,440/day | CoinGecko demo limit is 30 calls/min — 30× headroom. |
| Deep-check (lazy, on click) | 3 calls/pool (info + trades + pool) | GeckoTerminal free API ~30 calls/min — fine for on-demand use; do NOT auto-enrich all 20 cards (60 calls/refresh would blow the budget). |
| With Analyst key (500 RPM, 500k total) | Same 1 + 3/pool | Could enrich top 5 pools per refresh (16 calls/min) or all 20 (61 calls/min) — still inside 500 RPM. Megafilter unlocks filtered enumeration (e.g. pools by creation time) for a future archive/snapshot mode. |

## What is still blocked

- **Analyst API key** — not yet claimed. Claiming requires a Superteam Earn profile link (form https://tally.so/r/4arjxO, deadline 12 Dec 23:59 UTC). The user is being asked about the Earn account. **Nothing in this build is blocked on the key**: the feed and the deep-check both work keyless via GeckoTerminal. The key would unlock `megafilter` (filtered enumeration, deeper history) and the Pro endpoints directly from CoinGecko.
- **No backend / no persistence yet.** The scaffold is a static site; snapshots and history are a Phase 2 item.
- **Holder distribution population timing** — unknown at what pool age the indexer starts returning `distribution_percentage`. Worth re-checking once a pool is 30–60 min old (needs `megafilter` or deep pagination to find older pools).

## Tooling installed

- CoinGecko Agent Skill installed via `npx skills add coingecko/skills -g -y` → `~/.agents/skills/coingecko/` (SKILL.md + README.md; Socket scan: 1 alert, Low Risk). Relevant MCP servers noted in the skill: CoinGecko MCP `https://mcp.pro-api.coingecko.com/mcp`, Docs MCP `https://docs.coingecko.com/mcp`. The skill's key rules: market data only from live API calls; Keyless cannot call `/onchain` — use GeckoTerminal v2 instead (confirmed by this spike).
