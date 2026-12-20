// SubnetPulse core analytics — pure functions, no dependencies.
// A "snapshot" is an array of subnet records:
// { netuid, name, emissionTaoPerDay, alphaPriceTao, taoIn, alphaIn,
//   miners, validators, registrationsPerDay }
// Fields mirror what public Bittensor explorers expose; any subset works,
// missing fields are treated as unknown rather than zero where it matters.

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function normalizeSnapshot(rows) {
  if (!Array.isArray(rows)) throw new Error('snapshot must be a JSON array of subnet records');
  return rows.map((r, i) => {
    const netuid = num(r.netuid ?? r.netUid ?? r.id);
    if (netuid === null) throw new Error(`record ${i}: missing numeric netuid`);
    return {
      netuid,
      name: String(r.name ?? `Subnet ${netuid}`),
      emissionTaoPerDay: num(r.emissionTaoPerDay ?? r.emission),
      // Fraction of network emission (0-1), e.g. metagraph.sh `emission_share`.
      emissionShare: num(r.emissionShare ?? r.emission_share),
      alphaPriceTao: num(r.alphaPriceTao ?? r.alphaPrice ?? r.price ?? r.alpha_price_tao),
      taoIn: num(r.taoIn ?? r.tao_in_pool_tao),
      alphaIn: num(r.alphaIn ?? r.alpha_in_pool),
      miners: num(r.miners ?? r.miner_count),
      validators: num(r.validators ?? r.validator_count),
      registrationsPerDay: num(r.registrationsPerDay ?? r.registrations),
    };
  });
}

function mean(xs) { return xs.reduce((a, b) => a + b, 0) / xs.length; }
function stdev(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

// Health score 0-100 from four transparent components. Weights are
// documented in README; this is a triage signal, not investment advice.
export function healthScore(subnet, ctx) {
  const parts = [];
  // Emission share: log-scaled so the biggest subnet does not flatten the rest.
  const emissionValue = subnet.emissionTaoPerDay ?? subnet.emissionShare;
  if (emissionValue !== null && ctx.maxEmission > 0) {
    const v = Math.log1p(emissionValue) / Math.log1p(ctx.maxEmission);
    parts.push({ key: 'emission', weight: 0.35, value: v });
  }
  // Liquidity depth: TAO locked in the subnet pool, log-scaled.
  if (subnet.taoIn !== null && ctx.maxTaoIn > 0) {
    const v = Math.log1p(subnet.taoIn) / Math.log1p(ctx.maxTaoIn);
    parts.push({ key: 'liquidity', weight: 0.30, value: v });
  }
  // Participation: miners + validators vs the busiest subnet.
  const participants = (subnet.miners ?? 0) + (subnet.validators ?? 0);
  if ((subnet.miners !== null || subnet.validators !== null) && ctx.maxParticipants > 0) {
    parts.push({ key: 'participation', weight: 0.20, value: participants / ctx.maxParticipants });
  }
  // Validator decentralisation proxy: more validators, capped at 64.
  if (subnet.validators !== null) {
    parts.push({ key: 'validators', weight: 0.15, value: Math.min(subnet.validators, 64) / 64 });
  }
  if (!parts.length) return { score: null, components: {} };
  const wSum = parts.reduce((a, p) => a + p.weight, 0);
  const score = Math.round(100 * parts.reduce((a, p) => a + p.weight * p.value, 0) / wSum);
  const components = Object.fromEntries(parts.map((p) => [p.key, Math.round(100 * p.value)]));
  return { score, components };
}

export function analyzeSnapshot(rows, { taoPriceUsd = null } = {}) {
  const subnets = normalizeSnapshot(rows);
  const emissions = subnets.map((s) => s.emissionTaoPerDay).filter((v) => v !== null);
  const totalEmission = emissions.reduce((a, b) => a + b, 0);
  const ctx = {
    maxEmission: Math.max(0, ...subnets.map((s) => s.emissionTaoPerDay ?? s.emissionShare ?? 0)),
    maxTaoIn: Math.max(0, ...subnets.map((s) => s.taoIn ?? 0)),
    maxParticipants: Math.max(0, ...subnets.map((s) => (s.miners ?? 0) + (s.validators ?? 0))),
  };
  const enriched = subnets.map((s) => {
    const { score, components } = healthScore(s, ctx);
    return {
      ...s,
      emissionSharePct: s.emissionTaoPerDay !== null && totalEmission > 0
        ? +(100 * s.emissionTaoPerDay / totalEmission).toFixed(3)
        : s.emissionShare !== null ? +(100 * s.emissionShare).toFixed(3) : null,
      emissionUsdPerDay: s.emissionTaoPerDay !== null && taoPriceUsd
        ? +(s.emissionTaoPerDay * taoPriceUsd).toFixed(2) : null,
      healthScore: score,
      healthComponents: components,
    };
  });
  const ranked = [...enriched].sort((a, b) =>
    (b.emissionSharePct ?? -1) - (a.emissionSharePct ?? -1));
  ranked.forEach((s, i) => { s.emissionRank = i + 1; });
  // Concentration: top-N emission share, Herfindahl index, the effective
  // number of subnets (1/HHI: how many equal-sized subnets this distribution
  // behaves like) and the Nakamoto coefficient (fewest top subnets whose
  // combined emission share exceeds 50%). Null when no share data exists.
  const shares = enriched.map((s) => (s.emissionSharePct ?? 0) / 100);
  const hhi = shares.reduce((a, x) => a + x * x, 0);
  const topSharePct = (n) => +ranked.slice(0, n)
    .reduce((a, s) => a + (s.emissionSharePct ?? 0), 0).toFixed(2);
  let cumulative = 0, nakamotoCoefficient = null;
  for (let i = 0; i < ranked.length; i++) {
    cumulative += ranked[i].emissionSharePct ?? 0;
    if (cumulative > 50) { nakamotoCoefficient = i + 1; break; }
  }
  return {
    subnetCount: enriched.length,
    totalEmissionTaoPerDay: +totalEmission.toFixed(4),
    taoPriceUsd,
    concentration: {
      top1SharePct: topSharePct(1),
      top5SharePct: topSharePct(5),
      top10SharePct: topSharePct(10),
      hhi: +hhi.toFixed(4),
      effectiveSubnets: hhi > 0 ? +(1 / hhi).toFixed(1) : null,
      nakamotoCoefficient,
    },
    subnets: ranked,
  };
}

// CSV export of a ranked report, for spreadsheets / cron pipelines.
// RFC 4180 quoting: fields containing comma, quote or newline are quoted
// and inner quotes doubled; unknown (null) values become empty fields.
export function reportToCsv(report) {
  const cols = [
    ['rank', (s) => s.emissionRank],
    ['netuid', (s) => s.netuid],
    ['name', (s) => s.name],
    ['emission_tao_per_day', (s) => s.emissionTaoPerDay],
    ['emission_share_pct', (s) => s.emissionSharePct],
    ['emission_usd_per_day', (s) => s.emissionUsdPerDay],
    ['alpha_price_tao', (s) => s.alphaPriceTao],
    ['tao_in_pool', (s) => s.taoIn],
    ['miners', (s) => s.miners],
    ['validators', (s) => s.validators],
    ['health_score', (s) => s.healthScore],
  ];
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    const str = String(v);
    return /[",\n\r]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
  };
  const lines = [cols.map(([h]) => h).join(',')];
  for (const s of report.subnets) lines.push(cols.map(([, get]) => esc(get(s))).join(','));
  return lines.join('\n') + '\n';
}

// Transparent triage severity (0-100) per anomaly, so alert consumers see
// the worst first instead of snapshot order. Base reflects how directly the
// signal threatens a subnet; magnitude above the detection threshold adds
// up to the cap. Levels: >=80 critical, >=60 high, >=40 medium, else low.
export function anomalySeverity(a) {
  const mag = Math.abs(a.changePct ?? 0);
  let score;
  switch (a.type) {
    case 'missing-subnet': score = 80; break;
    case 'validator-drop': score = 45 + mag / 2; break;
    case 'emission-swing': score = 40 + mag / 2; break;
    case 'alpha-price-swing': score = 35 + mag / 2; break;
    case 'emission-outlier': score = 50 + Math.max(0, (a.zScore ?? 3) - 3) * 15; break;
    case 'new-subnet': score = 30; break;
    default: score = 40;
  }
  const severity = Math.min(100, Math.round(score));
  const level = severity >= 80 ? 'critical' : severity >= 60 ? 'high'
    : severity >= 40 ? 'medium' : 'low';
  return { severity, level };
}

// Compare two snapshots (older -> newer) and flag consensus/economic
// anomalies: large emission swings, alpha price crashes, validator drops,
// and subnets that appeared or disappeared. Returned worst-first.
export function diffSnapshots(beforeRows, afterRows, thresholds = {}) {
  const t = { emissionSwingPct: 50, priceSwingPct: 40, validatorDropPct: 25, ...thresholds };
  const before = new Map(normalizeSnapshot(beforeRows).map((s) => [s.netuid, s]));
  const after = new Map(normalizeSnapshot(afterRows).map((s) => [s.netuid, s]));
  const anomalies = [];
  const pctChange = (a, b) => (a === null || b === null || a === 0) ? null : 100 * (b - a) / a;

  for (const [netuid, cur] of after) {
    const prev = before.get(netuid);
    if (!prev) { anomalies.push({ netuid, name: cur.name, type: 'new-subnet', detail: 'appeared in newer snapshot' }); continue; }
    const e = pctChange(prev.emissionTaoPerDay, cur.emissionTaoPerDay);
    const eShare = e === null ? pctChange(prev.emissionShare, cur.emissionShare) : null;
    if (e !== null && Math.abs(e) >= t.emissionSwingPct) {
      anomalies.push({ netuid, name: cur.name, type: 'emission-swing', changePct: +e.toFixed(1),
        detail: `emission ${prev.emissionTaoPerDay} -> ${cur.emissionTaoPerDay} TAO/day` });
    } else if (eShare !== null && Math.abs(eShare) >= t.emissionSwingPct) {
      anomalies.push({ netuid, name: cur.name, type: 'emission-swing', changePct: +eShare.toFixed(1),
        detail: `emission share ${(100 * prev.emissionShare).toFixed(3)}% -> ${(100 * cur.emissionShare).toFixed(3)}%` });
    }
    const p = pctChange(prev.alphaPriceTao, cur.alphaPriceTao);
    if (p !== null && Math.abs(p) >= t.priceSwingPct) {
      anomalies.push({ netuid, name: cur.name, type: 'alpha-price-swing', changePct: +p.toFixed(1),
        detail: `alpha price ${prev.alphaPriceTao} -> ${cur.alphaPriceTao} TAO` });
    }
    const v = pctChange(prev.validators, cur.validators);
    if (v !== null && v <= -t.validatorDropPct) {
      anomalies.push({ netuid, name: cur.name, type: 'validator-drop', changePct: +v.toFixed(1),
        detail: `validators ${prev.validators} -> ${cur.validators}` });
    }
  }
  for (const [netuid, prev] of before) {
    if (!after.has(netuid)) {
      anomalies.push({ netuid, name: prev.name, type: 'missing-subnet', detail: 'present before, absent now' });
    }
  }
  // Cross-sectional outlier: emission z-score within the newer snapshot.
  const vals = [...after.values()].map((s) => s.emissionTaoPerDay).filter((v) => v !== null);
  if (vals.length >= 5) {
    const m = mean(vals), sd = stdev(vals);
    if (sd > 0) {
      for (const s of after.values()) {
        if (s.emissionTaoPerDay === null) continue;
        const z = (s.emissionTaoPerDay - m) / sd;
        if (z >= 3) anomalies.push({ netuid: s.netuid, name: s.name, type: 'emission-outlier',
          changePct: null, zScore: +z.toFixed(2),
          detail: `emission z-score ${z.toFixed(2)} vs peers` });
      }
    }
  }
  for (const a of anomalies) Object.assign(a, anomalySeverity(a));
  anomalies.sort((x, y) => y.severity - x.severity || x.netuid - y.netuid);
  return anomalies;
}

// Trend across 2+ snapshots (oldest -> newest, e.g. daily `live --save`
// files): per-subnet emission-share and health movement, biggest movers
// first. Pure and offline; subnets absent from the first/last snapshot are
// reported as new/gone instead of being silently dropped.
export function trendSnapshots(snapshotList) {
  if (!Array.isArray(snapshotList) || snapshotList.length < 2) {
    throw new Error('trend needs at least two snapshots (oldest first)');
  }
  const reports = snapshotList.map((rows) => analyzeSnapshot(rows));
  const byNetuid = new Map();
  reports.forEach((report, i) => {
    for (const s of report.subnets) {
      if (!byNetuid.has(s.netuid)) byNetuid.set(s.netuid, { netuid: s.netuid, name: s.name, series: [] });
      const entry = byNetuid.get(s.netuid);
      entry.name = s.name;
      entry.series[i] = { sharePct: s.emissionSharePct, healthScore: s.healthScore };
    }
  });
  const last = reports.length - 1;
  const movers = [...byNetuid.values()].map((e) => {
    const firstPt = e.series[0] ?? null;
    const lastPt = e.series[last] ?? null;
    const shareChangePp = firstPt?.sharePct != null && lastPt?.sharePct != null
      ? +(lastPt.sharePct - firstPt.sharePct).toFixed(3) : null;
    const healthChange = firstPt?.healthScore != null && lastPt?.healthScore != null
      ? lastPt.healthScore - firstPt.healthScore : null;
    const direction = !firstPt ? 'new' : !lastPt ? 'gone'
      : shareChangePp === null || Math.abs(shareChangePp) < 0.001 ? 'flat'
      : shareChangePp > 0 ? 'rising' : 'falling';
    return {
      netuid: e.netuid,
      name: e.name,
      appearances: e.series.filter(Boolean).length,
      firstSharePct: firstPt?.sharePct ?? null,
      lastSharePct: lastPt?.sharePct ?? null,
      shareChangePp,
      shareChangePct: shareChangePp !== null && firstPt.sharePct > 0
        ? +(100 * shareChangePp / firstPt.sharePct).toFixed(1) : null,
      firstHealth: firstPt?.healthScore ?? null,
      lastHealth: lastPt?.healthScore ?? null,
      healthChange,
      direction,
    };
  }).sort((a, b) => Math.abs(b.shareChangePp ?? -1) - Math.abs(a.shareChangePp ?? -1));
  return { snapshotCount: reports.length, movers };
}

// Per-subnet drill-down across 1+ snapshots (oldest -> newest): the full
// series for one netuid (rank, share, health, alpha price, validators,
// pool depth) plus first->last changes and share min/max. Snapshots where
// the subnet is absent stay as explicit null points, never interpolated,
// so gaps in saved data are visible instead of silently smoothed over.
export function subnetHistory(snapshotList, netuid) {
  if (!Array.isArray(snapshotList) || !snapshotList.length) {
    throw new Error('subnet history needs at least one snapshot');
  }
  const id = num(netuid);
  if (id === null) throw new Error('netuid must be numeric');
  const series = snapshotList.map((rows, i) => {
    const s = analyzeSnapshot(rows).subnets.find((x) => x.netuid === id);
    if (!s) return { index: i, present: false };
    return {
      index: i, present: true, name: s.name,
      emissionRank: s.emissionRank, emissionSharePct: s.emissionSharePct,
      emissionTaoPerDay: s.emissionTaoPerDay, healthScore: s.healthScore,
      alphaPriceTao: s.alphaPriceTao, taoIn: s.taoIn,
      miners: s.miners, validators: s.validators,
    };
  });
  const present = series.filter((p) => p.present);
  if (!present.length) throw new Error(`netuid ${id} not found in any snapshot`);
  const first = present[0], last = present.at(-1);
  const delta = (key, digits = 3) => first[key] != null && last[key] != null
    ? +(last[key] - first[key]).toFixed(digits) : null;
  const shares = present.map((p) => p.emissionSharePct).filter((v) => v !== null);
  return {
    netuid: id,
    name: last.name,
    snapshotCount: series.length,
    appearances: present.length,
    series,
    change: {
      sharePp: delta('emissionSharePct'),
      rank: first.emissionRank - last.emissionRank, // positive = climbed
      health: delta('healthScore', 0),
      alphaPricePct: first.alphaPriceTao > 0 && last.alphaPriceTao != null
        ? +(100 * (last.alphaPriceTao - first.alphaPriceTao) / first.alphaPriceTao).toFixed(1) : null,
      validators: delta('validators', 0),
    },
    shareRangePct: shares.length
      ? { min: Math.min(...shares), max: Math.max(...shares) } : null,
  };
}

// Map a metagraph.sh economics payload (public, no API key:
// GET https://api.metagraph.sh/api/v1/economics) into snapshot rows.
// Pure function so it is unit-testable offline with a recorded shape.
export function fromMetagraphEconomics(payload) {
  const data = payload?.data ?? payload;
  const subnets = data?.subnets;
  if (!Array.isArray(subnets)) throw new Error('unexpected metagraph.sh payload: data.subnets missing');
  const rows = subnets.map((s) => ({
    netuid: s.netuid,
    name: s.name,
    emissionShare: s.emission_share ?? null,
    alphaPriceTao: s.alpha_price_tao ?? null,
    taoIn: s.tao_in_pool_tao ?? null,
    alphaIn: s.alpha_in_pool ?? null,
    miners: s.miner_count ?? null,
    validators: s.validator_count ?? null,
  }));
  return {
    rows,
    taoPriceUsd: num(data?.tao_usd?.usd_per_tao),
    generatedAt: data?.generated_at ?? null,
    block: num(data?.chain_state?.block),
  };
}
