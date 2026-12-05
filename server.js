// Setlq server: the crawl gate for AI agents, the agent API, connectors for any site,
// Stripe Checkout + webhooks, and the live consoles.
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, get, all, run, now, moveCredits, syncDb } from './src/db.js';
import { TIERS } from './src/content.js';
import { MOCK_SITES, MOCK_PAGES, mockPageByUrl, defaultRules, matchRule, PURPOSES, GATES, CONNECTORS } from './src/sites.js';
import { packagePage, tierPage, retrieve, answer, aiState, reviewSpend, draftSiteSetup, planBudget } from './src/ai.js';
import * as billing from './src/billing.js';
import * as auth from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
// Other Vercel instances write to the same Turso database: refresh the local copy before each request.
if (process.env.VERCEL) app.use((req, res, next) => { syncDb(); next(); });
app.set('trust proxy', true);
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.APP_URL || '').replace(/\/$/, '');
// Links go back to the host the person is using (localhost or the tunnel), so the login cookie survives Checkout.
const origin = (req) => `${req.protocol}://${req.get('host')}`;
const usd = (mills) => +(mills / 1000).toFixed(3);
const $3 = (mills) => `$${(mills / 1000).toFixed(3)}`;
const id = (p) => `${p}_${crypto.randomBytes(9).toString('hex')}`;
const hash = (k) => crypto.createHash('sha256').update(k).digest('hex');

// ---- sites, their paid paths and prices ----
const DEMO_SITE = 'harbourline-freight'; // the site the one-click demo owner manages
// Seeds read the local copy first and write only what's missing: each write is a round trip to the
// Turso primary, and a cold start that rewrote all of them took tens of seconds.
for (const s of MOCK_SITES) {
  if (!get('SELECT 1 AS x FROM sites WHERE id = ? OR domain = ?', s.id, s.domain)) run(`INSERT OR IGNORE INTO sites (id, name, kind, domain, country, gate, licence, prices_json, answer_mills, policy_json, connector, connected_at, mock, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'hosted', ?, 1, ?)`, s.id, s.name, s.kind, s.domain, s.country, s.gate, s.licence, JSON.stringify(s.prices), s.answer_mills, JSON.stringify(s.policy), now(), now());
  for (const r of defaultRules(s)) if (!get('SELECT 1 AS x FROM rules WHERE site_id = ? AND pattern = ?', s.id, r.pattern)) run('INSERT OR IGNORE INTO rules (id, site_id, pattern, tier, label, enabled) VALUES (?, ?, ?, ?, ?, 1)', id('rul'), s.id, r.pattern, r.tier, r.label);
}
// Sample sites that were retired from the network: remove them and their traffic.
for (const gone of ['chennai-tech-daily']) {
  const left = get('SELECT 1 AS x FROM sites WHERE id = ?', gone) || get('SELECT 1 AS x FROM rules WHERE site_id = ?', gone)
    || get('SELECT 1 AS x FROM reads WHERE site_id = ? OR site_id IS NULL', gone) || get('SELECT 1 AS x FROM users WHERE site_id = ?', gone);
  if (!left) continue;
  run('DELETE FROM rules WHERE site_id = ?', gone); run('DELETE FROM reads WHERE site_id = ? OR site_id IS NULL', gone); run('DELETE FROM sites WHERE id = ?', gone);
  run('UPDATE users SET site_id = ?, company = ? WHERE site_id = ?', DEMO_SITE, 'Harbourline Freight', gone);
}
const parseSite = (r) => r && { ...r, prices: JSON.parse(r.prices_json), policy: JSON.parse(r.policy_json) };
const siteById = (sid) => parseSite(get('SELECT * FROM sites WHERE id = ?', sid));
const siteByDomain = (d) => parseSite(get('SELECT * FROM sites WHERE domain = ?', String(d || '').toLowerCase().replace(/^www\./, '')));
const priceOf = (s, tier) => s.prices[tier] ?? TIERS[tier]?.price_mills ?? 0; // sites set their own; new tiers fall back to the default
const rulesOf = (sid) => all('SELECT * FROM rules WHERE site_id = ? ORDER BY length(pattern) DESC, pattern', sid);
const siteView = (s, withRules) => s && ({
  id: s.id, name: s.name, kind: s.kind, domain: s.domain, country: s.country, gate: s.gate, gate_label: GATES[s.gate] || GATES.open, licence: s.licence,
  prices_usd: Object.fromEntries(Object.keys(TIERS).map((k) => [k, usd(s.prices[k] ?? TIERS[k].price_mills)])), answer_usd: usd(s.answer_mills), policy: s.policy,
  connector: s.connector, connector_label: CONNECTORS[s.connector] || (s.connected_at ? 'Connector' : 'Not installed yet'), connected: !!s.connected_at, key_hint: s.key_hint, hosted: !!s.mock,
  ...(withRules && { rules: rulesOf(s.id).map((r) => ({ id: r.id, pattern: r.pattern, tier: r.tier, tier_name: TIERS[r.tier]?.name, label: r.label, enabled: !!r.enabled, price_usd: usd(priceOf(s, r.tier)) })) }),
});

// What a URL costs: the site that owns it, the most specific enabled rule, and that site's price for the tier.
function priceUrl(raw) {
  let u;
  try { u = new URL(/^https?:\/\//.test(raw) ? raw : `https://${raw}`); } catch { return { error: 'bad_url' }; }
  const site = siteByDomain(u.hostname);
  if (!site) return { error: 'not_on_network', host: u.hostname };
  const p = u.pathname.replace(/\/+$/, '') || '/';
  const url = `https://${site.domain}${p}`;
  const rule = matchRule(rulesOf(site.id).filter((r) => r.enabled), p);
  const cached = get('SELECT * FROM page_cache WHERE url = ?', url);
  const tier = rule ? (cached?.tier && TIERS[cached.tier] ? cached.tier : rule.tier) : null;
  return { site, url, path: p, rule, tier, mills: tier ? priceOf(site, tier) : 0, mock: mockPageByUrl[url] || null, cached };
}

// ---- live events (server-sent) ----
const clients = new Set();
function emit(evt) {
  if (evt.type === 'topup' && evt.agent_id && !evt.agent) evt = { ...evt, agent: get('SELECT name FROM agents WHERE id = ?', evt.agent_id)?.name };
  const data = `data: ${JSON.stringify({ ...evt, at: now() })}\n\n`;
  for (const res of clients) res.write(data);
  // On Vercel a payment's webhook and the page watching it can run on different instances:
  // keep the event in the shared database so every page sees it within seconds.
  if (process.env.VERCEL) {
    try {
      run('INSERT INTO events (at, json) VALUES (?, ?)', now(), JSON.stringify({ ...evt, at: now() }));
      if (Math.random() < 0.05) run('DELETE FROM events WHERE at < ?', now() - 3600000);
    } catch (e) { console.error('event log:', e.message); }
  }
}
if (process.env.VERCEL) db.exec('CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, json TEXT NOT NULL)');
// Events since a cursor, for pages polling on Vercel. The first call returns the cursor only.
app.get('/api/events/poll', (req, res) => {
  if (!process.env.VERCEL) return res.json({ cursor: 0, events: [] });
  // No cursor yet: hand back where the log ends. A cursor of 0 means "from the first event".
  const after = Number(req.query.after);
  if (req.query.after === undefined || !Number.isFinite(after) || after < 0) return res.json({ cursor: get('SELECT COALESCE(MAX(id), 0) AS m FROM events').m, events: [] });
  const rows = all('SELECT id, json FROM events WHERE id > ? ORDER BY id LIMIT 50', after);
  res.json({ cursor: rows.length ? rows[rows.length - 1].id : after, events: rows.map((r) => JSON.parse(r.json)) });
});
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write('retry: 2000\n\n');
  clients.add(res);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(ping); clients.delete(res); });
});

// ---- Stripe webhook (raw body, before the JSON parser) ----
app.post('/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  let evt;
  try {
    evt = billing.verifyEvent(req.body, req.get('stripe-signature'));
  } catch (e) {
    return res.status(400).send(`Signature check failed: ${e.message}`);
  }
  if (billing.seenEvent(evt)) return res.json({ duplicate: true });
  try {
    if (evt.type === 'checkout.session.completed') await billing.fulfill(evt.data.object, emit);
    if (evt.type === 'checkout.session.async_payment_succeeded') await billing.fulfill(evt.data.object, emit);
    if (evt.type === 'checkout.session.async_payment_failed') emit({ type: 'async_failed', session: evt.data.object.id });
    if (evt.type === 'payment_intent.succeeded') await billing.fulfillPaymentIntent(evt.data.object, emit);
    if (evt.type === 'payment_intent.payment_failed') billing.paymentFailed(evt.data.object, emit);
    if (evt.type === 'payment_intent.amount_capturable_updated') emit({ type: 'hold', pi: evt.data.object.id, status: 'authorized' });
    if (evt.type === 'invoice.paid') await billing.invoicePaid(evt.data.object, emit);
    if (evt.type === 'invoice.payment_failed') emit({ type: 'invoice_failed', invoice: evt.data.object.id });
    if (evt.type.startsWith('customer.subscription.')) billing.subscriptionChanged(evt.data.object, evt.type, emit);
    if (evt.type === 'charge.dispute.created') await billing.disputeOpened(evt.data.object, emit);
    if (evt.type === 'charge.dispute.closed') billing.disputeClosed(evt.data.object, emit);
    if (evt.type === 'charge.refunded') emit({ type: 'refunded', charge: evt.data.object.id, amount: evt.data.object.amount_refunded });
    emit({ type: 'stripe', event: evt.type, id: evt.id });
    console.log('webhook:', evt.type, evt.id);
    res.json({ received: true });
  } catch (e) {
    console.error('webhook handling failed:', e.message);
    run('DELETE FROM stripe_events WHERE id = ?', evt.id); // let Stripe retry
    res.status(500).json({ error: 'handling failed' });
  }
});

app.use(express.json({ limit: '64kb' }));
// Pages that need a login: send visitors to /login and back again afterwards.
const home = (u) => (u.role === 'agent' ? '/agent' : '/sites');
const guard = (role) => (req, res, next) => {
  const u = auth.userFrom(req);
  if (!u) return res.redirect(`/login?next=${encodeURIComponent(req.originalUrl)}`);
  if (role && u.role !== role) return res.redirect(home(u));
  next();
};
app.get(['/publisher', '/publisher.html'], (req, res) => res.redirect(301, '/sites'));
app.get(['/agent', '/agent.html'], guard('agent'));
app.get(['/sites', '/sites.html'], guard('site'));
app.get(['/onboarding', '/onboarding.html'], guard());
app.get(['/login', '/signup'], (req, res, next) => { const u = auth.userFrom(req); if (u && !req.query.switch) return res.redirect(u.onboarded ? home(u) : '/onboarding'); next(); });
app.use(express.static(path.join(here, 'public'), { extensions: ['html'] }));

// ---- agent identity ----
const keyFrom = (req) => (req.get('authorization') || '').match(/^Bearer\s+((?:stq|spt)_\S+)/i)?.[1] || req.get('setlq-key') || null;
// Single-use spend tokens (agentic commerce): an agent can hand one to a sub-agent or a checkout. It works once,
// up to a set amount, optionally on one site only, and expires in minutes.
db.exec('CREATE TABLE IF NOT EXISTS spend_tokens (id TEXT PRIMARY KEY, agent_id TEXT, token_hash TEXT UNIQUE, max_mills INTEGER, site_id TEXT, used_at INTEGER, used_read TEXT, expires_at INTEGER, created_at INTEGER)');
const agentByKey = (key) => {
  if (!key) return null;
  if (key.startsWith('spt_')) {
    const t = get('SELECT * FROM spend_tokens WHERE token_hash = ?', hash(key));
    if (!t || t.used_at || t.expires_at < now()) return null;
    const a = get('SELECT * FROM agents WHERE id = ?', t.agent_id);
    return a && { ...a, mandate_max_mills: Math.min(a.mandate_max_mills, t.max_mills), spend_token: t };
  }
  return get('SELECT * FROM agents WHERE key_hash = ?', hash(key)) || null;
};
function agentFrom(req) {
  const key = keyFrom(req);
  if (key) return agentByKey(key);
  // The agent console runs paid calls with the login session, marked by this header (plain bots never send it).
  if (req.get('x-setlq-console') === '1') {
    const u = auth.userFrom(req);
    if (u?.role === 'agent' && u.agent_id) return get('SELECT * FROM agents WHERE id = ?', u.agent_id) || null;
  }
  return null;
}
const newKey = (p = 'stq') => `${p}_test_${crypto.randomBytes(18).toString('hex')}`;
const keyHint = (key) => `${key.slice(0, 13)}…${key.slice(-4)}`;
async function makeAgent({ name, email, company }) {
  const cust = await billing.createCustomer({ name: company || name, email, company });
  const key = newKey(), agentId = id('agt');
  run('INSERT INTO agents (id, name, email, key_hash, key_hint, stripe_customer, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', agentId, company || name, email, hash(key), keyHint(key), cust.id, now());
  emit({ type: 'signup', agent: company || name });
  // First-time signup: $10 welcome credit as a Stripe promotional credit grant, on a metered subscription.
  await billing.welcomeCredit(agentId, cust.id, emit).catch((e) => console.error('welcome credit failed:', e.message));
  return { key, agent: get('SELECT * FROM agents WHERE id = ?', agentId) };
}
function needAgent(req, res, next) {
  const a = agentFrom(req);
  if (!a) return res.status(401).json({ error: 'invalid_api_key', message: 'Send Authorization: Bearer <your Setlq key>. Get one at /signup.' });
  req.agent = a;
  next();
}
const dayStart = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.getTime(); };
const spentToday = (agentId) => get("SELECT COALESCE(SUM(price_mills), 0) AS m FROM reads WHERE agent_id = ? AND status = 'paid' AND created_at >= ?", agentId, dayStart()).m;
const mandateOf = (a) => {
  const spent = spentToday(a.id);
  return { max_per_crawl_usd: usd(a.mandate_max_mills), daily_budget_usd: usd(a.mandate_daily_mills), purposes: a.mandate_purposes.split(',').filter(Boolean),
    spent_today_usd: usd(spent), left_today_usd: usd(Math.max(0, a.mandate_daily_mills - spent)) };
};
const publicAgent = (a) => ({
  id: a.id, name: a.name, email: a.email, key_hint: a.key_hint, balance_usd: usd(a.balance_mills), balance_mills: a.balance_mills,
  has_plan: !!a.stripe_subscription, stripe_customer: a.stripe_customer, country: a.country, paid_currency: a.paid_currency,
  card: a.card_last4 ? { brand: a.card_brand, last4: a.card_last4, country: a.card_country } : null,
  auto_topup: a.auto_topup, low_balance_usd: usd(billing.LOW_BALANCE_MILLS), mandate: mandateOf(a),
  welcome_usd: usd(get('SELECT delta_mills AS m FROM ledger WHERE id = ?', `welcome-${a.id}`)?.m || 0),
  bought_usd: usd(get("SELECT COALESCE(SUM(delta_mills), 0) AS m FROM ledger WHERE agent_id = ? AND reason = 'top-up'", a.id).m),
  billing_mode: a.billing_mode, postpaid_limit_usd: usd(a.postpaid_limit_mills), owed_usd: usd(Math.max(0, -a.balance_mills)), frozen: !!a.frozen,
  plan: a.plan ? { id: a.plan, name: billing.PLANS[a.plan]?.name, seats: a.plan_seats, status: a.plan_status, subscription: a.plan_subscription } : null,
});
// Postpaid agents may run below zero, down to their monthly limit; the Stripe invoice collects it.
const floorOf = (a) => (a.billing_mode === 'postpaid' ? -a.postpaid_limit_mills : 0);
const paidFrom = (a, mills) => (a.balance_mills >= mills ? (a.billing_mode === 'postpaid' ? 'Crawl credits (Stripe credit grant), used before postpaid' : 'Credit balance (Stripe credit grant)')
  : 'Postpaid: added to this month\'s Stripe usage invoice');
const fresh = (agentId) => get('SELECT * FROM agents WHERE id = ?', agentId);

app.post('/api/agents', async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 60);
  const email = String(req.body?.email || '').trim().slice(0, 120);
  const company = String(req.body?.company || '').trim().slice(0, 80);
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Name and a valid email are required.' });
  try {
    const { key, agent } = await makeAgent({ name, email, company });
    res.json({ api_key: key, agent: publicAgent(agent) });
  } catch (e) {
    res.status(502).json({ error: `Stripe: ${e.message}` });
  }
});

// ---- accounts ----
const sessionView = (u) => {
  const a = u.agent_id ? get('SELECT * FROM agents WHERE id = ?', u.agent_id) : null;
  return { user: auth.publicUser(u), agent: a ? publicAgent(a) : null, site: u.site_id ? siteView(siteById(u.site_id), true) : null };
};
app.post('/api/auth/signup', async (req, res) => {
  const b = req.body || {};
  if (b.role === 'publisher') b.role = 'site';
  const err = auth.validSignup(b);
  if (err) return res.status(400).json({ error: err });
  try {
    let key = null, agentId = null;
    if (b.role === 'agent') {
      const made = await makeAgent({ name: String(b.name).trim(), email: auth.normEmail(b.email), company: String(b.company || '').trim() });
      key = made.key; agentId = made.agent.id;
    }
    const u = auth.createUser({ ...b, agentId });
    auth.startSession(res, u, req);
    res.json({ ...sessionView(u), api_key: key, next: '/onboarding' });
  } catch (e) {
    res.status(502).json({ error: `Stripe: ${e.message}` });
  }
});
app.post('/api/auth/login', (req, res) => {
  const u = auth.checkLogin(req.body?.email, req.body?.password);
  if (!u) return res.status(401).json({ error: 'Email or password is not right.' });
  auth.startSession(res, u, req);
  res.json({ ...sessionView(u), next: u.onboarded ? home(u) : '/onboarding' });
});
// One-click demo accounts for judges and first-time visitors (no password: the session is the login).
app.post('/api/auth/demo', async (req, res) => {
  const role = ['site', 'publisher'].includes(req.body?.role) ? 'site' : 'agent';
  const email = role === 'agent' ? 'demo-agent@setlq.test' : 'demo-publisher@setlq.test';
  try {
    let u = get('SELECT * FROM users WHERE email = ?', email);
    if (!u) {
      const agentId = role === 'agent' ? (await makeAgent({ name: 'Demo agent', email, company: 'Atlas Research (demo)' })).agent.id : null;
      u = auth.createUser({ email, password: crypto.randomBytes(24).toString('hex'), name: role === 'agent' ? 'Demo agent' : 'Demo site owner', company: role === 'agent' ? 'Atlas Research (demo)' : 'Harbourline Freight', role, agentId });
    }
    if (role === 'site' && !u.site_id) { run('UPDATE users SET site_id = ? WHERE id = ?', DEMO_SITE, u.id); u = get('SELECT * FROM users WHERE id = ?', u.id); }
    auth.startSession(res, u, req);
    res.json({ ...sessionView(u), next: u.onboarded ? home(u) : '/onboarding' });
  } catch (e) {
    res.status(502).json({ error: `Stripe: ${e.message}` });
  }
});
app.post('/api/auth/logout', (req, res) => { auth.endSession(req, res); res.json({ ok: true }); });
app.get('/api/auth/me', (req, res) => {
  const u = auth.userFrom(req);
  res.json(u ? sessionView(u) : { user: null });
});
app.post('/api/auth/onboarded', auth.needUser(), (req, res) => {
  run('UPDATE users SET onboarded = 1 WHERE id = ?', req.user.id);
  res.json({ next: home(req.user) });
});
// New API key for the logged-in agent; the old one stops working at once. Shown once.
app.post('/api/agent/key', auth.needUser('agent'), (req, res) => {
  const key = newKey();
  run('UPDATE agents SET key_hash = ?, key_hint = ? WHERE id = ?', hash(key), keyHint(key), req.user.agent_id);
  res.json({ api_key: key, key_hint: keyHint(key) });
});
// The spending mandate: what the agent may pay for without a person approving each crawl.
app.put('/api/agent/mandate', needAgent, (req, res) => {
  const max = Math.round(Number(req.body?.max_per_crawl_usd) * 1000), daily = Math.round(Number(req.body?.daily_budget_usd) * 1000);
  const purposes = [...new Set([].concat(req.body?.purposes || []))].filter((p) => PURPOSES[p]);
  if (!(max >= 1 && max <= 1000)) return res.status(400).json({ error: 'Set a per-crawl cap between $0.001 and $1.00.' });
  if (!(daily >= max && daily <= 500000)) return res.status(400).json({ error: 'Set a daily budget of at least the per-crawl cap, up to $500.' });
  if (!purposes.length) return res.status(400).json({ error: 'Allow at least one purpose.' });
  run('UPDATE agents SET mandate_max_mills = ?, mandate_daily_mills = ?, mandate_purposes = ? WHERE id = ?', max, daily, purposes.join(','), req.agent.id);
  res.json({ agent: publicAgent(fresh(req.agent.id)) });
});

app.get('/api/me', needAgent, (req, res) => {
  const reads = all(`SELECT r.id, r.kind, r.path, r.url, r.price_mills, r.status, r.purpose, r.reason, r.metered, r.created_at, s.name AS site_name
    FROM reads r LEFT JOIN sites s ON s.id = r.site_id WHERE r.agent_id = ? ORDER BY r.created_at DESC LIMIT 40`, req.agent.id);
  const topups = all("SELECT delta_mills, ref, created_at FROM ledger WHERE agent_id = ? AND reason = 'top-up' ORDER BY created_at DESC", req.agent.id);
  res.json({ agent: publicAgent(req.agent), reads, topups });
});

app.post('/api/checkout', needAgent, async (req, res) => {
  try {
    const back = ['/agent', '/onboarding'].includes(req.body?.return) ? req.body.return : '/agent';
    const s = await billing.startCheckout(req.agent, Number(req.body?.pack || 10), origin(req), back);
    emit({ type: 'checkout', agent: req.agent.name, pack: Number(req.body?.pack || 10) });
    res.json({ url: s.url, id: s.id, mode: s.mode });
  } catch (e) {
    res.status(502).json({ error: `Stripe: ${e.message}` });
  }
});
// Return page check. The webhook is the main path; this covers a slow webhook. Both run fulfil once.
app.post('/api/checkout/confirm', needAgent, async (req, res) => {
  try {
    const s = await billing.stripe.checkout.sessions.retrieve(String(req.body?.session_id || ''));
    if (s.metadata?.agent_id !== req.agent.id) return res.status(403).json({ error: 'Not your session' });
    const r = await billing.fulfill(s, emit);
    res.json({ ...r, agent: publicAgent(fresh(req.agent.id)) });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});
// Auto top-up: pick a pack (0 turns it off). Needs a card saved by an earlier Checkout.
app.post('/api/autotopup', needAgent, (req, res) => {
  const pack = Number(req.body?.pack || 0);
  if (pack && !billing.PACKS[pack]) return res.status(400).json({ error: 'Unknown pack' });
  if (pack && !req.agent.payment_method) return res.status(400).json({ error: 'Buy a pack with Checkout first, so a card is saved for auto top-up.' });
  if (pack && req.agent.billing_mode === 'postpaid') return res.status(400).json({ error: 'Postpaid agents are billed monthly, so auto top-up is off.' });
  run('UPDATE agents SET auto_topup = ? WHERE id = ?', pack, req.agent.id);
  res.json({ agent: publicAgent(fresh(req.agent.id)) });
});
// ---- billing modes, plans, refunds, holds, payment scenarios ----
const wrap = (fn) => async (req, res) => { try { res.json(await fn(req, res)); } catch (e) { res.status(e.status || 502).json({ error: e.message }); } };
const backOf = (req) => (['/agent', '/onboarding'].includes(req.body?.return) ? req.body.return : '/agent');
app.post('/api/billing/mode', needAgent, wrap(async (req) => {
  const mode = req.body?.mode === 'postpaid' ? 'postpaid' : 'prepaid';
  const limit = Math.round(Number(req.body?.limit_usd || 50) * 1000);
  if (limit < 5000 || limit > 500000) throw Object.assign(new Error('Postpaid limit must be between $5 and $500.'), { status: 400 });
  const a = req.agent;
  if (mode === 'prepaid') {
    if (a.balance_mills < 0) throw Object.assign(new Error('Settle the open usage first, then switch back to prepaid.'), { status: 400 });
    run("UPDATE agents SET billing_mode = 'prepaid' WHERE id = ?", a.id);
    return { agent: publicAgent(fresh(a.id)) };
  }
  run('UPDATE agents SET postpaid_limit_mills = ? WHERE id = ?', limit, a.id);
  if (a.payment_method) { await billing.enablePostpaid(a.id, a.payment_method, emit); return { agent: publicAgent(fresh(a.id)) }; }
  const s = await billing.startCardSetup(a, origin(req), backOf(req)); // save a card first, no charge
  return { url: s.url };
}));
app.post('/api/billing/settle', needAgent, wrap(async (req) => ({ invoice: await billing.settleNow(req.agent, emit), agent: publicAgent(fresh(req.agent.id)) })));
app.post('/api/plan', needAgent, wrap(async (req) => {
  const plan = String(req.body?.plan || '');
  if (!billing.PLANS[plan]) throw Object.assign(new Error('Unknown plan'), { status: 400 });
  const s = await billing.startPlanCheckout(req.agent, plan, Number(req.body?.seats || 0), origin(req), backOf(req));
  return { url: s.url };
}));
app.post('/api/plan/seats', needAgent, wrap(async (req) => ({ plan: await billing.changeSeats(req.agent, Number(req.body?.seats)), agent: publicAgent(fresh(req.agent.id)) })));
app.get('/api/payments', needAgent, wrap(async (req) => ({
  topups: all('SELECT session_id AS ref, mills, refunded_mills, source, currency, amount, created_at FROM fulfilled WHERE agent_id = ? ORDER BY created_at DESC LIMIT 20', req.agent.id),
  holds: all('SELECT * FROM holds WHERE agent_id = ? ORDER BY created_at DESC LIMIT 10', req.agent.id),
  disputes: all('SELECT * FROM disputes WHERE agent_id = ? ORDER BY created_at DESC LIMIT 10', req.agent.id),
  invoices: all("SELECT ref AS id, delta_mills AS mills, created_at FROM ledger WHERE agent_id = ? AND reason = 'postpaid' ORDER BY created_at DESC LIMIT 10", req.agent.id),
})));
app.post('/api/refund', needAgent, wrap(async (req) => ({ refund: await billing.refundTopUp(req.agent, String(req.body?.ref || ''), req.body?.amount_usd ? Math.round(Number(req.body.amount_usd) * 1000) : null, emit), agent: publicAgent(fresh(req.agent.id)) })));
app.post('/api/hold', needAgent, wrap(async (req) => ({ hold: await billing.placeHold(req.agent, Math.round(Number(req.body?.amount_usd || 20) * 1000), emit), agent: publicAgent(fresh(req.agent.id)) })));
app.post('/api/hold/:id/capture', needAgent, wrap(async (req) => ({ hold: await billing.captureHold(req.agent, req.params.id, emit), agent: publicAgent(fresh(req.agent.id)) })));
app.post('/api/scenario', needAgent, wrap(async (req) => ({ result: await billing.runScenario(req.agent, String(req.body?.scenario || ''), emit), agent: publicAgent(fresh(req.agent.id)) })));
// AI spending review: looks at the last 7 days and proposes rules that fit.
app.post('/api/agent/ai-review', needAgent, wrap(async (req) => {
  const a = req.agent, since = now() - 7 * 86400000;
  const rows = all('SELECT r.*, s.name AS site_name FROM reads r LEFT JOIN sites s ON s.id = r.site_id WHERE r.agent_id = ? AND r.created_at >= ?', a.id, since);
  const paid = rows.filter((r) => r.status === 'paid');
  const group = (arr, k) => Object.values(arr.reduce((m, r) => { const key = r[k] || 'unknown'; (m[key] ||= { key, n: 0, spent: 0 }); m[key].n++; m[key].spent += (r.price_mills || 0) / 1000; return m; }, {})).sort((x, y) => y.spent - x.spent);
  const days = group(paid.map((r) => ({ ...r, day: new Date(r.created_at).toISOString().slice(0, 10) })), 'day');
  const out = await reviewSpend({ cap: a.mandate_max_mills / 1000, daily: a.mandate_daily_mills / 1000, purposes: a.mandate_purposes.split(','),
    paid: paid.length, spent: paid.reduce((t, r) => t + r.price_mills, 0) / 1000, blocked: rows.filter((r) => r.status === 'blocked').length, denied: rows.filter((r) => r.status === 'denied').length,
    maxDay: days[0]?.spent || 0, maxPrice: Math.max(0, ...paid.map((r) => r.price_mills)) / 1000,
    bySite: group(paid, 'site_name').slice(0, 6).map((x) => ({ name: x.key, n: x.n, spent: x.spent })),
    reasons: group(rows.filter((r) => r.status !== 'paid'), 'reason').map((x) => ({ reason: x.key, n: x.n })),
    byPurpose: group(paid, 'purpose').map((x) => ({ purpose: x.key, spent: x.spent })) });
  const sg = out.suggested || {};
  sg.max_per_crawl_usd = Math.min(1, Math.max(0.001, Number(sg.max_per_crawl_usd) || a.mandate_max_mills / 1000));
  sg.daily_budget_usd = Math.min(500, Math.max(sg.max_per_crawl_usd, Number(sg.daily_budget_usd) || a.mandate_daily_mills / 1000));
  sg.purposes = (sg.purposes || []).filter((x) => PURPOSES[x]); if (!sg.purposes.length) sg.purposes = a.mandate_purposes.split(',');
  return { review: { ...out, suggested: sg } };
}));
app.post('/api/agent/spend-token', needAgent, wrap(async (req) => {
  const max = Math.round(Number(req.body?.max_usd || 0.05) * 1000), minutes = Math.min(60, Math.max(1, Number(req.body?.minutes || 15)));
  if (max < 1 || max > 1000) throw Object.assign(new Error('Max is $0.001 to $1.'), { status: 400 });
  const site = req.body?.site_id ? siteById(String(req.body.site_id)) : null;
  const token = newKey('spt');
  run('INSERT INTO spend_tokens (id, agent_id, token_hash, max_mills, site_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id('tok'), req.agent.id, hash(token), max, site?.id || null, now() + minutes * 60000, now());
  return { spend_token: token, max_usd: usd(max), site: site?.name || 'any site', expires_in_minutes: minutes, single_use: true };
}));

// ---- MCP: AI assistants and agent frameworks use Setlq as tools (JSON-RPC over HTTP, Streamable HTTP transport) ----
const MCP_TOOLS = [
  { name: 'setlq_list_sites', description: 'List sites and creators on the Setlq network with their paid paths, prices and licences.', inputSchema: { type: 'object', properties: {} } },
  { name: 'setlq_authorize', description: 'Free preflight: would a crawl of this URL be allowed, and at what price? Shows every check.', inputSchema: { type: 'object', properties: { url: { type: 'string' }, purpose: { type: 'string', enum: ['search', 'answer', 'training'] } }, required: ['url'] } },
  { name: 'setlq_crawl', description: 'Crawl a paid URL. Charged at the site price; returns the page as JSON and markdown with a receipt.', inputSchema: { type: 'object', properties: { url: { type: 'string' }, purpose: { type: 'string', enum: ['search', 'answer', 'training'] } }, required: ['url'] } },
  { name: 'setlq_answer', description: 'Buy a cited answer from the sites on the network. Charged per answer plus metered AI tokens.', inputSchema: { type: 'object', properties: { question: { type: 'string' }, site: { type: 'string' } }, required: ['question'] } },
  { name: 'setlq_balance', description: 'Credit balance, billing mode and today\'s spending rules for this key.', inputSchema: { type: 'object', properties: {} } },
];
app.post('/mcp', async (req, res) => {
  const m = req.body || {}, reply = (result) => res.json({ jsonrpc: '2.0', id: m.id ?? null, result });
  const fail = (code, message) => res.json({ jsonrpc: '2.0', id: m.id ?? null, error: { code, message } });
  if (m.method === 'initialize') return reply({ protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'setlq', version: '1.0.0' }, instructions: 'Setlq lets AI agents pay per crawl. Send your Setlq key as Authorization: Bearer stq_...' });
  if (m.method?.startsWith('notifications/')) return res.status(202).end();
  if (m.method === 'ping') return reply({});
  if (m.method === 'tools/list') return reply({ tools: MCP_TOOLS });
  if (m.method !== 'tools/call') return fail(-32601, 'Method not found');
  const a = m.params?.arguments || {}, auth0 = req.get('authorization');
  const call = async (path, opts = {}) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { ...opts, headers: { 'content-type': 'application/json', 'user-agent': 'SetlqAgent/1.0 (MCP)', ...(auth0 && { authorization: auth0 }), ...(a.purpose && { 'setlq-purpose': a.purpose }) } }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  let out;
  try {
    const n = m.params?.name;
    if (n === 'setlq_list_sites') out = await call('/v1/sites');
    else if (n === 'setlq_authorize') out = await call(`/v1/authorize?url=${encodeURIComponent(a.url || '')}`);
    else if (n === 'setlq_crawl') out = await call(`/v1/crawl?url=${encodeURIComponent(a.url || '')}`);
    else if (n === 'setlq_answer') out = await call('/v1/answer', { method: 'POST', body: JSON.stringify({ question: a.question, site: a.site }) });
    else if (n === 'setlq_balance') { const ag = agentFrom(req); out = ag ? { status: 200, body: publicAgent(ag) } : { status: 401, body: { error: 'Send Authorization: Bearer <Setlq key>' } }; }
    else return fail(-32602, 'Unknown tool');
  } catch (e) { return reply({ content: [{ type: 'text', text: e.message }], isError: true }); }
  reply({ content: [{ type: 'text', text: JSON.stringify(out.body, null, 1).slice(0, 60000) }], isError: out.status >= 400, structuredContent: { status: out.status } });
});
app.get('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Use POST with JSON-RPC (MCP Streamable HTTP).' }));

app.post('/api/portal', needAgent, async (req, res) => {
  try { res.json({ url: (await billing.portal(req.agent, `${origin(req)}/agent`)).url }); } catch (e) { res.status(502).json({ error: `Stripe: ${e.message}` }); }
});
app.get('/api/proof', needAgent, async (req, res) => {
  try { res.json(await billing.proof(req.agent)); } catch (e) { res.status(502).json({ error: e.message }); }
});

// ---- the crawl gate: every paid request passes these checks, in order ----
const AI_BOTS = /GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-User|Claude-SearchBot|anthropic-ai|PerplexityBot|Perplexity-User|CCBot|Bytespider|Amazonbot|Google-Extended|Applebot-Extended|meta-externalagent|cohere-ai|Diffbot|YouBot|SetlqAgent/i;
// Browsers cannot set User-Agent, so the in-page demos send the bot name in x-simulate-ua.
const uaOf = (req) => req.get('x-simulate-ua') || req.get('user-agent') || '';
const botOf = (ua) => String(ua || '').match(AI_BOTS)?.[0] || null;
const purposeOf = (req, fallback) => String(req.get('setlq-purpose') || req.query.purpose || req.body?.purpose || fallback).toLowerCase();

function evaluate({ agent, bot, site, kind, rule, tier, mills, purpose, label }) {
  const checks = [];
  const add = (step, ok, detail) => { checks.push({ step, ok, detail }); return ok; };
  const out = (status, decision, code, message) => ({ status, decision, code, message, checks, mills, purpose, kind, site, tier, label, spend_token: agent?.spend_token || null });
  add('site', true, `${site.name} · ${site.kind} · ${site.country} · ${GATES[site.gate] || GATES.open}`);
  if (kind === 'page') {
    add('price', true, rule ? `${rule.pattern} → ${TIERS[tier].name}, ${$3(mills)} per crawl (set by ${site.name})` : 'No paid rule matches this path, so it is free');
    if (!rule) return out(200, 'free', 'free', 'This path is not priced. The site serves it as usual.');
  } else add('price', true, `Cited answer from ${site.name}: ${$3(mills)} (set by ${site.name})`);
  if (!add('identify', !!agent, agent ? `Setlq key belongs to ${agent.name}` : `${bot || 'Unknown client'} sent no Setlq key`))
    return out(402, 'payment_required', 'no_key', `${site.name} charges AI agents for this. Send a Setlq key.`);
  if (agent.spend_token?.site_id && agent.spend_token.site_id !== site.id) { add('token', false, `Spend token is for ${agent.spend_token.site_id} only`); return out(403, 'denied', 'token_wrong_site', 'This single-use token is not valid for this site.'); }
  if (agent.spend_token) add('token', true, `Single-use token, up to ${$3(agent.spend_token.max_mills)}, ${agent.spend_token.site_id ? 'for ' + agent.spend_token.site_id : 'any site'}`);
  if (agent.frozen) { add('account', false, 'Account paused: a card payment is under dispute'); return out(403, 'denied', 'account_frozen', 'This account is paused while a payment dispute is open.'); }
  if (!add('licence', !!site.policy[purpose], site.policy[purpose] ? `${site.name} licenses "${purpose}": ${PURPOSES[purpose]}` : `${site.name} does not license "${purpose}"`))
    return out(403, 'denied', 'purpose_not_licensed', `${site.name} does not sell ${purpose} access. Licensed: ${Object.keys(site.policy).filter((k) => site.policy[k]).join(', ')}.`);
  const allowed = agent.mandate_purposes.split(',');
  if (!add('mandate', allowed.includes(purpose), allowed.includes(purpose) ? `Owner allows "${purpose}" crawls` : `Owner has not allowed "${purpose}" crawls`))
    return out(403, 'denied', 'outside_mandate', `Your spending rules do not allow "${purpose}". Change them in the agent console.`);
  if (!add('price_cap', mills <= agent.mandate_max_mills, `${$3(mills)} vs cap ${$3(agent.mandate_max_mills)} per crawl`))
    return out(403, 'denied', 'over_price_cap', `This costs ${$3(mills)}, above your cap of ${$3(agent.mandate_max_mills)} per crawl.`);
  const spent = spentToday(agent.id);
  if (!add('daily_budget', spent + mills <= agent.mandate_daily_mills, `${$3(spent)} of ${$3(agent.mandate_daily_mills)} spent today`))
    return out(403, 'denied', 'daily_budget_spent', `Today's budget of ${$3(agent.mandate_daily_mills)} is used up.`);
  const floor = floorOf(agent);
  const creditDetail = agent.billing_mode === 'postpaid'
    ? `Postpaid: ${$3(Math.max(0, agent.balance_mills))} credits + ${$3(Math.min(agent.postpaid_limit_mills, agent.balance_mills - floor))} left on a ${$3(agent.postpaid_limit_mills)} monthly limit`
    : `Credit balance ${$3(agent.balance_mills)}`;
  if (!add('credit', agent.balance_mills - floor >= mills, creditDetail))
    return out(402, 'payment_required', 'no_credit', agent.billing_mode === 'postpaid' ? 'Postpaid limit reached. Settle the invoice or raise the limit.' : 'Not enough Setlq credit for this request.');
  return out(200, 'allow', 'authorized', `${agent.name} is authorized to pay ${$3(mills)} for this ${kind}.`);
}

// A refused request: log it, start an auto top-up if that is the fix, and build the 402 or 403 reply.
function refusal(req, ev, agent, bot) {
  const who = agent?.name || bot || 'unknown agent';
  run('INSERT INTO reads (id, agent_id, agent_name, kind, path, url, site_id, purpose, reason, price_mills, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id('rd'), agent?.id ?? null, who, ev.kind, ev.label, ev.kind === 'page' ? ev.label : null, ev.site.id, ev.purpose, ev.code, ev.mills, ev.status === 402 ? 'blocked' : 'denied', now());
  emit({ type: ev.status === 402 ? 'blocked' : 'denied', agent: who, site: ev.site.name, site_id: ev.site.id, path: ev.label, price_mills: ev.mills, reason: ev.code, purpose: ev.purpose });
  const topUp = `${origin(req)}/agent`;
  const charging = ev.code === 'no_credit' && !!(agent?.auto_topup && agent.payment_method);
  if (charging) billing.autoTopUp(agent, emit).catch(() => {});
  const headers = ev.status === 402 ? { 'Payment-Required': `price=${usd(ev.mills)}; currency=USD; top-up=${topUp}`, ...(charging && { 'Retry-After': '3' }) } : {};
  return { status: ev.status, headers, body: {
    error: ev.code, decision: ev.decision, message: ev.message, price_usd: usd(ev.mills), site: ev.site.name, purpose: ev.purpose, checks: ev.checks,
    ...(agent && { balance_usd: usd(agent.balance_mills), mandate: mandateOf(agent) }), top_up_url: topUp, docs: `${origin(req)}/agent#api`,
    ...(charging && { auto_topup: 'charging your saved card now', retry_after_seconds: 3 }),
  } };
}
const send = (res, r) => res.status(r.status).set(r.headers).json(r.body);

// Take payment before doing the work, so parallel requests can never overspend. Returns the receipt, or null if credit ran out.
function charge(agentId, ev) {
  const readId = id('rd');
  const before = fresh(agentId);
  if (!moveCredits(agentId, -ev.mills, ev.kind, ev.label, `spend-${readId}`, floorOf(before))) return null;
  if (ev.spend_token) run('UPDATE spend_tokens SET used_at = ?, used_read = ? WHERE id = ?', now(), readId, ev.spend_token.id); // single use
  const agent = fresh(agentId);
  run('INSERT INTO reads (id, agent_id, agent_name, kind, path, url, site_id, purpose, price_mills, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    readId, agent.id, agent.name, ev.kind, ev.label, ev.kind === 'page' ? ev.label : null, ev.site.id, ev.purpose, ev.mills, 'paid', now());
  emit({ type: 'paid', kind: ev.kind, agent: agent.name, site: ev.site.name, site_id: ev.site.id, path: ev.label, price_mills: ev.mills, purpose: ev.purpose, balance_mills: agent.balance_mills, country: agent.country, site_country: ev.site.country });
  billing.meterRead(agent, { id: readId, kind: ev.kind, price_mills: ev.mills }).catch((e) => console.error('meter event failed:', e.message));
  if (agent.billing_mode !== 'postpaid' && agent.balance_mills < billing.LOW_BALANCE_MILLS && agent.auto_topup) billing.autoTopUp(agent, emit).catch(() => {});
  return {
    id: readId, crawled: ev.label, kind: ev.kind, purpose: ev.purpose, tier: ev.tier ? TIERS[ev.tier].name : null,
    site: { id: ev.site.id, name: ev.site.name, kind: ev.site.kind, country: ev.site.country }, licence: ev.site.licence,
    price_usd: usd(ev.mills), currency: 'USD', paid_from: paidFrom(before, ev.mills), balance_usd: usd(agent.balance_mills),
    mandate: mandateOf(agent), cross_border: !!agent.country && agent.country !== ev.site.country,
    stripe: { customer: agent.stripe_customer, meter_event: billing.METERS[ev.kind], value_mills: ev.mills }, at: new Date().toISOString(),
  };
}
const refund = (agentId, receipt) => {
  moveCredits(agentId, Math.round(receipt.price_usd * 1000), 'refund', receipt.id, `refund-${receipt.id}`);
  run("UPDATE reads SET status = 'refunded' WHERE id = ?", receipt.id);
};
const receiptHeaders = (r) => ({ 'Setlq-Charged': `${r.price_usd} USD`, 'Setlq-Receipt': r.id });

// Price + checks for one URL, for any caller. Returns { error } when the URL is not on the network.
function gateFor(req, raw, agent, ua, purpose) {
  const p = priceUrl(raw);
  if (p.error) return p;
  if (!PURPOSES[purpose]) return { error: 'bad_purpose' };
  const ev = evaluate({ agent, bot: botOf(ua), site: p.site, kind: 'page', rule: p.rule, tier: p.tier, mills: p.mills, purpose, label: p.url });
  return { p, ev };
}
const gateError = (res, g) => res.status(g.error === 'bad_purpose' ? 400 : 404).json({
  error: g.error, message: g.error === 'bad_purpose' ? `purpose must be one of: ${Object.keys(PURPOSES).join(', ')}` : g.error === 'bad_url' ? 'Send a full URL in ?url=' : `${g.host} is not on the Setlq network. See /v1/sites.`,
});

// Free preflight: would this crawl be allowed, and what would it cost? Nothing is charged or logged.
app.get('/v1/authorize', (req, res) => {
  const agent = agentFrom(req), ua = uaOf(req);
  const g = gateFor(req, String(req.query.url || ''), agent, ua, purposeOf(req, 'search'));
  if (g.error) return gateError(res, g);
  res.json({ authorized: ['allow', 'free'].includes(g.ev.decision), decision: g.ev.decision, code: g.ev.code, message: g.ev.message, url: g.p.url,
    site: g.p.site.name, price_usd: usd(g.ev.mills), purpose: g.ev.purpose, checks: g.ev.checks, ...(agent && { mandate: mandateOf(agent), balance_usd: usd(agent.balance_mills) }) });
});

// Hosted gateway: Setlq runs the connector for hosted sites and returns the page as clean JSON + markdown.
async function crawl(req, res, raw) {
  const agent = agentFrom(req), ua = uaOf(req);
  const g = gateFor(req, raw, agent, ua, purposeOf(req, 'search'));
  if (g.error) return gateError(res, g);
  const { p, ev } = g;
  if (!p.mock) return res.status(409).json({ error: 'fetch_from_site', message: `${p.site.name} runs its own Setlq connector. Request ${p.url} directly with your key in the Setlq-Key header.`, url: p.url, checks: ev.checks });
  if (!['allow', 'free'].includes(ev.decision)) return send(res, refusal(req, ev, agent, botOf(ua)));
  const receipt = ev.decision === 'allow' ? charge(agent.id, ev) : null;
  if (ev.decision === 'allow' && !receipt) return send(res, refusal(req, { ...ev, status: 402, decision: 'payment_required', code: 'no_credit', message: 'Not enough Setlq credit for this request.' }, fresh(agent.id), botOf(ua)));
  try {
    let pkg = p.cached?.package_json && JSON.parse(p.cached.package_json), cached = !!pkg;
    if (!pkg) {
      pkg = await packagePage(p.mock, p.url);
      pkg.licence = p.site.licence;
      if (pkg.generated_by !== 'fallback-extractor') run('INSERT INTO page_cache (url, package_json) VALUES (?, ?) ON CONFLICT(url) DO UPDATE SET package_json = excluded.package_json', p.url, JSON.stringify(pkg));
    }
    // Videos and photos: the package carries the transcript or caption; the full file is a short-lived link tied to the receipt.
    const media = p.mock.media;
    const asset = media && { ...media, url: `${p.url}.${media.type === 'video' ? 'mp4' : 'jpg'}?setlq_receipt=${receipt?.id || 'free'}&expires=${Date.now() + 600000}`, expires_in_seconds: 600 };
    if (receipt && media) receipt.media = media.type;
    res.set(receipt ? receiptHeaders(receipt) : {}).json({ decision: ev.decision, receipt, checks: ev.checks, page: pkg, ...(asset && { asset }), cached, generated_by: pkg.generated_by,
      ...(receipt && { charged_usd: receipt.price_usd, balance_usd: receipt.balance_usd, read_id: receipt.id }) });
  } catch (e) {
    if (receipt) refund(agent.id, receipt);
    res.status(500).json({ error: 'work_failed', message: e.message, refunded_usd: receipt?.price_usd || 0 });
  }
}
app.get('/v1/crawl', (req, res, next) => crawl(req, res, String(req.query.url || '')).catch(next));
app.get('/v1/page', (req, res, next) => crawl(req, res, String(req.query.url || req.query.path || '')).catch(next));

// Connector endpoint: a site's own server asks Setlq about each bot request and relays the answer.
// Auth: Authorization: Bearer <site key>. Body: { url, agent_key?, user_agent?, purpose? }. Always 200; read `decision`.
app.post('/v1/gate', (req, res) => {
  const key = (req.get('authorization') || '').match(/^Bearer\s+(sst_\S+)/i)?.[1];
  const site = key && parseSite(get('SELECT * FROM sites WHERE key_hash = ?', hash(key)));
  if (!site) return res.status(401).json({ error: 'invalid_site_key', message: 'Send Authorization: Bearer <site key> from your site console.' });
  const b = req.body || {};
  let raw = String(b.url || b.path || '/');
  if (raw.startsWith('/')) raw = `https://${site.domain}${raw}`;
  const ua = String(b.user_agent || ''), agent = agentByKey(b.agent_key), purpose = String(b.purpose || 'search').toLowerCase();
  if (!agent && !botOf(ua)) return res.json({ decision: 'free', status: 200, reason: 'not_an_ai_agent' }); // people browse as usual
  const g = gateFor(req, raw, agent, ua, purpose);
  if (g.error) return res.json({ decision: 'free', status: 200, reason: g.error });
  if (g.p.site.id !== site.id) return res.status(403).json({ error: 'wrong_site', message: 'That URL belongs to another site.' });
  // The first live call proves the connector is installed.
  if (!site.connected_at || (!site.connector && CONNECTORS[b.connector])) run('UPDATE sites SET connected_at = COALESCE(connected_at, ?), connector = COALESCE(connector, ?) WHERE id = ?', now(), CONNECTORS[b.connector] ? b.connector : null, site.id);
  const { ev } = g;
  if (ev.decision === 'free') return res.json({ decision: 'free', status: 200, checks: ev.checks });
  if (ev.decision !== 'allow') { const r = refusal(req, ev, agent, botOf(ua)); return res.json({ decision: ev.decision, status: r.status, headers: r.headers, body: r.body }); }
  const receipt = charge(agent.id, ev);
  if (!receipt) { const r = refusal(req, { ...ev, status: 402, decision: 'payment_required', code: 'no_credit', message: 'Not enough Setlq credit.' }, fresh(agent.id), botOf(ua)); return res.json({ decision: 'payment_required', status: 402, headers: r.headers, body: r.body }); }
  res.json({ decision: 'allow', status: 200, headers: receiptHeaders(receipt), receipt, checks: ev.checks });
});

// Cited answers from one site's pages, priced by that site.
app.post('/v1/answer', async (req, res, next) => {
  try {
    const q = String(req.body?.question || '').trim().slice(0, 400);
    if (!q) return res.status(400).json({ error: 'question is required' });
    const want = req.body?.site ? String(req.body.site) : null;
    const top = retrieve(q, want ? MOCK_PAGES.filter((m) => m.site === want) : MOCK_PAGES);
    if (!top.length) return res.status(404).json({ error: 'no_sources', message: 'No site on the network answers that. Nothing was charged.' });
    const site = siteById(want || top[0].site), sources = top.filter((m) => m.site === site.id);
    const agent = agentFrom(req), ua = uaOf(req), purpose = purposeOf(req, 'answer');
    if (!PURPOSES[purpose]) return gateError(res, { error: 'bad_purpose' });
    const ev = evaluate({ agent, bot: botOf(ua), site, kind: 'answer', mills: site.answer_mills, purpose, label: q });
    if (ev.decision !== 'allow') return send(res, refusal(req, ev, agent, botOf(ua)));
    const receipt = charge(agent.id, ev);
    if (!receipt) return send(res, refusal(req, { ...ev, status: 402, decision: 'payment_required', code: 'no_credit', message: 'Not enough Setlq credit.' }, fresh(agent.id), botOf(ua)));
    try {
      const r = await answer(q, sources, (a) => a.url);
      // AI token metering: the model's tokens at wholesale cost plus Setlq's markup, metered in Stripe.
      const ai = billing.aiCost(r.ai_usage);
      if (ai) {
        const a2 = fresh(agent.id);
        ai.charged = moveCredits(agent.id, -ai.billed_mills, 'ai-tokens', receipt.id, `ai-${receipt.id}`, floorOf(a2));
        if (ai.charged) billing.meterAi(a2, receipt.id, ai.billed_mills).catch((e) => console.error('ai meter failed:', e.message));
        receipt.ai = ai; receipt.balance_usd = usd(fresh(agent.id).balance_mills);
      }
      res.set(receiptHeaders(receipt)).json({ question: q, decision: 'allow', receipt, checks: ev.checks, charged_usd: receipt.price_usd, balance_usd: receipt.balance_usd, read_id: receipt.id, ...r });
    } catch (e) {
      refund(agent.id, receipt);
      res.status(500).json({ error: 'work_failed', message: e.message, refunded_usd: receipt.price_usd });
    }
  } catch (e) { next(e); }
});

// ---- discovery: how agents find sites and prices without a human ----
const directory = (s, req) => ({ ...siteView(s, true), pages: s.mock ? MOCK_PAGES.filter((m) => m.site === s.id).map((m) => ({ url: m.url, title: m.title, section: m.section, published: m.date, media: m.media?.type || 'page' })) : [],
  llms_txt: `${origin(req)}/v1/sites/${s.id}/llms.txt` });
app.get('/v1/sites', (req, res) => res.json({ currency: 'USD', purposes: PURPOSES, tiers: TIERS, sites: all('SELECT * FROM sites ORDER BY mock DESC, name').map((r) => directory(parseSite(r), req)) }));
app.get('/v1/sites/:id', (req, res) => { const s = siteById(req.params.id); if (!s) return res.status(404).json({ error: 'not_found' }); res.json(directory(s, req)); });
app.get('/v1/pages', (req, res) => res.json({ pages: MOCK_PAGES.map((m) => { const p = priceUrl(m.url); return { url: m.url, path: m.url, site: p.site.name, title: m.title, tier: p.tier && TIERS[p.tier].name, price_usd: usd(p.mills) }; }) }));
const protocol = (req) => ({
  network: 'Setlq', currency: 'USD', unit: 'per request',
  get_key: `${origin(req)}/signup?role=agent`, auth: 'Authorization: Bearer <Setlq key> (or Setlq-Key: <key>)', purpose_header: `Setlq-Purpose: ${Object.keys(PURPOSES).join(' | ')}`,
  api: { sites: `${origin(req)}/v1/sites`, authorize: `${origin(req)}/v1/authorize?url={url}`, crawl: `${origin(req)}/v1/crawl?url={url}`, answer: `${origin(req)}/v1/answer`, connector_gate: `${origin(req)}/v1/gate` },
  checks: ['site is on the network', 'path has a paid rule (else free)', 'agent sent a Setlq key', 'site licenses the purpose', 'owner allows the purpose', 'price is under the per-crawl cap', 'daily budget has room', 'crawl credits, prepaid balance or postpaid limit covers it'],
  payment: 'Crawl credits first ($10 free at signup), then prepaid packs (Stripe Checkout, local currency, auto top-up) or postpaid (monthly Stripe usage invoice up to a limit). Plans: Pay as you go, Pro (7-day trial), Team (per seat). 402 = pay, 403 = not allowed, 200 = charged with a receipt.',
});
app.get('/.well-known/setlq.json', (req, res) => res.json(protocol(req)));
const llms = (req, sites) => {
  const p = protocol(req);
  return `# Setlq

> Sites and creators on this network charge AI agents per request: pages, videos, photos and posts. People browse as usual. Every paid crawl passes a fixed set of checks and returns a receipt.

## Sites and prices (USD)
${sites.map((s) => `- ${s.name} (${s.kind}, ${s.country}): ${Object.entries(s.prices).map(([k, m]) => `${TIERS[k].name} $${(m / 1000).toFixed(3)}`).join(', ')}; cited answer $${(s.answer_mills / 1000).toFixed(3)}. Licensed for: ${Object.keys(s.policy).filter((k) => s.policy[k]).join(', ')}. ${s.licence}`).join('\n')}

## How to pay
- Get a key ($10 free crawl credits), then prepay or go postpaid: ${p.get_key}
- Check a URL for free first: GET ${p.api.authorize}
- Crawl a page (clean JSON + markdown): GET ${p.api.crawl}
- Cited answer: POST ${p.api.answer}
- Send ${p.auth} and ${p.purpose_header}. 402 means pay or top up; 403 means the site or your spending rules do not allow it.
`;
};
app.get('/llms.txt', (req, res) => res.type('text/plain').send(llms(req, all('SELECT * FROM sites ORDER BY mock DESC, name').map(parseSite))));
app.get('/v1/sites/:id/llms.txt', (req, res) => { const s = siteById(req.params.id); if (!s) return res.status(404).send('Not found'); res.type('text/plain').send(llms(req, [s])); });

// ---- site owners: connect a site, pick paid paths, set prices and licence ----
const ownSite = (req, res) => {
  const s = req.user.site_id && siteById(req.user.site_id);
  if (!s) { res.status(404).json({ error: 'no_site', message: 'Add your site first.' }); return null; }
  return s;
};
const cleanDomain = (d) => String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
app.post('/api/site', auth.needUser('site'), (req, res) => {
  const b = req.body || {};
  if (b.site_id) { // join one of the hosted sites (for the demo)
    const s = siteById(String(b.site_id));
    if (!s?.mock) return res.status(400).json({ error: 'Unknown site.' });
    run('UPDATE users SET site_id = ? WHERE id = ?', s.id, req.user.id);
    return res.json({ ...sessionView(get('SELECT * FROM users WHERE id = ?', req.user.id)) });
  }
  const domain = cleanDomain(b.domain), name = String(b.name || '').trim().slice(0, 80);
  if (!name || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return res.status(400).json({ error: 'Enter the site name and a domain like example.com.' });
  if (siteByDomain(domain)) return res.status(409).json({ error: 'That domain is already on Setlq.' });
  const key = newKey('sst'), sid = `site_${crypto.randomBytes(6).toString('hex')}`;
  const prices = Object.fromEntries(Object.entries(TIERS).map(([k, t]) => [k, t.price_mills]));
  run(`INSERT INTO sites (id, name, kind, domain, country, gate, licence, prices_json, answer_mills, policy_json, key_hash, key_hint, mock, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 20, ?, ?, ?, 0, ?)`,
    sid, name, String(b.kind || 'Website').slice(0, 60), domain, String(b.country || 'IN').toUpperCase().slice(0, 2), GATES[b.gate] ? b.gate : 'open',
    `${name} AI licence: quote with a link; no model training`, JSON.stringify(prices), JSON.stringify({ search: true, answer: true, training: false }), hash(key), keyHint(key), now());
  run('INSERT INTO rules (id, site_id, pattern, tier, label, enabled) VALUES (?, ?, ?, ?, ?, 1)', id('rul'), sid, '/*', 'standard', 'Whole site');
  run('UPDATE users SET site_id = ? WHERE id = ?', sid, req.user.id);
  emit({ type: 'site', site: name });
  res.json({ ...sessionView(get('SELECT * FROM users WHERE id = ?', req.user.id)), site_key: key });
});
app.put('/api/site', auth.needUser('site'), (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  const b = req.body || {};
  const prices = { ...s.prices };
  for (const [k, v] of Object.entries(b.prices_usd || {})) {
    const m = Math.round(Number(v) * 1000);
    if (!TIERS[k] || !(m >= 1 && m <= 1000)) return res.status(400).json({ error: 'Prices must be between $0.001 and $1.000.' });
    prices[k] = m;
  }
  let answerMills = s.answer_mills;
  if (b.answer_usd != null) { answerMills = Math.round(Number(b.answer_usd) * 1000); if (!(answerMills >= 1 && answerMills <= 2000)) return res.status(400).json({ error: 'Answer price must be between $0.001 and $2.000.' }); }
  const policy = { ...s.policy, ...Object.fromEntries(Object.entries(b.policy || {}).filter(([k]) => PURPOSES[k]).map(([k, v]) => [k, !!v])) };
  run('UPDATE sites SET prices_json = ?, answer_mills = ?, policy_json = ?, licence = COALESCE(?, licence), gate = COALESCE(?, gate) WHERE id = ?',
    JSON.stringify(prices), answerMills, JSON.stringify(policy), b.licence ? String(b.licence).slice(0, 200) : null, GATES[b.gate] ? b.gate : null, s.id);
  emit({ type: 'priced', site: s.name, by: 'site owner' });
  res.json({ site: siteView(siteById(s.id), true) });
});
// ---- Stripe Connect: the site's own Stripe account; earnings minus Setlq's fee go there ----
const earningsOf = (sid) => {
  const gross = get("SELECT COALESCE(SUM(price_mills), 0) AS m FROM reads WHERE site_id = ? AND status = 'paid'", sid).m;
  const paid = get("SELECT COALESCE(SUM(gross_mills), 0) AS m FROM payouts WHERE site_id = ? AND status = 'paid'", sid).m;
  return { gross, unpaid: Math.max(0, gross - paid) };
};
app.get('/api/site/payouts', auth.needUser('site'), async (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  const e = earningsOf(s.id), fee = Math.round(e.unpaid * billing.PLATFORM_FEE);
  const status = await billing.connectStatus(s).catch((err) => ({ connected: !!s.stripe_account, error: err.message }));
  res.json({ fee_pct: billing.PLATFORM_FEE * 100, earned_usd: usd(e.gross), unpaid_usd: usd(e.unpaid), fee_usd: usd(fee), net_usd: usd(e.unpaid - fee), connect: status,
    payouts: all('SELECT * FROM payouts WHERE site_id = ? ORDER BY created_at DESC LIMIT 10', s.id) });
});
app.post('/api/site/connect', auth.needUser('site'), async (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  try { res.json(await billing.connectOnboard(s, origin(req))); } catch (e) { res.status(e.status || 502).json({ error: e.message, code: e.code }); }
});
app.post('/api/site/payout', auth.needUser('site'), async (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  try { res.json(await billing.payoutSite(s, earningsOf(s.id).unpaid, emit)); } catch (e) { res.status(e.status || 502).json({ error: e.message, code: e.code }); }
});
// AI site setup: read the owner's terms and URLs, draft licence, allowed purposes and paid paths. The owner applies it.
app.post('/api/site/ai-setup', auth.needUser('site'), async (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  const terms = String(req.body?.terms || '').slice(0, 8000);
  const urls = String(req.body?.urls || '').split(/\s+/).filter(Boolean).slice(0, 80);
  if (!terms && !urls.length) return res.status(400).json({ error: 'Paste your terms of use or some of your URLs.' });
  res.json({ draft: await draftSiteSetup({ terms, urls, siteName: s.name }) });
});
app.post('/api/site/ai-apply', auth.needUser('site'), (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  const d = req.body?.draft || {};
  const policy = { ...s.policy, ...Object.fromEntries(Object.entries(d.policy || {}).filter(([k]) => PURPOSES[k]).map(([k, v]) => [k, !!v])) };
  run('UPDATE sites SET policy_json = ?, licence = COALESCE(?, licence) WHERE id = ?', JSON.stringify(policy), d.licence ? String(d.licence).slice(0, 200) : null, s.id);
  let added = 0;
  for (const r of (d.rules || []).slice(0, 8)) {
    if (!TIERS[r.tier] || !/^\/[\w\-/.*]*$/.test(r.pattern || '')) continue;
    added += run('INSERT INTO rules (id, site_id, pattern, tier, label, enabled) VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT(site_id, pattern) DO UPDATE SET tier = excluded.tier, label = excluded.label, enabled = 1', id('rul'), s.id, r.pattern, r.tier, String(r.label || '').slice(0, 60)).changes;
  }
  emit({ type: 'priced', site: s.name, by: 'site owner (AI draft)' });
  res.json({ added, site: siteView(siteById(s.id), true) });
});
app.post('/api/site/key', auth.needUser('site'), (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  const key = newKey('sst');
  run('UPDATE sites SET key_hash = ?, key_hint = ? WHERE id = ?', hash(key), keyHint(key), s.id);
  res.json({ site_key: key, key_hint: keyHint(key) });
});
app.put('/api/site/connector', auth.needUser('site'), (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  if (s.mock) return res.status(400).json({ error: 'Setlq hosts the connector for this demo site.' });
  if (!CONNECTORS[req.body?.connector] || req.body.connector === 'hosted') return res.status(400).json({ error: 'Unknown connector.' });
  run('UPDATE sites SET connector = ? WHERE id = ?', req.body.connector, s.id);
  res.json({ site: siteView(siteById(s.id), true) });
});
// Checks the connector is live: it answers /.well-known/setlq-connector with this site's id.
app.post('/api/site/verify', auth.needUser('site'), async (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  if (s.mock) return res.json({ ok: true, message: 'Hosted by Setlq: connected.' });
  try {
    const r = await fetch(`https://${s.domain}/.well-known/setlq-connector`, { signal: AbortSignal.timeout(6000) });
    const b = await r.json().catch(() => ({}));
    if (b.site_id !== s.id) return res.json({ ok: false, message: `https://${s.domain}/.well-known/setlq-connector answered, but not with this site id. Check SETLQ_SITE_ID.` });
    run('UPDATE sites SET connected_at = ?, connector = COALESCE(?, connector) WHERE id = ?', now(), CONNECTORS[b.connector] ? b.connector : null, s.id);
    res.json({ ok: true, message: 'Connector found and answering.', site: siteView(siteById(s.id), true) });
  } catch (e) {
    res.json({ ok: false, message: `Could not reach https://${s.domain}/.well-known/setlq-connector (${e.name === 'TimeoutError' ? 'timed out' : e.message}).` });
  }
});
// Paid-path rules: which pages cost money, and in which tier.
app.post('/api/site/rules', auth.needUser('site'), (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  let pattern = String(req.body?.pattern || '').trim();
  if (!pattern.startsWith('/')) pattern = `/${pattern}`;
  const tier = String(req.body?.tier || 'standard');
  if (!/^\/[A-Za-z0-9._~\-/]*\*?$/.test(pattern) || pattern.length > 120 || !TIERS[tier]) return res.status(400).json({ error: 'Use a path like /pricing or /research/* and a known tier.' });
  run('INSERT INTO rules (id, site_id, pattern, tier, label, enabled) VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT(site_id, pattern) DO UPDATE SET tier = excluded.tier, enabled = 1', id('rul'), s.id, pattern, tier, String(req.body?.label || '').slice(0, 40) || null);
  emit({ type: 'priced', site: s.name, by: 'site owner' });
  res.json({ site: siteView(siteById(s.id), true) });
});
app.put('/api/site/rules/:id', auth.needUser('site'), (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  const r = get('SELECT * FROM rules WHERE id = ? AND site_id = ?', req.params.id, s.id);
  if (!r) return res.status(404).json({ error: 'Unknown rule.' });
  const tier = req.body?.tier && TIERS[req.body.tier] ? req.body.tier : r.tier;
  const enabled = req.body?.enabled == null ? r.enabled : (req.body.enabled ? 1 : 0);
  run('UPDATE rules SET tier = ?, enabled = ? WHERE id = ?', tier, enabled, r.id);
  emit({ type: 'priced', site: s.name, by: 'site owner' });
  res.json({ site: siteView(siteById(s.id), true) });
});
app.delete('/api/site/rules/:id', auth.needUser('site'), (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  run('DELETE FROM rules WHERE id = ? AND site_id = ?', req.params.id, s.id);
  res.json({ site: siteView(siteById(s.id), true) });
});
// Try the gate as an AI bot without a key, as the connector would see it. Logged like a real refusal.
app.post('/api/site/test', auth.needUser('site'), (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  const pathName = String(req.body?.path || '/').startsWith('/') ? String(req.body?.path || '/') : `/${req.body.path}`;
  const ua = String(req.body?.ua || 'GPTBot/1.2');
  const g = gateFor(req, `https://${s.domain}${pathName}`, null, ua, 'search');
  if (g.error) return gateError(res, g);
  if (g.ev.decision === 'free') return res.json({ status: 200, decision: 'free', checks: g.ev.checks, message: 'No paid rule matches: the bot gets the page for free.' });
  const r = refusal(req, g.ev, null, botOf(ua));
  res.json({ status: r.status, decision: g.ev.decision, headers: r.headers, body: r.body, checks: g.ev.checks });
});
// Claude suggests a tier for each known page of a hosted site (rules still decide what is paid).
app.post('/api/site/suggest', auth.needUser('site'), async (req, res) => {
  const s = ownSite(req, res); if (!s) return;
  const pages = MOCK_PAGES.filter((m) => m.site === s.id);
  const results = await Promise.all(pages.map(async (m) => {
    const t = await tierPage(m, s.prices);
    run('INSERT INTO page_cache (url, tier, reason, priced_by) VALUES (?, ?, ?, ?) ON CONFLICT(url) DO UPDATE SET tier = excluded.tier, reason = excluded.reason, priced_by = excluded.priced_by', m.url, t.tier, t.reason, t.priced_by);
    return { url: m.url, title: m.title, ...t };
  }));
  emit({ type: 'priced', site: s.name, by: 'suggested tiers' });
  res.json({ results, ai: { ok: aiState.ok, error: aiState.last_error } });
});

// ---- dashboards: one site (site owner) or the whole network (landing page) ----
// The latest paid crawl on the network, traced through the Stripe objects it touched.
// Public: Stripe object ids and amounts only, cached for 30 seconds.
let traceCache = { at: 0, data: null };
app.get('/api/trace', async (req, res) => {
  if (traceCache.data && Date.now() - traceCache.at < 30000) return res.json(traceCache.data);
  try {
    const r = get("SELECT r.*, a.stripe_customer FROM reads r JOIN agents a ON a.id = r.agent_id WHERE r.status = 'paid' AND r.metered = 1 AND a.stripe_customer IS NOT NULL ORDER BY r.created_at DESC LIMIT 1");
    if (!r) return res.json({ read: null });
    const s = billing.stripe;
    const [grants, invoices] = await Promise.all([
      s.billing.creditGrants.list({ customer: r.stripe_customer, limit: 5 }).catch(() => ({ data: [] })),
      s.invoices.list({ customer: r.stripe_customer, limit: 1 }).catch(() => ({ data: [] })),
    ]);
    const g = grants.data.find((x) => !x.voided_at) || grants.data[0];
    const inv = invoices.data[0];
    const site = siteById(r.site_id);
    const fee = Math.round(r.price_mills * billing.PLATFORM_FEE);
    const data = {
      read: { id: r.id, kind: r.kind, path: r.path, purpose: r.purpose, price_mills: r.price_mills, at: r.created_at, site: site?.name, site_country: site?.country },
      meter: { event_name: r.kind === 'answer' ? billing.METERS.answer : billing.METERS.page, identifier: r.id, value: r.price_mills },
      customer: r.stripe_customer,
      grant: g && { id: g.id, name: g.name, category: g.category, amount: g.amount?.monetary?.value, currency: g.amount?.monetary?.currency },
      invoice: inv && { id: inv.id, number: inv.number, status: inv.status, total: inv.total, currency: inv.currency, paid_by_credit: inv.total_excluding_tax != null && inv.amount_due === 0 },
      split: { site_mills: r.price_mills - fee, fee_mills: fee },
    };
    traceCache = { at: Date.now(), data };
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// AI budget planner for the overview calculator. Costs are computed here; the model recommends how to pay.
app.post('/api/ai/plan', wrap(async (req) => {
  const b = req.body || {};
  const site = siteById(String(b.site || '')) || siteById(DEMO_SITE);
  const tier = TIERS[b.tier] ? b.tier : 'live';
  const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
  const crawls = clamp(b.crawls, 1000000), answers = clamp(b.answers, 100000), seats = Math.max(2, clamp(b.seats, 50) || 2);
  // A popular-platform preset from the calculator brings its own example prices.
  const c = b.custom && typeof b.custom === 'object' ? b.custom : null;
  const num = (v, d) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(1, Number(v))) : d);
  const price = c ? num(c.price, 0.005) : priceOf(site, tier) / 1000, answerPrice = c ? num(c.answer, 0.02) : site.answer_mills / 1000;
  const siteName = c ? String(c.name || 'Platform').slice(0, 40) : site.name;
  const usage = (crawls * price + answers * answerPrice) * 30;
  const options = [
    { label: 'Pay as you go', monthly: Math.max(0, usage - 10) },
    { label: 'Pro', monthly: 49 + Math.max(0, usage - 60) },
    { label: `Team (${seats} seats)`, monthly: 15 * seats + Math.max(0, usage - 20 * seats) },
  ].map((o) => ({ ...o, monthly: +o.monthly.toFixed(2) }));
  return planBudget({ site: siteName, tier: TIERS[tier].name, price, answerPrice, crawls, answers, seats, usage, events: (crawls + answers) * 30, options });
}));

app.get('/api/stats', (req, res) => {
  const u = auth.userFrom(req);
  const sid = req.query.site ? String(req.query.site) : (u?.role === 'site' ? u.site_id : null);
  const site = sid ? siteById(sid) : null;
  const where = site ? 'WHERE r.site_id = ?' : '';
  const args = site ? [site.id] : [];
  const t = get(`SELECT
      COALESCE(SUM(CASE WHEN status='paid' THEN price_mills END),0) AS revenue,
      COALESCE(SUM(CASE WHEN status='paid' AND kind='page' THEN 1 END),0) AS pages,
      COALESCE(SUM(CASE WHEN status='paid' AND kind='answer' THEN 1 END),0) AS answers,
      COALESCE(SUM(CASE WHEN status='blocked' THEN 1 END),0) AS blocked,
      COALESCE(SUM(CASE WHEN status='denied' THEN 1 END),0) AS denied,
      COUNT(DISTINCT CASE WHEN status='paid' THEN agent_id END) AS agents
    FROM reads r ${where}`, ...args);
  // Cross-border: paid crawls where the agent's billing country differs from the site's country.
  const abroad = get(`SELECT COALESCE(SUM(r.price_mills),0) AS m, COUNT(*) AS n FROM reads r JOIN agents a ON a.id = r.agent_id JOIN sites s ON s.id = r.site_id
    ${where ? where + ' AND' : 'WHERE'} r.status = 'paid' AND a.country IS NOT NULL AND a.country != s.country`, ...args);
  const countries = all(`SELECT COALESCE(a.country, '??') AS country, COUNT(DISTINCT a.id) AS agents, COALESCE(SUM(r.price_mills),0) AS spent, GROUP_CONCAT(DISTINCT UPPER(a.paid_currency)) AS currencies
    FROM reads r JOIN agents a ON a.id = r.agent_id ${where ? where + ' AND' : 'WHERE'} r.status = 'paid' GROUP BY COALESCE(a.country, '??') ORDER BY spent DESC`, ...args);
  const topups = get("SELECT COALESCE(SUM(delta_mills),0) AS m, COUNT(*) AS n FROM ledger WHERE reason='top-up'");
  const recent = all(`SELECT r.id, r.agent_name, r.kind, r.path, r.price_mills, r.status, r.purpose, r.reason, r.created_at, s.name AS site_name, s.id AS site_id
    FROM reads r LEFT JOIN sites s ON s.id = r.site_id ${where} ORDER BY r.created_at DESC LIMIT 30`, ...args);
  const byAgent = all(`SELECT agent_name, COUNT(*) AS n, SUM(price_mills) AS m FROM reads r ${where ? where + ' AND' : 'WHERE'} status='paid' GROUP BY agent_name ORDER BY m DESC LIMIT 6`, ...args);
  const bySite = all(`SELECT s.id, s.name, s.kind, s.country, s.prices_json, s.answer_mills, COALESCE(SUM(CASE WHEN r.status='paid' THEN r.price_mills END),0) AS m,
      COALESCE(SUM(CASE WHEN r.status='paid' THEN 1 END),0) AS n, COALESCE(SUM(CASE WHEN r.status IN ('blocked','denied') THEN 1 END),0) AS refused
    FROM sites s LEFT JOIN reads r ON r.site_id = s.id GROUP BY s.id ORDER BY m DESC, s.name`);
  const topPages = site ? all(`SELECT path, COUNT(*) AS n, SUM(price_mills) AS m FROM reads r WHERE r.site_id = ? AND status='paid' AND kind='page' GROUP BY path ORDER BY m DESC LIMIT 8`, site.id) : [];
  const byTier = site ? Object.fromEntries(Object.keys(TIERS).map((k) => [k, { n: 0, m: 0 }])) : null;
  if (site) for (const p of topPages) { const x = priceUrl(p.path); if (x.tier) { byTier[x.tier].n += p.n; byTier[x.tier].m += p.m; } }
  res.json({
    scope: site ? 'site' : 'network', site: site ? siteView(site, true) : null, tiers: TIERS, purposes: PURPOSES,
    revenue_usd: usd(t.revenue), pages_sold: t.pages, answers_sold: t.answers, blocked: t.blocked, denied: t.denied, paying_agents: t.agents,
    credits_sold_usd: usd(topups.m), topups: topups.n, sites: bySite.length,
    cross_border: { share: t.revenue ? abroad.m / t.revenue : 0, crawls: abroad.n, countries: countries.filter((c) => c.country !== '??' && (!site || c.country !== site.country)).length,
      site_country: site?.country || null, currencies: [...new Set(all('SELECT DISTINCT UPPER(currency) AS c FROM fulfilled WHERE currency IS NOT NULL').map((r) => r.c))] },
    countries: countries.map((c) => ({ ...c, spent_usd: usd(c.spent) })), recent, by_agent: byAgent,
    by_site: bySite.map((s) => ({ id: s.id, name: s.name, kind: s.kind, country: s.country, revenue_usd: usd(s.m), crawls: s.n, refused: s.refused, from_usd: usd(Math.min(...Object.values(JSON.parse(s.prices_json)))), answer_usd: usd(s.answer_mills) })),
    top_pages: topPages.map((p) => ({ url: p.path, title: mockPageByUrl[p.path]?.title || p.path, crawls: p.n, revenue_usd: usd(p.m) })),
    by_tier: byTier && Object.fromEntries(Object.entries(byTier).map(([k, v]) => [k, { crawls: v.n, revenue_usd: usd(v.m) }])),
    ai: { ok: aiState.ok, error: aiState.last_error },
  });
});
app.get('/api/health', (req, res) => res.json({ stripe: Object.keys(billing.catalog).length > 0, webhook: !!billing.webhookSecret(), ai: { ok: aiState.ok, error: aiState.last_error } }));
app.get('/api/config', (req, res) => { const pk = (process.env.STRIPE_PUBLISHABLE_KEY || '').trim(); res.json({ publishable_key: pk.startsWith('pk_test_') ? pk : null }); });

app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'server_error', message: err.message }); });

const port = Number(process.env.PORT || 4242);
await billing.ensureCatalog().catch((e) => { if (!process.env.VERCEL) throw e; console.error("Stripe catalog:", e.message); });
await billing.ensureWebhook(PUBLIC_URL && !/localhost|127\.0\.0\.1/.test(PUBLIC_URL) ? PUBLIC_URL : '').catch((e) => console.error('webhook setup:', e.message));
if (!process.env.VERCEL) app.listen(port, () => console.log(`Setlq on http://localhost:${port}  (Stripe catalog ready, webhook ${billing.webhookSecret() ? 'on' : 'not set'}, AI ${aiState.ok ? 'on' : 'fallback'})`));

export default app;
