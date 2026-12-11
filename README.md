# Rug Radar — Solana New-Pool Risk Feed

Live feed of newly created Solana pools with a transparent, data-driven risk score.
Built for the **Long Tail hackathon** (CoinGecko API × Superteam), **Analytics track**.
Submit deadline: **15 Dec 2026, 23:59 UTC**.

> ⚠️ **Not financial advice.** Risk scores are a heuristic computed from public
> onchain data. A "Low" score does not mean a token is safe. Always DYOR.

## How it works

- **Survival study (Phase 2):** birth-cohort survival of Solana pools —
  what % of pools born 1–30 days ago still hold $10k+ liquidity, per
  launchpad. Computed offline by `snapshot.py` from CoinGecko Pro
  megafilter cohort samples and shipped as `data/snapshot.json`; the
  dashboard renders the headline stat, survival curve, and launchpad table
  from that file. See [METHODOLOGY.md](METHODOLOGY.md#survival-study).
- **Feed:** the 20 newest Solana pools from the CoinGecko demo API
  (`GET /onchain/networks/solana/new_pools`), refreshed every 60s. If the
  demo endpoint rejects keyless calls (401 since Dec 2026), the feed falls
  back to the GeckoTerminal free API (`GET /networks/solana/new_pools`),
  which returns the same pool shape — still live data, no key.
- **Score v1 (no key needed):** liquidity thinness, pool age, trader
  concentration, sell pressure, price action — see [METHODOLOGY.md](METHODOLOGY.md).
- **Deep-check (click any card):** holder distribution, dev holding,
  mint/freeze authority, honeypot flag, locked-liquidity %, and recent-trade
  patterns, fetched lazily (3 calls/pool) from the GeckoTerminal free API —
  or from CoinGecko Pro if you add an Analyst key locally.

## Regenerating the survival snapshot

```bash
python3 snapshot.py
```

This calls the CoinGecko **Pro** API (megafilter, ~80 calls: 8 cohorts ×
10 pages) through the connector helper — the Analyst key is supplied by the
helper via the Secure Vault and is never read, printed, or stored by the
script. Raw pages are cached under `data/raw/`; the computed snapshot is
written to `data/snapshot.json` with its generation timestamp. The static
site ships the snapshot, so judges can run the dashboard with no key.

## Run it

Static site, no build step, no backend:

```bash
# from this directory (build/)
python3 -m http.server 8000
# open http://localhost:8000
```

## API key (optional)

The app works fully **without a key**. If you have a CoinGecko **Analyst** key
(e.g. the free hackathon key), paste it in the in-app "API key" panel — it is
stored only in your browser's `localStorage` and is never committed.
See `.env.example` for the variable name if you prefer a local setup.

**Never commit a real key.** `.gitignore` blocks `.env` and any key files.
A leaked key disqualifies the entry.

## How CoinGecko API is used

- **Survival study:** CoinGecko Pro Onchain API
  (`GET /onchain/pools/megafilter` with `networks=solana`,
  `pool_created_hour_min/max` cohort windows, `sort=pool_created_at_desc`)
  enumerates birth cohorts of Solana pools; current `reserve_in_usd` scores
  each sampled pool alive/dead. This is the core Analytics insight — the
  headline survival %, the cohort curve, and the launchpad table all come
  from these calls (via `snapshot.py`, cached in `data/snapshot.json`).
- Feed data: CoinGecko Onchain API (`/onchain/networks/solana/new_pools`,
  `/trending_pools`) — the core of the product; every card is built from it.
- Enrichment: CoinGecko Pro Onchain API when a key is present, otherwise the
  GeckoTerminal API (CoinGecko's onchain product) for token info, pool detail,
  and trades.
- Attribution: "Data by CoinGecko API" is shown in the header and footer,
  per the CoinGecko attribution guide.

## How Solana is used

100% of the data is Solana onchain data: pools, tokens, trades, and holders
on Solana DEXs (Pump.fun, LetsBonk, Raydium, …). Each card links out to
Solscan and GeckoTerminal for the pool/token.

## Repo layout

```
index.html        UI shell (feed + Survival section)
styles.css        dark theme
app.js            feed + scoring + lazy deep-check + survival rendering (vanilla JS, no deps)
snapshot.py       survival snapshot pipeline (CoinGecko Pro megafilter, via helper)
data/snapshot.json  computed survival snapshot (generated 10 Dec 2026, 09:01 UTC)
data/raw/         raw megafilter pages cached by snapshot.py (80 pages)
METHODOLOGY.md    risk-score rules + survival-study methodology, weights, limitations
SPIKE.md          endpoint spike results (2 Dec 2026)
data/             sample API responses (no keys) from the spike
spike.py          the spike script (re-runnable)
.env.example      key variable name (no real key)
```

## Status (Phase 2 — survival study, 10 Dec 2026)

- [x] Static scaffold (feed + score cards + deep-check + disclaimer)
- [x] CoinGecko Agent Skill installed (`~/.agents/skills/coingecko/`)
- [x] Endpoint spike: feed works keyless; megafilter/info/trades 401 on
      CoinGecko host without a key, 200 via GeckoTerminal v2 keyless
- [x] Analyst API key claimed (10 Dec) — used ONLY via the connector helper
      for `snapshot.py`; never stored in the repo
- [x] Survival snapshot: 8 birth cohorts (1–30 days), 1,600 pools sampled,
      80 megafilter calls, 0 failures — headline: **3.5% alive after 7 days,
      2.5% after 30 days** (reserve ≥ $10k, n=200 per cohort)
- [x] Survival section on the dashboard (headline stat, cohort curve,
      launchpad table) rendered from `data/snapshot.json`
- [ ] Public GitHub repo + live demo link
- [ ] Demo video ≤ 3 min
- [ ] Submit on Superteam Earn before 15 Dec 23:59 UTC
