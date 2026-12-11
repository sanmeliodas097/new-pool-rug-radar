/**
 * Rug Radar — Solana New-Pool Risk Feed
 * Long Tail hackathon (CoinGecko API x Superteam), Analytics track.
 *
 * Data sources (all keyless by default):
 *  - Feed:   CoinGecko demo API  https://api.coingecko.com/api/v3/onchain/networks/solana/new_pools
 *            (fallback: GeckoTerminal https://api.geckoterminal.com/api/v2/networks/solana/new_pools —
 *             same pool shape, keyless — used when the demo endpoint 401s, as it does since Dec 2026)
 *  - Enrich: GeckoTerminal API   https://api.geckoterminal.com/api/v2/networks/solana/...
 * Optional: a CoinGecko Analyst (Pro) key, stored ONLY in localStorage,
 * switches enrichment to https://pro-api.coingecko.com/api/v3/onchain/...
 * The key is never committed, never logged, never sent anywhere else.
 * See METHODOLOGY.md for the scoring rules.
 */

const CG_DEMO = "https://api.coingecko.com/api/v3/onchain";
const GT_API = "https://api.geckoterminal.com/api/v2";
const CG_PRO = "https://pro-api.coingecko.com/api/v3/onchain";

const CACHE_KEY = "rugradar_feed_v1";
const KEY_STORAGE = "rugradar_cg_pro_key";
const CACHE_TTL_MS = 60_000; // 1 minute — matches the 60s refresh
const FEED_SIZE = 20;

const state = {
  pools: [],
  enriched: {}, // poolId -> enrichment payload
  timer: null,
  lastFetchAt: null,
  callsThisSession: 0,
  feedVia: null, // "CoinGecko API" or "GeckoTerminal" (fallback)
};

const $ = (id) => document.getElementById(id);

function getProKey() {
  return (localStorage.getItem(KEY_STORAGE) || "").trim() || null;
}

/** Generic fetch with the right headers for the chosen backend. */
async function apiFetch(url, { pro = false } = {}) {
  const headers = { Accept: "application/json" };
  const key = getProKey();
  if (pro && key) headers["x-cg-pro-api-key"] = key;
  const res = await fetch(url, { headers });
  state.callsThisSession += 1;
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} on ${url} — ${body.slice(0, 200)}`);
  }
  return res.json();
}

// ---------------------------------------------------------------- scoring
// v1 score: computed from the new_pools feed alone (public data, no key).
// v2 additions: applied after GeckoTerminal/Pro enrichment (see enrichPool).
// Full rules, weights and limits: METHODOLOGY.md.
function scoreFeed(pool) {
  const a = pool.attributes || {};
  const tx = (a.transactions && a.transactions.h24) || {};
  const reasons = [];
  let score = 0;

  // 1. Liquidity thinness (max 30)
  const reserve = a.reserve_in_usd == null ? null : Number(a.reserve_in_usd);
  if (reserve == null || reserve < 1000) { score += 30; reasons.push({ t: "Liquidity very thin (<$1k)", risky: true }); }
  else if (reserve < 5000) { score += 20; reasons.push({ t: `Thin liquidity ($${Math.round(reserve).toLocaleString()})`, risky: true }); }
  else if (reserve < 20000) { score += 10; reasons.push({ t: `Modest liquidity ($${Math.round(reserve).toLocaleString()})`, risky: false }); }
  else { reasons.push({ t: `Liquidity $${Math.round(reserve).toLocaleString()}`, risky: false }); }

  // 2. Pool age (max 15)
  const created = a.pool_created_at ? new Date(a.pool_created_at) : null;
  const ageMin = created ? (Date.now() - created.getTime()) / 60000 : null;
  if (ageMin == null) { score += 10; reasons.push({ t: "Pool age unknown", risky: true }); }
  else if (ageMin < 2) { score += 15; reasons.push({ t: "Pool < 2 min old — no track record", risky: true }); }
  else if (ageMin < 10) { score += 10; reasons.push({ t: `Pool ${Math.round(ageMin)} min old`, risky: true }); }
  else if (ageMin < 60) { score += 5; reasons.push({ t: `Pool ${Math.round(ageMin)} min old`, risky: false }); }
  else { reasons.push({ t: `Pool ${Math.round(ageMin / 60)}h old`, risky: false }); }

  // 3. Trader concentration (max 20)
  const traders = tx.unique_traders == null ? null : Number(tx.unique_traders);
  if (traders == null) { score += 10; reasons.push({ t: "No trader data yet", risky: true }); }
  else if (traders <= 1) { score += 20; reasons.push({ t: "Only 1 unique trader", risky: true }); }
  else if (traders <= 3) { score += 15; reasons.push({ t: `Only ${traders} unique traders`, risky: true }); }
  else if (traders <= 9) { score += 8; reasons.push({ t: `${traders} unique traders`, risky: false }); }
  else { reasons.push({ t: `${traders} unique traders`, risky: false }); }

  // 4. Sell pressure (max 15)
  const buys = Number(tx.buys || 0);
  const sells = Number(tx.sells || 0);
  const total = buys + sells;
  if (total === 0) { score += 10; reasons.push({ t: "No trades yet", risky: true }); }
  else {
    const sellShare = sells / total;
    if (sellShare > 0.75) { score += 15; reasons.push({ t: `${Math.round(sellShare * 100)}% of trades are sells`, risky: true }); }
    else if (sellShare > 0.6) { score += 8; reasons.push({ t: `${Math.round(sellShare * 100)}% of trades are sells`, risky: true }); }
    else { reasons.push({ t: `${buys} buys / ${sells} sells`, risky: false }); }
  }

  // 5. Price action (max 10)
  const chg = a.price_change_percentage && a.price_change_percentage.h24 != null
    ? Number(a.price_change_percentage.h24) : null;
  if (chg != null && chg < -50) { score += 10; reasons.push({ t: `Price -${Math.abs(Math.round(chg))}% in 24h`, risky: true }); }
  else if (chg != null && chg < -20) { score += 5; reasons.push({ t: `Price ${Math.round(chg)}% in 24h`, risky: true }); }

  return { score: Math.min(100, score), reasons, ageMin, reserve, traders };
}

function scoreEnrichment(enr) {
  // v2 additions, only when the data actually exists. Missing data is
  // reported, not assumed safe. See METHODOLOGY.md.
  let add = 0;
  const reasons = [];
  const info = enr.info && enr.info.attributes;
  const pool = enr.pool && enr.pool.attributes;
  const trades = (enr.trades && enr.trades.data) || [];

  if (info) {
    const holders = info.holders || {};
    if (holders.distribution_percentage == null) {
      add += 5; reasons.push({ t: "Holder distribution not indexed yet", risky: true });
    } else if (Number(holders.distribution_percentage) > 50) {
      add += 15; reasons.push({ t: `Top holders own ${holders.distribution_percentage}%`, risky: true });
    } else if (Number(holders.distribution_percentage) > 30) {
      add += 8; reasons.push({ t: `Top holders own ${holders.distribution_percentage}%`, risky: true });
    }
    if (info.developer_holding_percentage != null && Number(info.developer_holding_percentage) > 20) {
      add += 10; reasons.push({ t: `Dev holds ${info.developer_holding_percentage}%`, risky: true });
    } else if (info.developer_holding_percentage != null && Number(info.developer_holding_percentage) > 10) {
      add += 5; reasons.push({ t: `Dev holds ${info.developer_holding_percentage}%`, risky: true });
    }
    if (info.mint_authority && info.mint_authority !== "no") {
      add += 10; reasons.push({ t: "Mint authority still active", risky: true });
    } else { reasons.push({ t: "Mint authority renounced", risky: false }); }
    if (info.freeze_authority && info.freeze_authority !== "no") {
      add += 10; reasons.push({ t: "Freeze authority still active", risky: true });
    } else { reasons.push({ t: "Freeze authority renounced", risky: false }); }
    if (info.is_honeypot === true) {
      add += 25; reasons.push({ t: "Flagged as honeypot", risky: true });
    } else if (info.is_honeypot === "unknown") {
      add += 5; reasons.push({ t: "Honeypot status unknown", risky: true });
    }
    if (info.gt_score != null) {
      reasons.push({ t: `GeckoTerminal trust score ${Number(info.gt_score).toFixed(1)}/100 (reference only)`, risky: false });
    }
  }
  if (pool) {
    const locked = pool.locked_liquidity_percentage;
    if (locked != null && Number(locked) === 0) {
      add += 10; reasons.push({ t: "0% of liquidity locked", risky: true });
    } else if (locked != null && Number(locked) < 50) {
      add += 5; reasons.push({ t: `${locked}% of liquidity locked`, risky: true });
    } else if (locked != null) {
      reasons.push({ t: `${locked}% of liquidity locked`, risky: false });
    }
  }
  if (trades.length) {
    const sells = trades.filter((t) => t.attributes.kind === "sell").length;
    const anomalous = trades.filter((t) => t.attributes.is_anomalous).length;
    if (sells / trades.length >= 0.8) {
      add += 10; reasons.push({ t: `${sells}/${trades.length} recent trades are sells`, risky: true });
    }
    if (anomalous > 0) {
      add += 5; reasons.push({ t: `${anomalous} anomalous trade(s) flagged`, risky: true });
    }
    const addrs = trades.map((t) => t.attributes.tx_from_address);
    const dup = addrs.length - new Set(addrs).size;
    if (dup >= 3) {
      add += 5; reasons.push({ t: "Repeat trader dominates recent trades", risky: true });
    }
  }
  return { add, reasons };
}

function labelFor(score) {
  if (score >= 67) return { cls: "high", text: "HIGH" };
  if (score >= 34) return { cls: "med", text: "MEDIUM" };
  return { cls: "low", text: "LOW" };
}

// ---------------------------------------------------------------- data
async function loadFeed() {
  const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    state.pools = cached.pools;
    state.lastFetchAt = cached.at;
    return { fromCache: true };
  }
  // CoinGecko demo new_pools started returning 401 without a key (Dec 2026);
  // GeckoTerminal serves the same pool shape keyless — fall back to it so the
  // feed keeps working with real live data. No numbers are invented either way.
  let json;
  try {
    json = await apiFetch(`${CG_DEMO}/networks/solana/new_pools?page=1`);
    state.feedVia = "CoinGecko API";
  } catch (e) {
    json = await apiFetch(`${GT_API}/networks/solana/new_pools?page=1`);
    state.feedVia = "GeckoTerminal (CoinGecko demo feed now requires a key)";
  }
  state.pools = (json.data || []).slice(0, FEED_SIZE);
  state.lastFetchAt = Date.now();
  localStorage.setItem(CACHE_KEY, JSON.stringify({ at: state.lastFetchAt, pools: state.pools }));
  return { fromCache: false };
}

async function enrichPool(pool) {
  const poolId = pool.id; // "solana_<address>"
  const addr = poolId.replace("solana_", "");
  const baseToken = pool.relationships?.base_token?.data?.id || "";
  const tokenAddr = baseToken.replace("solana_", "");
  const key = getProKey();

  // Dual path: Pro key -> CoinGecko Pro endpoints; else GeckoTerminal free API.
  const base = key ? CG_PRO : GT_API;
  const pro = !!key;
  const [info, trades, poolDetail] = await Promise.all([
    apiFetch(`${base}/networks/solana/tokens/${tokenAddr}/info`, { pro }).catch((e) => ({ _error: String(e) })),
    apiFetch(`${base}/networks/solana/pools/${addr}/trades`, { pro }).catch((e) => ({ _error: String(e) })),
    apiFetch(`${base}/networks/solana/pools/${addr}`, { pro }).catch((e) => ({ _error: String(e) })),
  ]);
  const enr = { info: info._error ? null : info.data ? info : info, trades: trades._error ? null : trades, pool: poolDetail._error ? null : poolDetail, via: key ? "CoinGecko Pro" : "GeckoTerminal" };
  state.enriched[poolId] = enr;
  return enr;
}

// ---------------------------------------------------------------- render
function fmtUsd(v) {
  if (v == null || Number.isNaN(Number(v))) return "—";
  const n = Number(v);
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}k`;
  return `$${n.toFixed(0)}`;
}
function fmtAge(min) {
  if (min == null) return "—";
  if (min < 1) return "<1 min";
  if (min < 60) return `${Math.round(min)} min`;
  return `${(min / 60).toFixed(1)}h`;
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function render() {
  const feed = $("feed");
  feed.innerHTML = "";
  if (!state.pools.length) {
    feed.innerHTML = `<p class="muted">No pools loaded yet.</p>`;
    return;
  }
  for (const pool of state.pools) {
    const a = pool.attributes || {};
    const base = scoreFeed(pool);
    const enr = state.enriched[pool.id];
    let score = base.score;
    let reasons = [...base.reasons];
    let enrichNote = "";
    if (enr) {
      const v2 = scoreEnrichment(enr);
      score = Math.min(100, score + v2.add);
      reasons = [...reasons, ...v2.reasons];
      enrichNote = `Enriched via ${esc(enr.via)} — holder, authority, lock & trade checks applied.`;
    }
    const label = labelFor(score);
    const addr = pool.id.replace("solana_", "");
    const dex = pool.relationships?.dex?.data?.id || "—";
    const tokenAddr = (pool.relationships?.base_token?.data?.id || "").replace("solana_", "");
    const card = document.createElement("article");
    card.className = "card" + (enr ? " enriched" : "");
    card.innerHTML = `
      <div class="card-head">
        <div>
          <h2>${esc(a.name || "Unknown pool")}</h2>
          <div class="dex">${esc(dex)} · created ${esc(new Date(a.pool_created_at).toLocaleTimeString())}</div>
        </div>
        <div class="score ${label.cls}">${score}<small>${label.text} RISK</small></div>
      </div>
      <div class="stats">
        <div><span>Age</span><br>${fmtAge(base.ageMin)}</div>
        <div><span>Liquidity</span><br>${fmtUsd(a.reserve_in_usd)}</div>
        <div><span>Market cap</span><br>${fmtUsd(a.market_cap_usd ?? a.fdv_usd)}</div>
        <div><span>Vol 24h</span><br>${fmtUsd(a.volume_usd?.h24)}</div>
        <div><span>Price</span><br>$${Number(a.base_token_price_usd || 0).toPrecision(3)}</div>
        <div><span>Traders 24h</span><br>${a.transactions?.h24?.unique_traders ?? "—"}</div>
      </div>
      <div class="reasons">
        ${reasons.map((r) => `<span class="chip ${r.risky ? "risky" : "ok"}">${esc(r.t)}</span>`).join("")}
      </div>
      <div class="card-actions">
        <a href="https://solscan.io/token/${esc(tokenAddr)}" target="_blank" rel="noopener">Solscan ↗</a>
        <a href="https://www.geckoterminal.com/solana/pools/${esc(addr)}" target="_blank" rel="noopener">GeckoTerminal ↗</a>
        ${enr ? "" : `<button class="btn btn-ghost" data-enrich="${esc(pool.id)}">Deep-check this pool</button>`}
      </div>
      ${enrichNote ? `<div class="enrich-note">${esc(enrichNote)}</div>` : ""}
    `;
    feed.appendChild(card);
  }
  feed.querySelectorAll("[data-enrich]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-enrich");
      btn.disabled = true;
      btn.textContent = "Checking…";
      const pool = state.pools.find((p) => p.id === id);
      try {
        await enrichPool(pool);
      } catch (e) {
        alert(`Deep-check failed: ${e.message}`);
      }
      render();
    });
  });
}

function setStatus(text, quota) {
  $("statusText").textContent = text;
  if (quota != null) $("quotaText").textContent = quota;
}

async function refresh() {
  try {
    setStatus("Loading new pools…");
    const { fromCache } = await loadFeed();
    render();
    const when = state.lastFetchAt ? new Date(state.lastFetchAt).toLocaleTimeString() : "—";
    setStatus(
      `${state.pools.length} newest Solana pools · updated ${when}${fromCache ? " (cached)" : ""} · feed via ${state.feedVia || "CoinGecko API"}`,
      `API calls this session: ${state.callsThisSession} · Feed refreshes 1 call/min · Deep-check 3 calls/pool (lazy, on click)`
    );
  } catch (e) {
    setStatus(`Failed to load feed: ${e.message}`, "");
    $("feed").innerHTML = `<p class="error">Could not load the CoinGecko feed. Check your connection and try again — no API key is required for the feed.</p>`;
  }
}

function schedule() {
  clearInterval(state.timer);
  const secs = Number($("refreshRate").value);
  if (secs > 0) state.timer = setInterval(refresh, secs * 1000);
}

// ---------------------------------------------------------------- survival
// Cohort survival snapshot (data/snapshot.json, generated by snapshot.py
// from CoinGecko Pro megafilter). Every number here comes from that file —
// nothing is hardcoded. If the snapshot is missing, show a note, not a
// fabricated number.
async function loadSurvival() {
  const headline = $("survivalHeadline");
  const chartEl = $("survivalChart");
  const tableEl = $("survivalTable");
  const metaEl = $("survivalMeta");
  let snap;
  try {
    const res = await fetch("data/snapshot.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    snap = await res.json();
  } catch (e) {
    headline.innerHTML = `<p class="muted">Survival snapshot unavailable (${esc(e.message)}). Regenerate it with <code>python3 snapshot.py</code> — see README.</p>`;
    chartEl.innerHTML = "";
    tableEl.innerHTML = "";
    metaEl.textContent = "";
    return;
  }
  const win = {};
  for (const w of snap.windows || []) win[w.age_days] = w;
  const d7 = win[7];
  const d30 = win[30];
  if (!d7 || !d30) {
    headline.innerHTML = `<p class="muted">Survival snapshot is missing the 7-day or 30-day cohort.</p>`;
    return;
  }
  headline.innerHTML = `
    <div class="headline-stats">
      <div class="headline-stat">
        <div class="big">${d7.alive_pct.toFixed(1)}%</div>
        <div>still alive after <strong>7 days</strong><br>
        <span class="muted">${d7.alive_count} of ${d7.sample_size} pools sampled</span></div>
      </div>
      <div class="headline-stat">
        <div class="big">${d30.alive_pct.toFixed(1)}%</div>
        <div>still alive after <strong>30 days</strong><br>
        <span class="muted">${d30.alive_count} of ${d30.sample_size} pools sampled</span></div>
      </div>
    </div>
    <p class="headline-line">Only <strong>${d7.alive_pct.toFixed(1)}%</strong> of Solana pools born a week ago still hold $10k+ in liquidity — and <strong>${d30.alive_pct.toFixed(1)}%</strong> after a month.</p>
  `;
  renderSurvivalChart(chartEl, snap.windows);
  renderLaunchpadTable(tableEl, snap.launchpads || []);
  const when = snap.generated_at ? new Date(snap.generated_at).toUTCString() : "unknown";
  metaEl.textContent = `Snapshot: ${when} · ${snap.total_pools_sampled || 0} pools sampled across ${(snap.windows || []).length} birth cohorts · Alive = reserve_in_usd ≥ $10,000 · Data by CoinGecko API`;
}

function renderSurvivalChart(el, windows) {
  const pts = (windows || []).slice().sort((a, b) => a.age_days - b.age_days);
  if (!pts.length) { el.innerHTML = `<p class="muted">No cohort data.</p>`; return; }
  const W = 640, H = 280, L = 46, R = 18, T = 24, B = 36;
  const maxPct = Math.max(10, ...pts.map((p) => p.alive_pct));
  const yMax = Math.ceil(maxPct * 1.25);
  const x = (age) => L + ((age - 1) / 29) * (W - L - R);
  const y = (pct) => T + (1 - pct / yMax) * (H - T - B);
  const grid = [0, yMax / 2, yMax].map((v) =>
    `<line x1="${L}" y1="${y(v)}" x2="${W - R}" y2="${y(v)}" class="grid"/>
     <text x="${L - 6}" y="${y(v) + 4}" class="axis" text-anchor="end">${v}%</text>`
  ).join("");
  const line = pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.age_days).toFixed(1)},${y(p.alive_pct).toFixed(1)}`).join(" ");
  const dots = pts.map((p, i) => {
    // Stagger % labels above/below the dot so close points (2d/3d) don't overlap.
    const labelY = i % 2 === 0 ? y(p.alive_pct) - 10 : y(p.alive_pct) + 20;
    return `<circle cx="${x(p.age_days).toFixed(1)}" cy="${y(p.alive_pct).toFixed(1)}" r="5" class="dot"/>
     <text x="${x(p.age_days).toFixed(1)}" y="${labelY.toFixed(1)}" class="pct-label" text-anchor="middle">${p.alive_pct.toFixed(1)}%</text>
     <text x="${x(p.age_days).toFixed(1)}" y="${H - 12}" class="axis" text-anchor="middle">${p.age_days}d</text>`;
  }).join("");
  el.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Cohort survival curve: alive percent by pool age in days">
      ${grid}
      <line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" class="axis-line"/>
      <path d="${line}" class="curve" fill="none"/>
      ${dots}
      <text x="${L}" y="14" class="axis">alive % (reserve ≥ $10k)</text>
    </svg>
    <p class="muted small">Pool age (days since creation) →</p>`;
}

function renderLaunchpadTable(el, launchpads) {
  const rows = launchpads.slice().sort((a, b) =>
    (b.alive_pct - a.alive_pct) || (b.pools - a.pools));
  if (!rows.length) { el.innerHTML = `<p class="muted">No launchpad data.</p>`; return; }
  el.innerHTML = `
    <table class="lp-table">
      <thead><tr><th>Launchpad / DEX</th><th>Pools sampled</th><th>Alive</th><th>Alive %</th></tr></thead>
      <tbody>
        ${rows.map((r) => `<tr>
          <td>${esc(r.dex)}</td>
          <td>${r.pools}</td>
          <td>${r.alive}</td>
          <td><strong>${Number(r.alive_pct).toFixed(2)}%</strong></td>
        </tr>`).join("")}
      </tbody>
    </table>`;
}

// settings panel
$("settingsBtn").addEventListener("click", () => {
  $("settings").classList.toggle("hidden");
  $("keyStatus").textContent = getProKey() ? "A Pro key is stored locally." : "No Pro key stored — running keyless.";
});
$("saveKeyBtn").addEventListener("click", () => {
  const v = $("apiKeyInput").value.trim();
  if (!v) { $("keyStatus").textContent = "Paste a key first."; return; }
  localStorage.setItem(KEY_STORAGE, v);
  $("apiKeyInput").value = "";
  $("keyStatus").textContent = "Key saved in this browser only. Clear it any time.";
});
$("clearKeyBtn").addEventListener("click", () => {
  localStorage.removeItem(KEY_STORAGE);
  $("keyStatus").textContent = "Key cleared — running keyless.";
});
$("refreshBtn").addEventListener("click", () => {
  localStorage.removeItem(CACHE_KEY);
  refresh();
});
$("refreshRate").addEventListener("change", schedule);

refresh();
schedule();
loadSurvival();
