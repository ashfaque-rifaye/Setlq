// Shared bits for every Setlq screen: theme, nav, money formatting, live events.
const THEME_KEY = 'setlq-theme';
document.documentElement.dataset.theme = localStorage.getItem(THEME_KEY) || 'dark';

const MARK = '<span class="mark" aria-hidden="true"><svg width="30" height="30" viewBox="-10 -10 120 120"><defs><linearGradient id="setlq-chrome" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".46" stop-color="#9A9A9A"/><stop offset=".5" stop-color="#4E4E4E"/><stop offset=".56" stop-color="#8A8A8A"/><stop offset="1" stop-color="#EDEDED"/></linearGradient></defs><path d="M61 4H61A46 46 0 0 1 91.426 15.5H30.574A46 46 0 0 1 61 4ZM4.043 20.1H73.957A46 46 0 0 1 81.16 31.6H-3.16A46 46 0 0 1 4.043 20.1ZM-4.881 36.2H82.881A46 46 0 0 1 84.942 47.7H-6.942A46 46 0 0 1 -4.881 36.2ZM15.058 52.3H106.942A46 46 0 0 1 104.881 63.8H17.119A46 46 0 0 1 15.058 52.3ZM18.84 68.4H103.16A46 46 0 0 1 95.957 79.9H26.043A46 46 0 0 1 18.84 68.4ZM8.574 84.5H69.426A46 46 0 0 1 39 96H39A46 46 0 0 1 8.574 84.5Z"/></svg></span>';
const SUN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';

// The two kinds of people on Setlq. AI Builders run agents that pay to crawl; Creators own the content.
const PERSONAS = {
  agent: { name: 'AI Builder', plural: 'AI Builders', line: 'I build AI agents', sub: 'Get a key and $10 of free crawl credit' },
  site: { name: 'Creator', plural: 'Creators', line: 'I own content', sub: 'Charge the AI bots that crawl my site' },
};
const PERSONA_ICON = {
  agent: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 8V4M9 13h.01M15 13h.01M9.5 17h5M2 13v2M22 13v2"/><circle cx="12" cy="3.5" r="1"/></svg>',
  site: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="m10 12 4 2.5-4 2.5z"/></svg>',
};
// The four-point star marks every feature where AI does the work.
const AI_STAR = '<svg class="ai-star" viewBox="0 0 24 24" aria-label="AI" role="img"><path d="M12 1.5c.6 5.6 4.9 9.9 10.5 10.5-5.6.6-9.9 4.9-10.5 10.5C11.4 16.9 7.1 12.6 1.5 12 7.1 11.4 11.4 7.1 12 1.5Z"/></svg>';
// A 3D Setlq coin: the mark stacked in depth, spinning. Pure CSS, no libraries.
function coin3d(size = 220) {
  const d = MARK.match(/ d="([^"]+)"/)[1];
  const grad = MARK.match(/<linearGradient[\s\S]*?<\/linearGradient>/)[0].replace('setlq-chrome', 'setlq-coin-chrome');
  const layers = Array.from({ length: 14 }, (_, i) => `<svg viewBox="-10 -10 120 120" style="--z:${i - 6.5}"><defs>${i === 13 ? grad : ''}</defs><path d="${d}"/></svg>`).join('');
  return `<div class="coin3d" style="--s:${size}px" aria-hidden="true"><div class="coin3d-spin">${layers}</div><div class="coin3d-shadow"></div></div>`;
}

// Loading screen: the coin's six bands slide in, the name and a progress line follow, then the page shows.
// The full version plays on the first page of a visit; later pages show it only if they load slowly.
(function splash() {
  let first = true;
  try { first = !sessionStorage.getItem('setlq-splash'); sessionStorage.setItem('setlq-splash', '1'); } catch {}
  const bands = MARK.match(/ d="([^"]+)"/)[1].split(/(?=M)/);
  const grad = MARK.match(/<linearGradient[\s\S]*?<\/linearGradient>/)[0].replace('setlq-chrome', 'setlq-splash-chrome');
  const el = document.createElement('div');
  el.className = 'splash' + (first ? ' first' : '');
  el.setAttribute('role', 'status');
  el.setAttribute('aria-label', 'Loading Setlq');
  el.innerHTML = `<div class="splash-in"><svg width="88" height="88" viewBox="-10 -10 120 120" aria-hidden="true"><defs>${grad}</defs>${bands.map((d, i) => `<path d="${d}" style="--i:${i};--dx:${i % 2 ? 36 : -36}px"/>`).join('')}</svg><b>Setlq</b><i class="splash-bar"></i></div>`;
  document.documentElement.appendChild(el);
  const start = performance.now();
  let gone = false;
  const hide = () => {
    if (gone) return;
    gone = true;
    // A later page that loaded before its splash faded in: remove it without a flash.
    if (!first && performance.now() - start < 250) return el.remove();
    el.classList.add('out');
    setTimeout(() => el.remove(), 600);
  };
  const ready = () => setTimeout(hide, Math.max(0, (first ? 1200 : 0) - (performance.now() - start)));
  if (document.readyState === 'complete') ready(); else addEventListener('load', ready, { once: true });
  setTimeout(hide, 5000); // never hold a slow page back for long
})();

// The logged-in user (or null), fetched once per page.
const session = fetch('/api/auth/me').then((r) => r.json()).catch(() => ({ user: null }));
async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' });
  location.href = '/';
}

function nav(current) {
  const el = document.getElementById('nav');
  if (!el) return;
  const link = (href, label) => `<a href="${href}"${current === href ? ' aria-current="page"' : ''}>${label}</a>`;
  el.className = 'nav';
  const draw = (s) => {
    const u = s?.user;
    const app = !u ? '' : u.role === 'agent' ? link('/agent', 'Builder console') : link('/sites', 'Creator console');
    const right = !u
      ? `${link('/login', 'Log in')}<a class="btn small" href="/signup">Sign up</a>`
      : `<span class="muted" style="font-size:13px">${esc(u.company || u.name)}</span><button class="btn ghost small" id="logoutBtn" type="button">Log out</button>`;
    el.innerHTML = `<div class="wrap"><a class="logo" href="/">${MARK}Setlq</a>
    <nav class="links" aria-label="Main">${link('/', 'Overview')}${app}${right}</nav>
    <button class="theme-btn" id="themeBtn" type="button"><span data-t="dark">${SUN}</span><span data-t="light">${MOON}</span></button>
    <button class="icon-btn menu-btn" id="menuBtn" type="button" aria-label="Menu" aria-expanded="false"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button></div>`;
    const btn = document.getElementById('themeBtn');
    const paint = () => {
      const t = document.documentElement.dataset.theme;
      // One button: the sun shows in dark mode (switch to light), the moon in light mode.
      const label = t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
      btn.setAttribute('aria-label', label);
      btn.title = label;
    };
    paint();
    btn.onclick = () => {
      const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = t;
      localStorage.setItem(THEME_KEY, t);
      paint();
    };
    const mb = document.getElementById('menuBtn');
    mb.onclick = () => { const o = el.classList.toggle('open'); mb.setAttribute('aria-expanded', String(o)); };
    el.querySelectorAll('.links a').forEach((x) => x.addEventListener('click', () => el.classList.remove('open')));
    const lo = document.getElementById('logoutBtn');
    if (lo) lo.onclick = logout;
  };
  draw(null);
  session.then(draw);
}

const money = (usd, dp = 3) => `$${Number(usd).toFixed(dp)}`;
const mills = (m, dp = 3) => money(m / 1000, dp);
const ago = (t) => { const s = Math.max(1, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };
const flag = (cc) => /^[A-Z]{2}$/.test(cc || '') ? String.fromCodePoint(...[...cc].map((ch) => 127397 + ch.charCodeAt(0))) : '🌐';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function toast(msg, ms = 3800) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

function live(onEvent) {
  // On Vercel, events come from the shared database every 2.5 s; on one server, a live stream.
  if (/\.vercel\.app$/.test(location.hostname)) {
    let cursor = null;
    const tick = async () => {
      try {
        const r = await (await fetch(cursor === null ? '/api/events/poll' : `/api/events/poll?after=${cursor}`)).json();
        cursor = r.cursor;
        r.events.forEach((e) => { try { onEvent(e); } catch {} });
      } catch {}
      setTimeout(tick, document.hidden ? 8000 : 2500);
    };
    tick();
    return null;
  }
  const es = new EventSource('/api/events');
  es.onmessage = (m) => { try { onEvent(JSON.parse(m.data)); } catch {} };
  return es;
}

// Count a number up smoothly into an element.
function countTo(el, to, fmt = (v) => v.toFixed(0), ms = 700) {
  const from = Number(el.dataset.v || 0);
  el.dataset.v = to;
  if (from !== Number(to) && el.dataset.seen) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
  el.dataset.seen = 1;
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - p, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Motion: cards, stats and headings rise into view as you scroll (skipped when reduced motion is on).
(() => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.08, rootMargin: '0px 0px -40px 0px' });
  const seen = new WeakSet();
  const scan = () => document.querySelectorAll('main .card, main .stat, main h1, main h2, [data-reveal]').forEach((el) => {
    if (el.closest('.auth')) return;
    if (seen.has(el)) return; seen.add(el);
    const sib = el.parentElement ? [...el.parentElement.children].indexOf(el) : 0;
    el.style.setProperty('--d', `${Math.min(sib, 6) * 70}ms`);
    el.classList.add('reveal'); io.observe(el);
  });
  addEventListener('DOMContentLoaded', scan);
  let q = 0;
  new MutationObserver(() => { if (!q) q = requestAnimationFrame(() => { q = 0; scan(); }); }).observe(document.documentElement, { childList: true, subtree: true });
})();
