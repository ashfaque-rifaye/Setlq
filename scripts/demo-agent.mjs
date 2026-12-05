// A small research agent that crawls paid pages across the Setlq network.
//   SETLQ_KEY=stq_test_... npm run agent -- "Freight rates Jebel Ali to Chennai"
// Without SETLQ_KEY it shows the 402 a keyless bot gets.
const BASE = (process.env.SETLQ_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, '');
const KEY = process.env.SETLQ_KEY || '';
const PURPOSE = process.env.SETLQ_PURPOSE || 'search';
const question = process.argv.slice(2).join(' ') || 'Freight rates Jebel Ali to Chennai and FX fees for small exporters';
const headers = { 'user-agent': 'SetlqAgent/1.0 (demo)', 'content-type': 'application/json', 'setlq-purpose': PURPOSE, ...(KEY && { authorization: `Bearer ${KEY}` }) };
const say = (...a) => console.log(...a);

const net = await (await fetch(`${BASE}/v1/sites`)).json();
const pages = net.sites.flatMap((s) => s.pages.map((p) => ({ ...p, site: s.name })));
say(`${net.sites.length} sites, ${pages.length} paid pages on the network`);

const words = new Set(question.toLowerCase().match(/[a-z0-9]{4,}/g) || []);
const score = (p) => `${p.title} ${p.url}`.toLowerCase().split(/\W+/).filter((w) => words.has(w)).length;
const picks = [...pages].sort((a, b) => score(b) - score(a)).slice(0, 3);

for (const p of picks) {
  const pre = await (await fetch(`${BASE}/v1/authorize?url=${encodeURIComponent(p.url)}`, { headers })).json();
  say(`\n${p.site} · ${p.url}`);
  for (const c of pre.checks || []) say(`  ${c.ok ? '✓' : '✕'} ${c.step}: ${c.detail}`);
  const r = await fetch(`${BASE}/v1/crawl?url=${encodeURIComponent(p.url)}`, { headers });
  const b = await r.json();
  if (r.status !== 200) {
    say(`  ${r.status} ${b.error}: ${b.message}`);
    if (r.status === 402 && !KEY) { say('\nSet SETLQ_KEY to an agent key from the agent console to pay for crawls.'); process.exit(0); }
    continue;
  }
  say(`  PAID ${r.headers.get('setlq-charged') || 'free'} · receipt ${b.receipt?.id || '-'}${b.receipt?.cross_border ? ' · cross-border' : ''}`);
  say(`  ${b.page?.summary || ''}`);
}

const r = await fetch(`${BASE}/v1/answer`, { method: 'POST', headers: { ...headers, 'setlq-purpose': 'answer' }, body: JSON.stringify({ question }) });
const b = await r.json();
if (r.status !== 200) { say(`\n${r.status} for the answer: ${b.message}`); process.exit(0); }
say(`\nANSWER ${r.headers.get('setlq-charged') || ''} from ${b.receipt.site.name}\n${b.answer}`);
(b.citations || []).forEach((c, i) => say(`  [${i + 1}] ${c.title} ${c.url}`));
say(`\nBalance left: $${b.receipt.balance_usd} · spent today $${b.receipt.mandate.spent_today_usd} of $${b.receipt.mandate.daily_budget_usd}`);
