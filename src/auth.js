// Accounts and sessions: email + password (scrypt), an HttpOnly session cookie, and two roles: agent (buys) and site (sells).
import crypto from 'node:crypto';
import { db, get, run, now, hasColumn } from './db.js';

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  company TEXT,
  role TEXT NOT NULL,
  pass_salt TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  agent_id TEXT,
  site_name TEXT,
  site_domain TEXT,
  site_country TEXT,
  onboarded INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
`);
if (!hasColumn('users', 'site_id')) try { db.exec('ALTER TABLE users ADD COLUMN site_id TEXT'); } catch { /* already there */ }
if (get("SELECT 1 AS x FROM users WHERE role = 'publisher'")) run("UPDATE users SET role = 'site' WHERE role = 'publisher'"); // the seller role was renamed: any site, not only publishers

const COOKIE = 'setlq_session';
const DAY = 86400000;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const ROLES = ['agent', 'site'];

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}
function passwordOk(user, password) {
  const { hash } = hashPassword(password, user.pass_salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.pass_hash, 'hex'));
}

export const normEmail = (e) => String(e || '').trim().toLowerCase().slice(0, 120);
export function validSignup({ email, password, name, role }) {
  if (!ROLES.includes(role)) return 'Choose agent or site owner.';
  if (!String(name || '').trim()) return 'Your name is required.';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normEmail(email))) return 'Enter a valid email.';
  if (String(password || '').length < 8) return 'Use a password of at least 8 characters.';
  if (get('SELECT id FROM users WHERE email = ?', normEmail(email))) return 'An account with this email already exists. Log in instead.';
  return null;
}

export function createUser({ email, password, name, company, role, agentId, siteId }) {
  const id = `usr_${crypto.randomBytes(9).toString('hex')}`;
  const { salt, hash } = hashPassword(String(password));
  run('INSERT INTO users (id, email, name, company, role, pass_salt, pass_hash, agent_id, site_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, normEmail(email), String(name).trim().slice(0, 60), String(company || '').trim().slice(0, 80) || null, role, salt, hash, agentId ?? null, siteId ?? null, now());
  return get('SELECT * FROM users WHERE id = ?', id);
}

export function checkLogin(email, password) {
  const u = get('SELECT * FROM users WHERE email = ?', normEmail(email));
  return u && passwordOk(u, String(password || '')) ? u : null;
}

export function startSession(res, user, req) {
  const token = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha(token), user.id, now() + 14 * DAY);
  const secure = req.secure ? '; Secure' : '';
  res.append('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${14 * 86400}${secure}`);
}

function cookieToken(req) {
  const m = (req.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
  return m?.[1];
}
export function userFrom(req) {
  const t = cookieToken(req);
  if (!t) return null;
  const s = get('SELECT * FROM sessions WHERE token_hash = ?', sha(t));
  if (!s || s.expires_at < now()) return null;
  return get('SELECT * FROM users WHERE id = ?', s.user_id) || null;
}
export function endSession(req, res) {
  const t = cookieToken(req);
  if (t) run('DELETE FROM sessions WHERE token_hash = ?', sha(t));
  res.append('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export const publicUser = (u) => u && ({
  id: u.id, email: u.email, name: u.name, company: u.company, role: u.role, onboarded: !!u.onboarded,
  site_id: u.site_id || null,
});

// Middleware: require a logged-in user, optionally of one role.
export const needUser = (role) => (req, res, next) => {
  const u = userFrom(req);
  if (!u) return res.status(401).json({ error: 'login_required', message: 'Log in first.', login: '/login' });
  if (role && u.role !== role) return res.status(403).json({ error: 'wrong_role', message: `This needs ${role === 'site' ? 'a site owner' : 'an agent'} account.` });
  req.user = u;
  next();
};
