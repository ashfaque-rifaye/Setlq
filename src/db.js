// The Setlq store: agents, the credit ledger, reads, page tiers and processed Stripe events.
// Money is kept in mills (1 mill = $0.001) so sub-cent prices stay exact integers.
// With TURSO_DATABASE_URL set, the data lives in Turso: a local replica answers reads at once and every
// write goes to the Turso primary, so nothing resets when a Vercel function restarts. Without it, a local
// SQLite file. Setlq's tables carry a setlq_ prefix, so they sit beside other apps' tables in one database.
import Database from 'libsql';
import fs from 'node:fs';
import path from 'node:path';

const TURSO_URL = (process.env.TURSO_DATABASE_URL || '').trim();
const TURSO_TOKEN = (process.env.TURSO_AUTH_TOKEN || '').trim();
export const dbMode = TURSO_URL ? 'turso' : 'local';
const file = process.env.DB_FILE || (process.env.VERCEL
  ? (TURSO_URL ? '/tmp/setlq-replica.db' : '/tmp/setlq.db')
  : path.join(process.cwd(), 'data', TURSO_URL ? 'setlq-replica.db' : 'setlq.db'));
fs.mkdirSync(path.dirname(file), { recursive: true });
const raw = TURSO_URL ? new Database(file, { syncUrl: TURSO_URL, authToken: TURSO_TOKEN, readYourWrites: true }) : new Database(file);
if (TURSO_URL) raw.sync(); else raw.exec('PRAGMA journal_mode = WAL');

// Every table name in Setlq's SQL becomes setlq_<name>, in one place.
const TABLES = 'agents|ledger|reads|pages|stripe_events|fulfilled|settings|holds|disputes|payouts|sites|rules|page_cache|users|sessions|spend_tokens';
const TABLE_RE = new RegExp(String.raw`\b(FROM|JOIN|INTO|UPDATE|TABLE|EXISTS)\s+(${TABLES})\b`, 'gi');
export const prefixTables = (sql) => sql.replace(TABLE_RE, (_, kw, t) => `${kw} setlq_${t}`);
const stmts = new Map();
// Schema statements read the local copy first, so a restart doesn't send one network write per table and column.
const hasTable = (t) => !!raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
export const hasColumn = (t, c) => raw.prepare(`PRAGMA table_info(setlq_${t})`).all().some((r) => r.name === c);
export const db = {
  exec: (sql) => {
    const todo = prefixTables(sql).split(/;\s*\n/).map((x) => x.trim().replace(/;$/, '')).filter(Boolean)
      .filter((st) => { const m = st.match(/^CREATE TABLE IF NOT EXISTS (\w+)/i); return !m || !hasTable(m[1]); });
    if (todo.length) raw.exec(todo.join(';\n'));
  },
  prepare: (sql) => {
    let st = stmts.get(sql);
    if (!st) { st = raw.prepare(prefixTables(sql)); stmts.set(sql, st); }
    return st;
  },
};
// Pick up writes made by other Vercel instances; at most once a second.
let lastSync = Date.now();
export function syncDb() {
  if (!TURSO_URL || Date.now() - lastSync < 1000) return;
  lastSync = Date.now();
  try { raw.sync(); } catch (e) { console.error('Turso sync:', e.message); }
}
db.exec(`
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  key_hint TEXT NOT NULL,
  stripe_customer TEXT,
  stripe_subscription TEXT,
  balance_mills INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  delta_mills INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reads (
  id TEXT PRIMARY KEY,
  agent_id TEXT,
  agent_name TEXT,
  kind TEXT NOT NULL,
  path TEXT,
  price_mills INTEGER NOT NULL,
  status TEXT NOT NULL,
  metered INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pages (
  slug TEXT PRIMARY KEY,
  tier TEXT NOT NULL,
  price_mills INTEGER NOT NULL,
  reason TEXT,
  priced_by TEXT,
  package_json TEXT
);
CREATE TABLE IF NOT EXISTS stripe_events (id TEXT PRIMARY KEY, type TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS fulfilled (session_id TEXT PRIMARY KEY, agent_id TEXT, mills INTEGER, grant_id TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
`);

// Columns added after the first release (cross-border details and auto top-up). Safe to run on every start.
const addColumn = (table, col) => { if (hasColumn(table, col.split(' ')[0])) return; try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`); } catch { /* already there */ } };
['country TEXT', 'card_brand TEXT', 'card_last4 TEXT', 'card_country TEXT', 'payment_method TEXT', 'paid_currency TEXT', 'auto_topup INTEGER NOT NULL DEFAULT 0']
  .forEach((c) => addColumn('agents', c));
['currency TEXT', 'amount INTEGER', 'source TEXT', 'country TEXT'].forEach((c) => addColumn('fulfilled', c));
// The agent's spending mandate: what its owner lets it pay for without asking.
['mandate_max_mills INTEGER NOT NULL DEFAULT 50', 'mandate_daily_mills INTEGER NOT NULL DEFAULT 2000', "mandate_purposes TEXT NOT NULL DEFAULT 'search,answer'"]
  .forEach((c) => addColumn('agents', c));
// How the agent pays beyond its crawl credits: prepaid packs, or postpaid on the monthly Stripe invoice up to a limit.
["billing_mode TEXT NOT NULL DEFAULT 'prepaid'", 'postpaid_limit_mills INTEGER NOT NULL DEFAULT 50000', 'frozen INTEGER NOT NULL DEFAULT 0',
  'plan TEXT', 'plan_subscription TEXT', 'plan_seats INTEGER', 'plan_status TEXT'].forEach((c) => addColumn('agents', c));
['refunded_mills INTEGER NOT NULL DEFAULT 0', 'payment_intent TEXT'].forEach((c) => addColumn('fulfilled', c));
// Holds (authorize now, capture later), disputes with the evidence Setlq sent, and Connect payouts to sites.
db.exec(`
CREATE TABLE IF NOT EXISTS holds (id TEXT PRIMARY KEY, agent_id TEXT, mills INTEGER, captured_mills INTEGER, status TEXT, created_at INTEGER, closed_at INTEGER);
CREATE TABLE IF NOT EXISTS disputes (id TEXT PRIMARY KEY, agent_id TEXT, charge TEXT, amount INTEGER, currency TEXT, reason TEXT, status TEXT, evidence TEXT, created_at INTEGER);
CREATE TABLE IF NOT EXISTS payouts (id TEXT PRIMARY KEY, site_id TEXT, gross_mills INTEGER, fee_mills INTEGER, net_mills INTEGER, transfer TEXT, status TEXT, note TEXT, created_at INTEGER);
`);
// Which site, why the agent crawled, and why a request was refused.
['site_id TEXT', 'purpose TEXT', 'reason TEXT', 'url TEXT'].forEach((c) => addColumn('reads', c));

// Sites that charge agents, the paths they charge for, and packaged pages (cached once, sold many times).
db.exec(`
CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT,
  domain TEXT NOT NULL UNIQUE,
  country TEXT,
  gate TEXT,
  licence TEXT,
  prices_json TEXT NOT NULL,
  answer_mills INTEGER NOT NULL DEFAULT 20,
  policy_json TEXT NOT NULL,
  key_hash TEXT,
  key_hint TEXT,
  connector TEXT,
  connected_at INTEGER,
  mock INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rules (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  pattern TEXT NOT NULL,
  tier TEXT NOT NULL,
  label TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  UNIQUE (site_id, pattern)
);
CREATE TABLE IF NOT EXISTS page_cache (url TEXT PRIMARY KEY, tier TEXT, reason TEXT, priced_by TEXT, package_json TEXT);
`);
addColumn('sites', 'stripe_account TEXT'); // the site's Stripe Connect account, for payouts

export const now = () => Date.now();
// libsql adds query timing to each row; drop it so rows stay plain data.
const plain = (r) => { if (r && typeof r === 'object') delete r._metadata; return r; };
export const get = (sql, ...a) => plain(db.prepare(sql).get(...a));
export const all = (sql, ...a) => db.prepare(sql).all(...a).map(plain);
export const run = (sql, ...a) => db.prepare(sql).run(...a);
export const setting = (k, v) => {
  if (v === undefined) return get('SELECT v FROM settings WHERE k = ?', k)?.v;
  run('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, String(v));
  return v;
};

// Ledger moves always pair with the cached balance, inside one transaction.
// floor < 0 lets a postpaid agent run up usage that its next Stripe invoice collects.
export function moveCredits(agentId, delta, reason, ref, id, floor = 0) {
  db.exec('BEGIN');
  try {
    if (delta < 0) {
      const a = get('SELECT balance_mills FROM agents WHERE id = ?', agentId);
      if (!a || a.balance_mills + delta < floor) { db.exec('ROLLBACK'); return false; }
    }
    run('INSERT INTO ledger (id, agent_id, delta_mills, reason, ref, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, agentId, delta, reason, ref ?? null, now());
    run('UPDATE agents SET balance_mills = balance_mills + ? WHERE id = ?', delta, agentId);
    db.exec('COMMIT');
    return true;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
