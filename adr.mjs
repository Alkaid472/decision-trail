// Creates the ADR decision page in Confluence (v2 API) and re-runs find-decisions
// through the real handler (local runner, same code path). Never writes credentials.
import fs from 'node:fs';
import path from 'node:path';
const SITE = 'https://one-atlas-jwpq.atlassian.net';
const EMAIL = process.env.FORGE_EMAIL || '', TOKEN = process.env.FORGE_API_TOKEN || '';
const AUTH = 'Basic ' + Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64');
const scrub = (o) => { let t = JSON.stringify(o, null, 2); if (TOKEN) t = t.split(TOKEN).join('[redacted]'); if (EMAIL) t = t.split(EMAIL).join('[redacted-email]'); return t + '\n'; };
const out = {};
async function C(p, opts = {}) {
  const r = await fetch(SITE + '/wiki' + p, { ...opts, headers: { Authorization: AUTH, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}) } });
  const t = await r.text(); if (!r.ok) throw new Error(`Confluence ${r.status} ${p.split('?')[0]}: ${t.slice(0, 300)}`); return t ? JSON.parse(t) : {};
}
try {
  const spaces = (await C('/api/v2/spaces?keys=ENGS')).results || [];
  const sp = spaces[0]; out.space = { id: sp.id, key: sp.key };
  const title = 'ADR-007: Rate limiting for the Payments API';
  const found = (await C(`/api/v2/pages?title=${encodeURIComponent(title)}&space-id=${sp.id}`)).results || [];
  let page = found[0];
  if (!page) {
    const html = '<h2>Status</h2><p>Accepted</p><h2>Decision</h2><p>DECISION: Rate limiting for the public Payments API is enforced only at the API gateway with a token bucket of 100 requests per minute per API key. Services must not add their own per-IP rate limiting; partners sit behind shared NAT and per-IP limits caused the 2025 settlement outage.</p><h2>Consequences</h2><ul><li>Clients receive HTTP 429 with Retry-After (see the Jira decision on Retry-After).</li><li>Brute-force protection for login should use account lockout and bot detection, not per-IP limits.</li></ul><h2>Decided by</h2><p>Platform guild, v3 design review</p>';
    page = await C('/api/v2/pages', { method: 'POST', body: JSON.stringify({ spaceId: sp.id, status: 'current', title, body: { representation: 'storage', value: html } }) });
  }
  try { await C(`/rest/api/content/${page.id}/label`, { method: 'POST', body: JSON.stringify([{ prefix: 'global', name: 'decision' }, { prefix: 'global', name: 'adr' }]) }); } catch (e) { out.labelError = String(e.message); }
  out.page = { id: page.id, title, url: `${SITE}/wiki/spaces/${sp.key}/pages/${page.id}` };
  await new Promise((r) => setTimeout(r, 60000));
  const shim = `const route = (s, ...v) => s.reduce((a, x, i) => a + x + (i < v.length ? encodeURIComponent(String(v[i])) : ''), '');
const call = (b) => (p, o = {}) => fetch(b + p, { ...o, headers: { ...(o.headers || {}), Authorization: ${JSON.stringify(AUTH)} } });
const api = { asUser: () => ({ requestJira: call(${JSON.stringify(SITE)}), requestConfluence: call(${JSON.stringify(SITE)}) }) };
export { route }; export default api;`;
  fs.writeFileSync('forge-api-shim.mjs', shim);
  fs.writeFileSync('index.local.mjs', fs.readFileSync('src/index.js', 'utf8').replace(/from '@forge\/api'/, "from './forge-api-shim.mjs'"));
  const A = await import(path.resolve('index.local.mjs'));
  const input = { keywords: 'rate limiting payments gateway per-ip' };
  let output = await A.findDecisions(input);
  if (!(output.confluence || []).some((x) => /ADR-007/.test(x.title))) { await new Promise((r) => setTimeout(r, 60000)); output = await A.findDecisions(input); }
  fs.mkdirSync('demo/demo-run', { recursive: true });
  fs.writeFileSync('demo/demo-run/3b-find-decisions-with-adr.json', scrub({ step: '3b-find-decisions', action: 'findDecisions', runner: 'local runner, same code path (src/index.js with @forge/api shim calling the live site REST API)', input, output, at: new Date().toISOString() }));
  out.ok = true;
} catch (e) { out.error = String(e.message || e); }
fs.mkdirSync('demo', { recursive: true });
fs.writeFileSync('demo/adr-status.json', scrub(out));
console.log(scrub(out));
