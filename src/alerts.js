// Generic webhook alerts for SubnetPulse anomalies.
// Works with Discord/Slack-style incoming webhooks (both accept a JSON body;
// Discord reads `content`, Slack reads `text`) and any endpoint that accepts
// a JSON POST. The webhook URL is a secret: pass it via the
// SUBNETPULSE_WEBHOOK environment variable, never commit it to a repo.

export function formatAnomalyAlert(anomalies, { generatedAt = new Date().toISOString() } = {}) {
  const lines = anomalies.map((a) =>
    `- ${a.level ? `[${a.level} ${a.severity}] ` : ''}[${a.type}] netuid ${a.netuid} ${a.name}: ${a.detail}` +
    (a.changePct !== null && a.changePct !== undefined
      ? ` (${a.changePct > 0 ? '+' : ''}${a.changePct}%)` : ''));
  const text = `SubnetPulse: ${anomalies.length} subnet anomal${anomalies.length === 1 ? 'y' : 'ies'} detected (${generatedAt})\n${lines.join('\n')}`;
  // `content` for Discord, `text` for Slack, structured fields for anything else.
  return { text, content: text, anomalyCount: anomalies.length, generatedAt, anomalies };
}

export async function sendWebhookAlert(url, anomalies, { fetchImpl = fetch, generatedAt } = {}) {
  if (!anomalies.length) return { sent: false, reason: 'no-anomalies' };
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('webhook URL is not a valid URL'); }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('webhook URL must start with http:// or https://');
  }
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(formatAnomalyAlert(anomalies, { generatedAt })),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`webhook responded HTTP ${res.status}`);
  return { sent: true, status: res.status, anomalyCount: anomalies.length };
}
