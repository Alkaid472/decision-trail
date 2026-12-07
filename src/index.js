import api, { route } from '@forge/api';

const STOP = new Set('the a an and or of to in on for with is are be by as at from this that it into we our need add fix use when should can not new make update support issue bug task story'.split(' '));
const keyOf = (p) => (p.issueKey || p?.context?.jira?.issueKey || '').trim().toUpperCase();

const adfText = (node) => {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.text) return node.text;
  return (node.content || []).map(adfText).join(node.type === 'paragraph' ? '\n' : ' ');
};

const keywords = (text, n = 6) => {
  const counts = {};
  (text.toLowerCase().match(/[a-z0-9][a-z0-9\-]{2,}/g) || []).forEach((w) => {
    if (!STOP.has(w)) counts[w] = (counts[w] || 0) + 1;
  });
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, n).map(([w]) => w);
};

async function jira(path) {
  const r = await api.asUser().requestJira(path, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`Jira ${r.status}: ${await r.text()}`);
  return r.json();
}

export const getIssueContext = async (payload) => {
  const key = keyOf(payload);
  if (!key) return { error: 'No issue key given.' };
  const i = await jira(route`/rest/api/3/issue/${key}?fields=summary,description,status,assignee,reporter,labels,components,created,updated,issuelinks,comment`);
  const f = i.fields;
  return {
    key: i.key,
    summary: f.summary,
    description: adfText(f.description).slice(0, 3000),
    status: f.status?.name,
    assignee: f.assignee?.displayName || 'Unassigned',
    reporter: f.reporter?.displayName,
    labels: f.labels,
    components: (f.components || []).map((c) => c.name),
    created: f.created,
    links: (f.issuelinks || []).map((l) => {
      const o = l.outwardIssue || l.inwardIssue;
      return { type: l.outwardIssue ? l.type.outward : l.type.inward, key: o?.key, summary: o?.fields?.summary, status: o?.fields?.status?.name };
    }),
    comments: (f.comment?.comments || []).slice(-15).map((c) => ({ author: c.author?.displayName, created: c.created, text: adfText(c.body).slice(0, 800) })),
  };
};

export const findRelatedWork = async (payload) => {
  const key = keyOf(payload);
  if (!key) return { error: 'No issue key given.' };
  const i = await jira(route`/rest/api/3/issue/${key}?fields=summary,description,project`);
  const kw = keywords(`${i.fields.summary} ${i.fields.summary} ${adfText(i.fields.description)}`);
  if (!kw.length) return { keywords: [], related: [] };
  const text = kw.slice(0, 4).map((w) => `text ~ "${w}"`).join(' OR ');
  const jql = `(${text}) AND key != ${key} ORDER BY updated DESC`;
  const r = await jira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=10&fields=summary,status,assignee,resolution,updated`);
  return {
    keywords: kw,
    related: (r.issues || []).map((x) => ({
      key: x.key, summary: x.fields.summary, status: x.fields.status?.name,
      resolution: x.fields.resolution?.name || null, assignee: x.fields.assignee?.displayName || 'Unassigned', updated: x.fields.updated,
    })),
  };
};

export const findDecisions = async (payload) => {
  const kw = String(payload.keywords || '').split(/[\s,]+/).filter(Boolean).slice(0, 5);
  if (!kw.length) return { error: 'No keywords given.' };
  const out = { confluence: [], jiraDecisionComments: [] };
  try {
    const terms = kw.map((w) => `text ~ "${w}"`).join(' OR ');
    const cql = `type = page AND (${terms} OR label = "decision") ORDER BY lastmodified DESC`;
    const r = await api.asUser().requestConfluence(route`/wiki/rest/api/search?cql=${cql}&limit=8&excerpt=highlight`, { headers: { Accept: 'application/json' } });
    if (r.ok) {
      const d = await r.json();
      out.confluence = (d.results || []).map((x) => ({
        title: x.title || x.content?.title, excerpt: (x.excerpt || '').replace(/@@@(end)?hl@@@/g, '').slice(0, 500),
        lastModified: x.lastModified, url: x.url,
      }));
    } else out.confluenceError = `Confluence ${r.status}`;
  } catch (e) { out.confluenceError = String(e.message || e); }
  try {
    const jql = `text ~ "DECISION" AND (${kw.map((w) => `text ~ "${w}"`).join(' OR ')}) ORDER BY updated DESC`;
    const r = await jira(route`/rest/api/3/search/jql?jql=${jql}&maxResults=8&fields=summary,comment`);
    for (const x of r.issues || []) {
      for (const c of x.fields.comment?.comments || []) {
        const t = adfText(c.body);
        if (/DECISION/i.test(t)) out.jiraDecisionComments.push({ issue: x.key, summary: x.fields.summary, author: c.author?.displayName, created: c.created, text: t.slice(0, 600) });
      }
    }
  } catch (e) { out.jiraError = String(e.message || e); }
  return out;
};

export const recordDecision = async (payload) => {
  const key = keyOf(payload);
  if (!key || !payload.decision) return { error: 'Issue key and decision are required.' };
  const who = payload.decidedBy ? ` (decided by ${payload.decidedBy})` : '';
  const body = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [
    { type: 'text', text: 'DECISION: ', marks: [{ type: 'strong' }] },
    { type: 'text', text: `${payload.decision}${who} - recorded by Decision Trail on ${new Date().toISOString().slice(0, 10)}` },
  ] }] };
  const r = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/comment`, {
    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ body }),
  });
  if (!r.ok) return { error: `Jira ${r.status}: ${await r.text()}` };
  const c = await r.json();
  return { ok: true, issue: key, commentId: c.id };
};
