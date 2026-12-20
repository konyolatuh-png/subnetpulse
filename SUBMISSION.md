# HackQuest submission text — copy/paste ready

**Project name:** SubnetPulse

**Track:** Track 2 — Tools and Infrastructure (monitoring and analytics)

**One-liner:** Subnet health, emission rankings, and consensus-anomaly alerts
for Bittensor — one command or one dashboard, zero dependencies, no API keys.

## Project overview

Subnet owners, validators, and delegators stitch together explorer pages to
answer simple questions: which subnets are gaining or losing emission, is
emission concentrating into a few subnets, and did a subnet just lose a third
of its validators or half its alpha price? SubnetPulse answers all three from
a single snapshot:

- **Live mode**: one command pulls all 141 Finney subnets (emission share,
  alpha price, pool reserves, miner/validator counts, TAO/USD) from the
  public metagraph.sh API — no key, no account — and ranks them instantly.
  `--save` snapshots live data so tomorrow's run can be diffed for anomalies.
- Emission ranking and share per subnet, in TAO/day and USD/day (live public
  TAO price, graceful offline fallback).
- Emission concentration: top-1/5/10 share, Herfindahl index, effective
  subnet count (1/HHI), and Nakamoto coefficient (fewest top subnets
  holding >50% of emission).
- A transparent 0-100 health score (emission 35%, pool liquidity 30%,
  participation 20%, validator decentralisation 15% — weights documented).
- Snapshot diffing that flags consensus/economic anomalies: emission swings,
  alpha-price crashes, validator drops, new/missing subnets, and statistical
  emission outliers, each scored with a transparent severity (0-100, worst-first;
  `diff --min-severity N` filters alerts) — plus a `trend` command ranking emission-share movers
  (percentage points + health change, rising/falling/new/gone) across two or
  more saved snapshots, so slow drift shows before it becomes an anomaly,
  and a `subnet <netuid>` drill-down (rank/share/health/alpha/validators/pool
  series with explicit absent points, first->last changes, share range).
- Both a CLI (table, JSON and CSV output; `diff --fail-on-anomaly` exits 2
  for cron/alert scripts, and `--webhook`/`SUBNETPULSE_WEBHOOK` POSTs a
  Discord/Slack-style alert only when anomalies exist) and a local web
  dashboard with
  paste-your-own-snapshot analysis. Snapshot data never leaves the user's
  machine.

## Why Bittensor

Emission is Bittensor's core incentive signal, and it moves. Tools that make
emission, liquidity, and validator behaviour legible help delegators allocate
stake, help subnet owners catch problems early, and make the network's
incentive mechanism auditable by anyone — which is exactly what a
decentralised marketplace needs to stay credible.

## Tech

Node.js >= 18, zero npm dependencies, `node:test` unit tests (7/7 passing).
Live data via the public metagraph.sh economics API (verified 2026-12-19:
141 subnets, top-5 emission share 25.88%); bundled sample data is synthetic
and labelled as such for offline runs. New project built during the
hackathon period.

## Go-to-market

Free open-source core for delegators and subnet teams; hosted version with
scheduled snapshots, historical trends, and managed anomaly alerts
as the paid tier. Roadmap: scheduled live snapshots, trend charts, per-subnet
alert subscriptions.

## Demo video script (~2 minutes)

1. (0:00) Problem: three explorer tabs open, "which subnet just broke?"
2. (0:20) `npm run demo:live` — all 141 live Finney subnets ranked by emission share.
3. (0:50) `npm run demo:diff` — five anomalies flagged between two snapshots.
4. (1:20) Dashboard at localhost:8787 — health bars, anomaly cards, paste a
   snapshot, instant re-rank.
5. (1:50) Roadmap + close: "SubnetPulse — know before the emission moves."
