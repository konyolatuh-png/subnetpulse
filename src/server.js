// SubnetPulse dashboard server — zero dependencies, Node >= 18.
//   node src/server.js   ->  http://localhost:8787
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { analyzeSnapshot, diffSnapshots, fromMetagraphEconomics } from './analytics.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 8787);

async function taoPriceUsd() {
  try {
    const res = await fetch(
      'https://api.coingecko.com/api/v3/simple/price?ids=bittensor&vs_currencies=usd',
      { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    return (await res.json())?.bittensor?.usd ?? null;
  } catch { return null; }
}

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(await readFile(join(root, 'public', 'index.html')));
    }
    if (url.pathname === '/api/sample') {
      const before = JSON.parse(await readFile(join(root, 'data', 'sample-snapshot.json'), 'utf8'));
      const after = JSON.parse(await readFile(join(root, 'data', 'sample-snapshot-next.json'), 'utf8'));
      return json(res, 200, {
        report: analyzeSnapshot(after, { taoPriceUsd: await taoPriceUsd() }),
        anomalies: diffSnapshots(before, after),
        note: 'Bundled sample data is synthetic and labelled as such; POST your own snapshot to /api/analyze.',
      });
    }
    if (url.pathname === '/api/live') {
      const upstream = await fetch('https://api.metagraph.sh/api/v1/economics?limit=200',
        { signal: AbortSignal.timeout(15000) });
      if (!upstream.ok) return json(res, 502, { error: `metagraph.sh HTTP ${upstream.status}` });
      const { rows, taoPriceUsd: price, generatedAt, block } = fromMetagraphEconomics(await upstream.json());
      return json(res, 200, {
        report: analyzeSnapshot(rows, { taoPriceUsd: price }),
        anomalies: [],
        note: `Live Finney data via metagraph.sh, generated ${generatedAt}, block ${block}.`,
      });
    }
    if (url.pathname === '/api/analyze' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 2_000_000) throw new Error('payload too large'); }
      const parsed = JSON.parse(body);
      const rows = Array.isArray(parsed) ? parsed : parsed.snapshot;
      const report = analyzeSnapshot(rows, { taoPriceUsd: await taoPriceUsd() });
      const anomalies = parsed.previous ? diffSnapshots(parsed.previous, rows) : [];
      return json(res, 200, { report, anomalies });
    }
    return json(res, 404, { error: 'not found' });
  } catch (err) {
    return json(res, 400, { error: String(err.message || err) });
  }
});

server.listen(port, () => console.log(`SubnetPulse dashboard: http://localhost:${port}`));
