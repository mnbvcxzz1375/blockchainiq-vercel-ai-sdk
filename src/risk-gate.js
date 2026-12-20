// Deterministic Pre-Trade Crypto & Macro Risk Gate Engine built on Blockchain IQ x402 data.
// Converts raw brief / event-risk / stablecoins payloads into a reproducible 0-100 risk score,
// regime classification (GREEN / AMBER / RED), event blackout windows, and sizing multiplier.

function safeNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function scoreCoinVolatility(coins, drivers) {
  if (!Array.isArray(coins) || coins.length === 0) return 0;
  let pts = 0;
  const absMoves24h = [];
  let worstDrop24h = 0;
  let worstDrop7d = 0;

  for (const c of coins) {
    const sym = String(c.symbol ?? c.coinId ?? 'UNKNOWN').toUpperCase();
    const d24 = safeNum(c.change24h);
    const d7 = safeNum(c.change7d);
    if (d24 !== null) {
      absMoves24h.push(Math.abs(d24));
      if (d24 < worstDrop24h) worstDrop24h = d24;
      if (Math.abs(d24) >= 8) {
        pts += 14;
        drivers.push({ category: 'volatility', points: 14, detail: `${sym} 24h shock move (${d24.toFixed(2)}%)` });
      } else if (Math.abs(d24) >= 4.5) {
        pts += 7;
        drivers.push({ category: 'volatility', points: 7, detail: `${sym} elevated 24h move (${d24.toFixed(2)}%)` });
      }
    }
    if (d7 !== null && d7 < worstDrop7d) worstDrop7d = d7;
  }

  const avgAbs24h = absMoves24h.length > 0 ? absMoves24h.reduce((a, b) => a + b, 0) / absMoves24h.length : 0;
  if (avgAbs24h >= 5) {
    pts += 12;
    drivers.push({ category: 'breadth', points: 12, detail: `Broad cross-major volatility (avg |24h| = ${avgAbs24h.toFixed(2)}%)` });
  }
  if (worstDrop7d <= -12) {
    pts += 10;
    drivers.push({ category: 'drawdown', points: 10, detail: `7d drawdown stress across majors (worst ${worstDrop7d.toFixed(2)}%)` });
  }
  return Math.min(45, pts);
}

function scoreBiqFlags(flags, drivers) {
  if (!Array.isArray(flags) || flags.length === 0) return 0;
  const pts = Math.min(20, flags.length * 6);
  drivers.push({
    category: 'biq_flags',
    points: pts,
    detail: `${flags.length} native Blockchain IQ risk flag(s): ${flags.slice(0, 3).map((f) => (typeof f === 'string' ? f : f.message ?? f.code ?? JSON.stringify(f))).join('; ')}`,
  });
  return pts;
}

function scoreEvents(events, drivers) {
  if (!Array.isArray(events) || events.length === 0) return { pts: 0, blackouts: [] };
  let pts = 0;
  const blackouts = [];
  for (const ev of events) {
    const imp = safeNum(ev.importance) ?? 2;
    const label = `${ev.date ?? 'upcoming'}${ev.time ? ` ${ev.time} ET` : ''} — ${ev.title ?? ev.category ?? 'Scheduled event'}`;
    if (imp >= 3) {
      pts += 12;
      blackouts.push({ importance: 3, category: ev.category ?? 'Macro', label, source: ev.source ?? null });
    } else if (imp === 2) {
      pts += 5;
    }
  }
  const capped = Math.min(30, pts);
  if (capped > 0) {
    drivers.push({
      category: 'event_risk',
      points: capped,
      detail: `${events.length} scheduled catalyst(s) (${blackouts.length} high-importance tier-3 blackout trigger(s))`,
    });
  }
  return { pts: capped, blackouts };
}

function scoreStablecoins(stablecoins, drivers) {
  if (!Array.isArray(stablecoins) || stablecoins.length === 0) return 0;
  let pts = 0;
  for (const row of stablecoins) {
    if (row.paused === true) {
      pts += 35;
      drivers.push({ category: 'stablecoin_control', points: 35, detail: `CRITICAL: ${row.token} on ${row.chain} reports paused=true` });
    }
    const d7 = safeNum(row.supplyChange?.d7);
    const total = safeNum(row.totalSupply);
    if (d7 !== null && total !== null && total > 0) {
      const pct7d = (d7 / total) * 100;
      if (pct7d <= -2.0) {
        pts += 10;
        drivers.push({ category: 'stablecoin_liquidity', points: 10, detail: `${row.token}/${row.chain} 7d net contraction (${pct7d.toFixed(2)}%)` });
      }
    }
  }
  return Math.min(35, pts);
}

export function evaluateMarketRisk({ brief = null, eventRisk = null, stablecoins = null } = {}) {
  const drivers = [];
  const briefData = brief?.data ?? brief ?? {};
  const eventData = eventRisk?.data ?? eventRisk ?? null;
  const stableList = Array.isArray(stablecoins?.data) ? stablecoins.data : Array.isArray(stablecoins) ? stablecoins : [];

  const mergedEvents = Array.isArray(eventData?.events)
    ? eventData.events
    : Array.isArray(briefData?.events)
      ? briefData.events
      : [];

  const volPts = scoreCoinVolatility(briefData?.coins, drivers);
  const flagPts = scoreBiqFlags(briefData?.flags, drivers);
  const { pts: eventPts, blackouts } = scoreEvents(mergedEvents, drivers);
  const stablePts = scoreStablecoins(stableList, drivers);

  const score = Math.max(0, Math.min(100, Math.round(volPts + flagPts + eventPts + stablePts)));
  let regime = 'GREEN';
  let positionSizeMultiplier = 1.0;
  let action = 'NORMAL_EXECUTION';

  if (score >= 65 || stablePts >= 35) {
    regime = 'RED';
    positionSizeMultiplier = 0.0;
    action = 'HALT_NEW_RISK';
  } else if (score >= 30 || blackouts.length >= 2) {
    regime = 'AMBER';
    positionSizeMultiplier = score >= 48 ? 0.25 : 0.5;
    action = 'REDUCE_SIZE_AND_TIGHTEN_STOPS';
  }

  return {
    asOf: briefData?.asOf ?? new Date().toISOString(),
    score,
    regime,
    action,
    positionSizeMultiplier,
    blackoutCount: blackouts.length,
    blackoutWindows: blackouts,
    drivers,
    summary: `Risk Gate ${regime} (score ${score}/100): ${action}, recommended size multiplier ${positionSizeMultiplier}x, ${blackouts.length} tier-3 blackout event(s), ${drivers.length} active driver(s).`,
  };
}
