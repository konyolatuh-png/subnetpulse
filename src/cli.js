#!/usr/bin/env node
// SubnetPulse CLI
//   node src/cli.js analyze data/sample-snapshot.json [--live-price] [--json|--csv] [--top N]
//   node src/cli.js live [--json|--csv] [--top N] [--save snapshot.json]
//   node src/cli.js diff data/sample-snapshot.json data/sample-snapshot-next.json [--json] [--fail-on-anomaly] [--webhook URL] [--min-severity N]
//   node src/cli.js trend day1.json day2.json [day3.json ...] [--json] [--top N]
//   node src/cli.js subnet <netuid> day1.json [day2.json ...] [--json]
// diff --fail-on-anomaly exits 2 when anomalies are found, for cron/alert scripts.
// --webhook (or env SUBNETPULSE_WEBHOOK) POSTs a Discord/Slack-style alert
// when anomalies exist; the URL is a secret, prefer the env var.
import { readFile, writeFile } from 'node:fs/promises';
import { analyzeSnapshot, diffSnapshots, fromMetagraphEconomics, reportToCsv, subnetHistory, trendSnapshots } from './analytics.js';
import { sendWebhookAlert } from './alerts.js';

async function loadJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function fetchTaoPriceUsd() {
  try {
    const res = await fetch(
      'https://api.coingecko.com/api/v3/simple/price?ids=bittensor&vs_currencies=usd',
      { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.bittensor?.usd ?? null;
  } catch {
    return null; // offline / rate-limited: report in TAO only
  }
}

function printTable(report, top = Infinity) {
  console.log(`Subnets: ${report.subnetCount}` +
    (report.totalEmissionTaoPerDay ? `  Total emission: ${report.totalEmissionTaoPerDay} TAO/day` : '') +
    (report.taoPriceUsd ? `  TAO: $${report.taoPriceUsd}` : '  (TAO price unavailable)'));
  const c = report.concentration;
  console.log(`Concentration: top-1 ${c.top1SharePct}%  top-5 ${c.top5SharePct}%  top-10 ${c.top10SharePct}%  HHI ${c.hhi}` +
    (c.effectiveSubnets !== null ? `  effective subnets ${c.effectiveSubnets}` : '') +
    (c.nakamotoCoefficient !== null ? `  Nakamoto ${c.nakamotoCoefficient}` : '') + '\n');
  const head = ['#', 'NetUID', 'Name', 'Emission τ/d', 'Share %', 'USD/day', 'Health'];
  const rows = report.subnets.slice(0, top).map((s) => [
    s.emissionRank, s.netuid, s.name.slice(0, 24),
    s.emissionTaoPerDay ?? '-', s.emissionSharePct ?? '-',
    s.emissionUsdPerDay ?? '-', s.healthScore ?? '-',
  ]);
  const widths = head.map((h, i) => Math.max(String(h).length, ...rows.map((r) => String(r[i]).length)));
  const line = (r) => r.map((c, i) => String(c).padEnd(widths[i])).join('  ');
  console.log(line(head));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  rows.forEach((r) => console.log(line(r)));
}

const [cmd, ...args] = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const top = Number(opt('--top')) > 0 ? Number(opt('--top')) : Infinity;
const files = args.filter((a, i) => !a.startsWith('--') && !['--top', '--save', '--webhook', '--min-severity'].includes(args[i - 1]));

if (cmd === 'analyze' && files[0]) {
  const rows = await loadJson(files[0]);
  const taoPriceUsd = flags.has('--live-price') ? await fetchTaoPriceUsd() : null;
  const report = analyzeSnapshot(rows, { taoPriceUsd });
  if (flags.has('--csv')) process.stdout.write(reportToCsv({ ...report, subnets: report.subnets.slice(0, top) }));
  else if (flags.has('--json')) console.log(JSON.stringify(report, null, 2));
  else printTable(report, top);
} else if (cmd === 'live') {
  // Live Finney subnet economics from the public metagraph.sh API (no key).
  const res = await fetch('https://api.metagraph.sh/api/v1/economics?limit=200',
    { signal: AbortSignal.timeout(15000) });
  if (!res.ok) { console.error(`metagraph.sh HTTP ${res.status}`); process.exit(1); }
  const { rows, taoPriceUsd, generatedAt, block } = fromMetagraphEconomics(await res.json());
  const save = opt('--save');
  if (save) { await writeFile(save, JSON.stringify(rows, null, 2)); console.error(`saved ${rows.length} subnets to ${save}`); }
  const report = analyzeSnapshot(rows, { taoPriceUsd });
  if (flags.has('--csv')) process.stdout.write(reportToCsv({ ...report, subnets: report.subnets.slice(0, top) }));
  else if (flags.has('--json')) console.log(JSON.stringify({ source: 'metagraph.sh', generatedAt, block, ...report }, null, 2));
  else { console.log(`Live Finney data via metagraph.sh · generated ${generatedAt} · block ${block}`); printTable(report, top); }
} else if (cmd === 'diff' && files[0] && files[1]) {
  const minSeverity = Number(opt('--min-severity')) || 0;
  const anomalies = diffSnapshots(await loadJson(files[0]), await loadJson(files[1]))
    .filter((a) => a.severity >= minSeverity);
  if (flags.has('--json')) {
    console.log(JSON.stringify({ anomalyCount: anomalies.length, anomalies }, null, 2));
  } else {
    if (!anomalies.length) console.log('No anomalies above thresholds.');
    for (const a of anomalies) {
      console.log(`[${a.level} ${a.severity}] [${a.type}] netuid ${a.netuid} ${a.name}: ${a.detail}` +
        (a.changePct !== null && a.changePct !== undefined ? ` (${a.changePct > 0 ? '+' : ''}${a.changePct}%)` : ''));
    }
  }
  // Webhook alert (Discord/Slack-style); only fires when anomalies exist.
  const webhook = opt('--webhook') || process.env.SUBNETPULSE_WEBHOOK;
  if (webhook && anomalies.length) {
    try {
      const r = await sendWebhookAlert(webhook, anomalies);
      console.error(`webhook alert sent (${r.anomalyCount} anomalies, HTTP ${r.status})`);
    } catch (e) {
      console.error(`webhook alert failed: ${e.message}`);
      process.exitCode = 1;
    }
  }
  // Cron/alert mode: non-zero exit so a scheduler can notify on anomalies.
  if (flags.has('--fail-on-anomaly') && anomalies.length) process.exitCode = 2;
} else if (cmd === 'trend' && files.length >= 2) {
  // Biggest emission-share movers across 2+ snapshots, oldest first.
  const trend = trendSnapshots(await Promise.all(files.map(loadJson)));
  if (flags.has('--json')) {
    console.log(JSON.stringify({ ...trend, movers: trend.movers.slice(0, top) }, null, 2));
  } else {
    console.log(`Trend across ${trend.snapshotCount} snapshots (biggest share movers first)\n`);
    for (const m of trend.movers.slice(0, top)) {
      const share = m.firstSharePct === null || m.lastSharePct === null
        ? m.direction
        : `${m.firstSharePct}% -> ${m.lastSharePct}% (${m.shareChangePp >= 0 ? '+' : ''}${m.shareChangePp}pp)`;
      const health = m.healthChange === null ? '' : `  health ${m.firstHealth} -> ${m.lastHealth}`;
      console.log(`netuid ${m.netuid} ${m.name.slice(0, 24)}: ${share}${health}  [${m.direction}]`);
    }
  }
} else if (cmd === 'subnet' && files.length >= 2) {
  // Per-subnet drill-down: first positional is the netuid, rest are snapshots.
  const [netuid, ...snapFiles] = files;
  const history = subnetHistory(await Promise.all(snapFiles.map(loadJson)), Number(netuid));
  if (flags.has('--json')) {
    console.log(JSON.stringify(history, null, 2));
  } else {
    console.log(`netuid ${history.netuid} ${history.name} — ${history.appearances}/${history.snapshotCount} snapshots\n`);
    for (const pt of history.series) {
      console.log(pt.present
        ? `#${pt.index + 1} rank ${pt.emissionRank}  share ${pt.emissionSharePct ?? '-'}%  health ${pt.healthScore ?? '-'}  alpha ${pt.alphaPriceTao ?? '-'} TAO  validators ${pt.validators ?? '-'}  pool ${pt.taoIn ?? '-'} TAO`
        : `#${pt.index + 1} absent`);
    }
    const c = history.change;
    console.log(`\nChange first->last: share ${c.sharePp ?? '-'}pp  rank ${c.rank >= 0 ? '+' : ''}${c.rank}  health ${c.health ?? '-'}  alpha ${c.alphaPricePct ?? '-'}%  validators ${c.validators ?? '-'}` +
      (history.shareRangePct ? `  share range ${history.shareRangePct.min}%-${history.shareRangePct.max}%` : ''));
  }
} else {
  console.log('Usage:\n  node src/cli.js live [--top N] [--json|--csv] [--save snapshot.json]\n  node src/cli.js analyze <snapshot.json> [--live-price] [--json|--csv] [--top N]\n  node src/cli.js diff <before.json> <after.json> [--json] [--fail-on-anomaly] [--webhook URL] [--min-severity N]\n  node src/cli.js trend <oldest.json> <newer.json> [...] [--json] [--top N]\n  node src/cli.js subnet <netuid> <snapshot.json> [...] [--json]');
  process.exitCode = cmd ? 1 : 0;
}
