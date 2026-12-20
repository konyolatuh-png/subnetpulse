import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSnapshot, diffSnapshots, normalizeSnapshot, reportToCsv, subnetHistory, trendSnapshots } from '../src/analytics.js';
import { formatAnomalyAlert, sendWebhookAlert } from '../src/alerts.js';

const sample = [
  { netuid: 1, name: 'A', emissionTaoPerDay: 100, alphaPriceTao: 0.05, taoIn: 10000, miners: 200, validators: 64 },
  { netuid: 2, name: 'B', emissionTaoPerDay: 50, alphaPriceTao: 0.02, taoIn: 4000, miners: 100, validators: 32 },
  { netuid: 3, name: 'C', emissionTaoPerDay: 50, alphaPriceTao: 0.01, taoIn: 1000, miners: 50, validators: 16 },
];

test('normalize rejects records without netuid', () => {
  assert.throws(() => normalizeSnapshot([{ name: 'x' }]), /netuid/);
});

test('analyze ranks by emission and computes shares', () => {
  const r = analyzeSnapshot(sample, { taoPriceUsd: 200 });
  assert.equal(r.subnetCount, 3);
  assert.equal(r.totalEmissionTaoPerDay, 200);
  assert.equal(r.subnets[0].netuid, 1);
  assert.equal(r.subnets[0].emissionSharePct, 50);
  assert.equal(r.subnets[0].emissionUsdPerDay, 20000);
  assert.equal(r.concentration.top5SharePct, 100);
  assert.equal(r.concentration.top1SharePct, 50);
  assert.equal(r.concentration.top10SharePct, 100);
  assert.equal(r.concentration.hhi, 0.375); // .5^2+.25^2+.25^2
  assert.equal(r.concentration.effectiveSubnets, 2.7); // 1/0.375
  assert.equal(r.concentration.nakamotoCoefficient, 2); // 50% alone is not >50%
  // CSV export: header + one row per subnet, RFC 4180 quoting for names.
  const csv = reportToCsv(analyzeSnapshot(
    [{ netuid: 7, name: 'Comma, "Quoted"', emissionTaoPerDay: 10, validators: 3 }]));
  const lines = csv.trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^rank,netuid,name,emission_tao_per_day,/);
  assert.match(lines[1], /^1,7,"Comma, ""Quoted""",10,100,,/);
  // Trend across snapshots: biggest share mover first, new/gone labelled.
  const later = [
    { netuid: 1, name: 'A', emissionTaoPerDay: 50, taoIn: 10000, miners: 200, validators: 64 },
    { netuid: 2, name: 'B', emissionTaoPerDay: 150, taoIn: 4000, miners: 100, validators: 32 },
    { netuid: 9, name: 'D', emissionTaoPerDay: 10, validators: 8 },
  ];
  const trend = trendSnapshots([sample, later]);
  assert.equal(trend.snapshotCount, 2);
  assert.equal(trend.movers[0].netuid, 2); // 25% -> ~71.4% share
  assert.equal(trend.movers[0].direction, 'rising');
  assert.ok(trend.movers[0].shareChangePp > 40);
  assert.equal(trend.movers.find((m) => m.netuid === 1).direction, 'falling');
  assert.equal(trend.movers.find((m) => m.netuid === 9).direction, 'new');
  assert.equal(trend.movers.find((m) => m.netuid === 3).direction, 'gone');
  assert.throws(() => trendSnapshots([sample]), /at least two/);
  // Per-subnet drill-down: series, changes, absent snapshots stay explicit.
  const hist = subnetHistory([sample, later], 2);
  assert.equal(hist.name, 'B');
  assert.equal(hist.appearances, 2);
  assert.equal(hist.series[0].emissionSharePct, 25);
  assert.ok(hist.change.sharePp > 40);
  assert.ok(hist.change.rank > 0); // climbed to rank 1
  assert.equal(hist.shareRangePct.min, 25);
  const gone = subnetHistory([sample, later], 3);
  assert.equal(gone.appearances, 1);
  assert.deepEqual(gone.series[1], { index: 1, present: false });
  assert.throws(() => subnetHistory([sample], 99), /not found/);
  assert.throws(() => subnetHistory([], 1), /at least one/);
});

test('health score is bounded and rewards the strongest subnet', () => {
  const r = analyzeSnapshot(sample);
  for (const s of r.subnets) assert.ok(s.healthScore >= 0 && s.healthScore <= 100);
  assert.ok(r.subnets[0].healthScore > r.subnets[2].healthScore);
});

test('diff flags emission swing, validator drop, new and missing subnets', () => {
  const next = [
    { netuid: 1, name: 'A', emissionTaoPerDay: 170, alphaPriceTao: 0.05, validators: 64 },
    { netuid: 2, name: 'B', emissionTaoPerDay: 50, alphaPriceTao: 0.02, validators: 20 },
    { netuid: 9, name: 'D', emissionTaoPerDay: 10, alphaPriceTao: 0.001, validators: 8 },
  ];
  const found = diffSnapshots(sample, next);
  assert.deepEqual(found.map((a) => a.type).sort(),
    ['emission-swing', 'missing-subnet', 'new-subnet', 'validator-drop']);
  // Severity triage: worst first, bounded 0-100, level matches score.
  for (let i = 1; i < found.length; i++) assert.ok(found[i - 1].severity >= found[i].severity);
  assert.equal(found[0].type, 'missing-subnet');
  assert.equal(found[0].severity, 80);
  assert.equal(found[0].level, 'critical');
  assert.equal(found.at(-1).type, 'new-subnet');
  assert.equal(found.at(-1).level, 'low');
  for (const a of found) assert.ok(a.severity >= 0 && a.severity <= 100);
});

test('diff is quiet when nothing moves beyond thresholds', async () => {
  const next = sample.map((s) => ({ ...s, emissionTaoPerDay: s.emissionTaoPerDay * 1.05 }));
  assert.equal(diffSnapshots(sample, next).length, 0);
  // Webhook alerts: silent when clean, Discord/Slack payload when not.
  let calls = 0;
  const stub = async (url, init) => { calls++; stub.last = { url, body: JSON.parse(init.body) }; return { ok: true, status: 204 }; };
  assert.deepEqual(await sendWebhookAlert('https://example.com/hook', [], { fetchImpl: stub }),
    { sent: false, reason: 'no-anomalies' });
  assert.equal(calls, 0);
  const anomalies = [{ type: 'validator-drop', netuid: 2, name: 'B', detail: 'validators 32 -> 20', changePct: -37.5 }];
  const payload = formatAnomalyAlert(anomalies, { generatedAt: '2026-12-19T00:00:00.000Z' });
  assert.equal(payload.content, payload.text);
  assert.match(payload.text, /1 subnet anomaly/);
  assert.match(payload.text, /netuid 2 B.*-37\.5%/);
  const sent = await sendWebhookAlert('https://example.com/hook', anomalies, { fetchImpl: stub });
  assert.equal(sent.sent, true);
  assert.equal(stub.last.body.anomalyCount, 1);
  await assert.rejects(() => sendWebhookAlert('ftp://x', anomalies, { fetchImpl: stub }), /http/);
  await assert.rejects(
    () => sendWebhookAlert('https://example.com/hook', anomalies,
      { fetchImpl: async () => ({ ok: false, status: 500 }) }), /HTTP 500/);
});

import { fromMetagraphEconomics } from '../src/analytics.js';

test('metagraph.sh payload maps to rows and ranks by emission share', () => {
  const payload = { data: {
    generated_at: '2026-12-19T05:30:31.540Z',
    chain_state: { block: 9754479 },
    tao_usd: { usd_per_tao: 171.05 },
    subnets: [
      { netuid: 16, name: 'Small', emission_share: 0.000515, alpha_price_tao: 0.00054,
        tao_in_pool_tao: 82.3, alpha_in_pool: 153121, miner_count: 81, validator_count: 3 },
      { netuid: 64, name: 'Big', emission_share: 0.12, alpha_price_tao: 0.09,
        tao_in_pool_tao: 58900, alpha_in_pool: 661700, miner_count: 255, validator_count: 64 },
    ],
  } };
  const { rows, taoPriceUsd, block } = fromMetagraphEconomics(payload);
  assert.equal(block, 9754479);
  assert.equal(taoPriceUsd, 171.05);
  const r = analyzeSnapshot(rows, { taoPriceUsd });
  assert.equal(r.subnets[0].netuid, 64);
  assert.equal(r.subnets[0].emissionSharePct, 12);
  assert.ok(r.subnets[0].healthScore > r.subnets[1].healthScore);
  assert.throws(() => fromMetagraphEconomics({ data: {} }), /subnets/);
});

test('diff flags emission-share swings when TAO/day is unknown', () => {
  const before = [{ netuid: 1, name: 'A', emissionShare: 0.10, validators: 64 }];
  const after = [{ netuid: 1, name: 'A', emissionShare: 0.04, validators: 64 }];
  const a = diffSnapshots(before, after);
  assert.equal(a.length, 1);
  assert.equal(a[0].type, 'emission-swing');
  assert.equal(a[0].changePct, -60);
});
