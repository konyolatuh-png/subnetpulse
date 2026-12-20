# SubnetPulse

Bittensor subnet health, emission rankings, and consensus-anomaly monitor.
Built for the **2026 Bittensor Global Hackathon — Track 2: Tools and
Infrastructure** (monitoring and analytics: real-time visibility into subnet
health, emissions, rankings, and consensus anomalies).

Zero dependencies. Node.js >= 18 only. No API keys, no wallet, no accounts.

## Why

Subnet owners, validators, and delegators currently stitch together explorer
pages to answer simple questions: *Which subnets are gaining or losing
emission? Is emission concentrating? Did a subnet just lose a third of its
validators or half its alpha price?* SubnetPulse answers those from a single
snapshot file in one command, and diffs two snapshots to surface anomalies
before they become incidents.

## Quick start

```bash
npm test            # 7 unit tests, node:test
npm run demo:live   # LIVE Finney data: all subnets ranked (metagraph.sh, no key)
npm run demo        # ranking table for the bundled sample, live TAO price
npm run demo:diff   # anomaly report between the two bundled samples
npm start           # dashboard at http://localhost:8787
```

## CLI

```bash
node src/cli.js live [--top N] [--json|--csv] [--save snapshot.json]
node src/cli.js analyze <snapshot.json> [--live-price] [--json|--csv] [--top N]
node src/cli.js diff <before.json> <after.json> [--json] [--fail-on-anomaly] [--webhook URL] [--min-severity N]
node src/cli.js trend <oldest.json> <newer.json> [...] [--json] [--top N]
node src/cli.js subnet <netuid> <snapshot.json> [...] [--json]
```

`trend` compares two or more snapshots (oldest first — e.g. daily
`live --save` files) and ranks subnets by emission-share movement in
percentage points, with health-score change and rising/falling/new/gone
labels, so slow drift is visible before it becomes a `diff` anomaly.
`subnet <netuid>` is the per-subnet drill-down over the same saved
snapshots: rank/share/health/alpha/validators/pool per snapshot, explicit
`absent` points where the subnet is missing (never interpolated),
first->last changes, and the share range.

`--csv` exports the ranked report for spreadsheets/pipelines.
`diff --json` emits machine-readable anomalies, and
`diff --fail-on-anomaly` exits 2 when anomalies are found (0 when clean),
so a cron job can alert on subnet incidents without parsing text.
Add `--webhook URL` (or set `SUBNETPULSE_WEBHOOK`) and the same cron run
POSTs a Discord/Slack-style alert (`content` + `text` + structured
anomalies) — but only when anomalies exist, so quiet days stay quiet.
Treat the webhook URL as a secret: use the env var, never commit it.

`live` pulls every Finney subnet (emission share, alpha price, pool reserves,
miner/validator counts, TAO/USD) from the public
[metagraph.sh](https://metagraph.sh/docs/economics) economics API — no key,
no account. `--save` writes a snapshot you can `diff` against tomorrow's to
catch emission-share swings, alpha crashes, and validator drops on real data.
`--live-price` fetches the public TAO/USD price from CoinGecko (no key) and
falls back to TAO-only reporting when offline or rate-limited.

## Snapshot format

A JSON array of subnet records. Field aliases (`emission`, `price`,
`registrations`, `netUid`) are accepted; missing fields are treated as
unknown, not zero.

```json
[{ "netuid": 64, "name": "Example", "emissionTaoPerDay": 210.9,
   "alphaPriceTao": 0.089, "taoIn": 58900, "alphaIn": 661700,
   "miners": 255, "validators": 64, "registrationsPerDay": 21 }]
```

The bundled files in `data/` are **synthetic sample data**, labelled
"(sample)", so the tool runs end-to-end offline. For real numbers use
`live` mode, or point `analyze` at an export from any Bittensor
explorer/indexer (metagraph.sh field names are accepted as aliases).

## What it computes

- **Emission ranking & share** per subnet, in TAO/day and USD/day.
- **Concentration**: top-1/5/10 emission share, Herfindahl index (HHI),
  effective subnet count (1/HHI — how many equal-sized subnets the
  distribution behaves like), and the Nakamoto coefficient (fewest top
  subnets holding >50% of emission).
- **Health score (0-100)** — transparent, documented weights:
  emission 35% (log-scaled), pool liquidity `taoIn` 30% (log-scaled),
  participation (miners+validators) 20%, validator count 15% (capped at 64).
  It is a triage signal, not investment advice.
- **Anomaly detection** between two snapshots (thresholds configurable):
  emission swings >= 50%, alpha-price swings >= 40%, validator drops >= 25%,
  new/missing subnets, and cross-sectional emission outliers (z >= 3).
  Every anomaly carries a transparent **severity score (0-100) and level**
  (critical/high/medium/low) and results come back worst-first, so cron and
  webhook alerts triage themselves; `diff --min-severity N` filters output,
  webhook and the `--fail-on-anomaly` exit code to what actually matters.

## Dashboard

`npm start` serves a local dashboard: ranked table with health bars, anomaly
cards, live TAO price, and a paste-your-own-snapshot analyzer
(`POST /api/analyze`). Your snapshot never leaves the machine; the only
outbound call is the public price lookup.

## Roadmap

- Direct chain reads via the public Finney RPC (live mode already covers this via metagraph.sh).
- Scheduled snapshots + per-subnet alert subscriptions (generic Discord/Slack webhook alerts already ship in the CLI).
- Historical trend charts (CLI `trend` + per-subnet `subnet` drill-down across saved snapshots already ship).
- Hosted version with per-subnet alert subscriptions (monetization).

## Disclosure

New project built during the hackathon period. Sample data is synthetic;
live subnet data comes from the public metagraph.sh API and live TAO price
from CoinGecko. Verified live on 2026-12-19: 141 Finney subnets ranked,
top-5 emission share 25.88%.

MIT licensed.
