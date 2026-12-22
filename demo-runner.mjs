// Decision Trail demo runner (GitHub Actions).
// Creates demo data on the Forge demo site via Jira/Confluence REST, then runs the
// four Forge action handlers from src/index.js with a thin @forge/api shim
// ("local runner, same code path"). Writes demo/demo-data.json and demo/demo-run/*.json.
// Never writes credentials: only HTTP status codes and Atlassian response bodies are saved.
import fs from 'node:fs';
import path from 'node:path';

const SITE = process.env.SITE || 'https://one-atlas-jwpq.atlassian.net';
const EMAIL = process.env.FORGE_EMAIL || '';
const TOKEN = process.env.FORGE_API_TOKEN || '';
const AUTH = 'Basic ' + Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64');
const OUT = 'demo';
fs.mkdirSync(path.join(OUT, 'demo-run'), { recursive: true });
const restLog = [];
const scrub = (s) => { let t = typeof s === 'string' ? s : JSON.stringify(s, null, 2); if (TOKEN) t = t.split(TOKEN).join('[redacted]'); if (EMAIL) t = t.split(EMAIL).join('[redacted-email]'); return t; };
const save = (f, obj) => fs.writeFileSync(path.join(OUT, f), scrub(obj) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let BASE = null; // chosen REST base for Jira (site URL or api.atlassian.com/ex/jira/{cloudId})
let WIKI = null;
async function raw(base, p, opts = {}) {
  const r = await fetch(base + p, { ...opts, headers: { Authorization: AUTH, Accept: 'application/json', ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  restLog.push({ method: opts.method || 'GET', path: p.split('?')[0], status: r.status });
  return r;
}
async function J(p, opts) { const r = await raw(BASE, p, opts); const t = await r.text(); if (!r.ok) throw new Error(`Jira ${r.status} ${p.split('?')[0]}: ${t.slice(0, 300)}`); return t ? JSON.parse(t) : {}; }
async function C(p, opts) { const r = await raw(WIKI, p, opts); const t = await r.text(); if (!r.ok) throw new Error(`Confluence ${r.status} ${p.split('?')[0]}: ${t.slice(0, 300)}`); return t ? JSON.parse(t) : {}; }
const adf = (...paras) => ({ type: 'doc', version: 1, content: paras.map((p) => ({ type: 'paragraph', content: [{ type: 'text', text: p }] })) });

const status = { site: SITE, startedAt: new Date().toISOString(), auth: {} };
try {
  // 1. auth probe
  let cloudId = null;
  try { const ti = await fetch(SITE + '/_edge/tenant_info'); cloudId = (await ti.json()).cloudId; } catch (e) { status.tenantInfoError = String(e); }
  status.cloudId = cloudId;
  const candidates = [[SITE, SITE + '/wiki']];
  if (cloudId) candidates.push([`https://api.atlassian.com/ex/jira/${cloudId}`, `https://api.atlassian.com/ex/confluence/${cloudId}/wiki`]);
  for (const [jb, wb] of candidates) {
    const r = await raw(jb, '/rest/api/3/myself');
    status.auth[jb.replace(cloudId || '###', '{cloudId}')] = r.status;
    if (r.ok && !BASE) { BASE = jb; WIKI = wb; const me = await r.json(); status.me = { accountId: me.accountId, displayName: me.displayName }; }
  }
  if (!BASE) throw new Error('No REST base accepted the token: ' + JSON.stringify(status.auth));

  // 2. project
  const me = status.me;
  let projects = (await J('/rest/api/3/project/search?maxResults=50')).values || [];
  status.existingProjects = projects.map((p) => ({ key: p.key, name: p.name, style: p.style }));
  let proj = projects.find((p) => p.key === 'PAY');
  if (!proj) {
    try {
      proj = await J('/rest/api/3/project', { method: 'POST', body: JSON.stringify({ key: 'PAY', name: 'Payments Platform', projectTypeKey: 'software', projectTemplateKey: 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic', leadAccountId: me.accountId, assigneeType: 'UNASSIGNED' }) });
      proj = { key: 'PAY', id: proj.id };
      status.projectCreated = true;
    } catch (e) { status.projectCreateError = String(e.message); proj = projects[0]; }
  }
  if (!proj) throw new Error('No Jira project available');
  const PK = proj.key;
  const meta = await J(`/rest/api/3/project/${PK}`);
  const types = (meta.issueTypes || []).filter((t) => !t.subtask).map((t) => t.name);
  const itype = types.includes('Task') ? 'Task' : types.includes('Story') ? 'Story' : types[0];

  // 3. issues (idempotent via label)
  const LBL = 'decision-trail-demo';
  const existing = (await J(`/rest/api/3/search/jql?jql=${encodeURIComponent(`project = ${PK} AND labels = ${LBL} ORDER BY key ASC`)}&maxResults=20&fields=summary`)).issues || [];
  const specs = [
    { id: 'A', summary: 'Choose a rate limiting strategy for the public Payments API', done: true,
      desc: ['Partners hit the Payments API in bursts during month-end settlement. We need one rate limiting approach for the whole public API before the v3 launch.', 'Options: token bucket at the API gateway, per-IP limits in each service, or a paid quota tier.'],
      decision: 'DECISION: Rate limiting for the Payments API lives in the API gateway as a token bucket of 100 requests per minute per API key. No per-IP limits inside services, they break partners behind shared NAT. Decided by the Platform guild in the v3 design review.' },
    { id: 'B', summary: 'Return 429 with a Retry-After header when the Payments API rate limit is hit', done: true,
      desc: ['When a client exceeds the gateway token bucket, respond with HTTP 429 and a Retry-After header in seconds.'],
      decision: 'DECISION: Clients must honour Retry-After. We will not add server-side queuing or exponential backoff for rate limited Payments API calls. Agreed with the partner SDK team.' },
    { id: 'C', summary: 'Add per-IP rate limiting to the Payments API login endpoint', done: false,
      desc: ['Security asked for brute-force protection on POST /v3/login of the Payments API. Proposal: add per-IP rate limiting inside the auth service, 20 requests per minute per IP.'] },
    { id: 'D', summary: 'Document Payments API rate limits and Retry-After in the developer portal', done: false,
      desc: ['Add a rate limiting page to the Payments API developer docs: limits per API key, 429 responses, Retry-After handling, SDK examples.'] },
    { id: 'E', summary: 'Move API gateway rate limit config to Terraform', done: false,
      desc: ['Gateway token bucket settings for the Payments API are edited by hand in the console. Manage them in Terraform so changes are reviewed.'] },
  ];
  const byId = {};
  for (const s of specs) {
    const hit = existing.find((x) => x.fields.summary === s.summary);
    if (hit) { byId[s.id] = { key: hit.key, reused: true }; continue; }
    const r = await J('/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields: { project: { key: PK }, summary: s.summary, issuetype: { name: itype }, labels: [LBL], description: adf(...s.desc) } }) });
    byId[s.id] = { key: r.key };
  }
  // comments
  for (const s of specs) {
    const k = byId[s.id].key;
    const cs = (await J(`/rest/api/3/issue/${k}/comment?maxResults=50`)).comments || [];
    if (s.decision) {
      const have = cs.find((c) => JSON.stringify(c.body).includes(s.decision.slice(0, 40)));
      byId[s.id].decisionCommentId = have ? have.id : (await J(`/rest/api/3/issue/${k}/comment`, { method: 'POST', body: JSON.stringify({ body: adf(s.decision) }) })).id;
    }
  }
  // links
  const lt = ((await J('/rest/api/3/issueLinkType')).issueLinkTypes || []).map((t) => t.name);
  const relates = lt.includes('Relates') ? 'Relates' : lt[0];
  const blocks = lt.includes('Blocks') ? 'Blocks' : relates;
  const links = [[relates, 'C', 'A'], [relates, 'C', 'B'], [relates, 'D', 'B'], [blocks, 'E', 'C']];
  const linkInfo = [];
  for (const [t, a, b] of links) {
    const ctx = await J(`/rest/api/3/issue/${byId[a].key}?fields=issuelinks`);
    const already = (ctx.fields.issuelinks || []).some((l) => (l.outwardIssue?.key === byId[b].key || l.inwardIssue?.key === byId[b].key));
    if (!already) await J('/rest/api/3/issueLink', { method: 'POST', body: JSON.stringify({ type: { name: t }, outwardIssue: { key: byId[a].key }, inwardIssue: { key: byId[b].key } }) });
    linkInfo.push({ type: t, from: byId[a].key, to: byId[b].key });
  }
  // transitions: A, B done; D in progress
  for (const [id, want] of [['A', /done/i], ['B', /done/i], ['D', /progress/i]]) {
    try {
      const tr = (await J(`/rest/api/3/issue/${byId[id].key}/transitions`)).transitions || [];
      const t = tr.find((x) => want.test(x.name) || want.test(x.to?.name || ''));
      const cur = (await J(`/rest/api/3/issue/${byId[id].key}?fields=status`)).fields.status.name;
      if (t && !want.test(cur)) await J(`/rest/api/3/issue/${byId[id].key}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: t.id } }) });
    } catch (e) { byId[id].transitionError = String(e.message); }
  }

  // 4. Confluence decision page
  const conf = {};
  try {
    const spaces = (await C('/api/v2/spaces?limit=25')).results || [];
    conf.spaces = spaces.map((s) => ({ key: s.key, name: s.name, type: s.type }));
    let sp = spaces.find((s) => s.type === 'global') || spaces[0];
    if (!sp) {
      sp = await C('/rest/api/space', { method: 'POST', body: JSON.stringify({ key: 'ENG', name: 'Engineering' }) });
      conf.spaceCreated = true;
    }
    const title = 'ADR-007: Rate limiting for the Payments API';
    const found = (await C(`/rest/api/content?spaceKey=${sp.key}&title=${encodeURIComponent(title)}&type=page`)).results || [];
    let pageId;
    if (found.length) pageId = found[0].id;
    else {
      const html = '<h2>Status</h2><p>Accepted</p><h2>Decision</h2><p>DECISION: Rate limiting for the public Payments API is enforced only at the API gateway with a token bucket of 100 requests per minute per API key. Services must not add their own per-IP rate limiting; partners sit behind shared NAT and per-IP limits caused the 2025 settlement outage.</p><h2>Consequences</h2><ul><li>Clients receive HTTP 429 with Retry-After (see the Jira decision on Retry-After).</li><li>Brute-force protection for login should use account lockout and bot detection, not per-IP limits.</li></ul><h2>Decided by</h2><p>Platform guild, v3 design review</p>';
      const pg = await C('/rest/api/content', { method: 'POST', body: JSON.stringify({ type: 'page', title, space: { key: sp.key }, body: { storage: { value: html, representation: 'storage' } } }) });
      pageId = pg.id;
    }
    try { await C(`/rest/api/content/${pageId}/label`, { method: 'POST', body: JSON.stringify([{ prefix: 'global', name: 'decision' }, { prefix: 'global', name: 'adr' }]) }); } catch (e) { conf.labelError = String(e.message); }
    conf.page = { id: pageId, title, space: sp.key, url: `${SITE}/wiki/spaces/${sp.key}/pages/${pageId}` };
  } catch (e) { conf.error = String(e.message); }

  const demoData = { site: SITE, cloudId, project: PK, issueType: itype, label: LBL,
    issues: specs.map((s) => ({ role: s.id, key: byId[s.id].key, summary: s.summary, url: `${SITE}/browse/${byId[s.id].key}`, decisionCommentId: byId[s.id].decisionCommentId || null, reused: !!byId[s.id].reused, transitionError: byId[s.id].transitionError })),
    links: linkInfo, confluence: conf, createdAt: new Date().toISOString() };
  save('demo-data.json', demoData);

  // 5. run the four actions through the real handlers with an @forge/api shim
  await sleep(45000); // let the Jira/Confluence search index catch up
  const shim = `const route = (strings, ...vals) => strings.reduce((a, s, i) => a + s + (i < vals.length ? encodeURIComponent(String(vals[i])) : ''), '');
const BASE = ${JSON.stringify(BASE)}, WIKI = ${JSON.stringify(WIKI)};
const call = (b) => (p, o = {}) => globalThis.__dtFetch(b + p, o);
const api = { asUser: () => ({ requestJira: call(BASE), requestConfluence: (p, o) => call(WIKI)(p.replace(/^\\/wiki/, ''), o) }), asApp: () => api.asUser() };
export { route }; export default api;`;
  fs.writeFileSync('forge-api-shim.mjs', shim);
  const src = fs.readFileSync('src/index.js', 'utf8').replace(/from '@forge\/api'/, "from './forge-api-shim.mjs'");
  fs.writeFileSync('index.local.mjs', src);
  globalThis.__dtFetch = async (url, o = {}) => { const r = await fetch(url, { ...o, headers: { ...(o.headers || {}), Authorization: AUTH } }); restLog.push({ via: 'action', method: o.method || 'GET', path: url.replace(BASE, '').replace(WIKI, '/wiki').split('?')[0], status: r.status }); return r; };
  const A = await import(path.resolve('index.local.mjs'));
  const target = byId.C.key;
  const steps = [];
  const run = async (n, fn, input) => { const t0 = Date.now(); let output; try { output = await A[fn](input); } catch (e) { output = { error: String(e.message || e) }; } const rec = { step: n, action: fn, runner: 'local runner, same code path (src/index.js with @forge/api shim calling the live site REST API)', input, output, ms: Date.now() - t0, at: new Date().toISOString() }; save(`demo-run/${n}.json`, rec); steps.push(rec); return output; };
  await run('1-get-issue-context', 'getIssueContext', { issueKey: target });
  let rel = await run('2-find-related-work', 'findRelatedWork', { issueKey: target });
  if (!rel.related?.length) { await sleep(30000); rel = await run('2-find-related-work', 'findRelatedWork', { issueKey: target }); }
  let kws = (rel.keywords || []).join(' ') || 'rate limiting payments';
  let dec = await run('3-find-decisions', 'findDecisions', { keywords: kws });
  if (!dec.jiraDecisionComments?.length && !dec.confluence?.length) { await sleep(30000); dec = await run('3-find-decisions', 'findDecisions', { keywords: kws }); }
  await run('4-record-decision', 'recordDecision', { issueKey: target, decision: 'Do not add per-IP rate limiting to the login endpoint. Keep the gateway token bucket (ADR-007) and protect login with account lockout plus bot detection.', decidedBy: 'Platform guild' });
  status.ok = true;
} catch (e) { status.error = String(e.message || e); }
status.finishedAt = new Date().toISOString();
save('demo-run/rest-log.json', restLog);
save('status.json', status);
console.log(scrub(status));
