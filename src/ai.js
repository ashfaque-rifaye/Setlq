// The AI work Setlq does: package pages for agents, suggest tiers, answer with citations, review an agent's
// spending, draft a site's licence and paid paths, and write dispute evidence. Gemini is the main model,
// Claude the backup; if neither key works, rule-based fallbacks keep the product running, and every
// result says which one produced it.
import Anthropic from '@anthropic-ai/sdk';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TIERS, sectionTier } from './content.js';

const FAST = process.env.CLAUDE_FAST_MODEL || 'claude-haiku-5-5';
const SMART = process.env.CLAUDE_ANSWER_MODEL || 'claude-sonnet-5-5';
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-3-flash-preview').trim();
// Takes over when the main model is slow, rate-limited or not offered in the project.
const GEMINI_STEADY = (process.env.GEMINI_STEADY_MODEL || 'gemini-2.5-flash').trim();
// A Gemini API (AI Studio) key is optional: Vertex AI does not accept API keys, only Google credentials.
const GEMINI_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GOOGLE_PROJECT = (process.env.GOOGLE_CLOUD_PROJECT || 'ai-pro-developer').trim();
// A primary Claude key and an optional backup; a rejected key switches to the next one.
const keys = [process.env.ANTHROPIC_API_KEY, process.env.ANTHROPIC_API_KEY_2].map((k) => (k || '').trim()).filter(Boolean);
// Pin the real API host so a shell-level base URL can't redirect this key.
const makeClient = (k) => (k ? new Anthropic({ apiKey: k, baseURL: 'https://api.anthropic.com' }) : null);
let keyIndex = 0;
let client = makeClient(keys[0]);

// Google credentials for Gemini on Vertex AI: Vercel's own identity on the live site (workload identity
// federation, no stored key), a service-account JSON on another host, or the machine's gcloud login.
let googleAuth = null, vercelId = null, adcOk = null;
const gcloudLogin = () => process.env.GOOGLE_APPLICATION_CREDENTIALS || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'gcloud', 'application_default_credentials.json');
const googleReady = () => Boolean((process.env.GOOGLE_WIF_AUDIENCE && process.env.GOOGLE_SERVICE_ACCOUNT) || process.env.GOOGLE_SERVICE_ACCOUNT_JSON) || (!process.env.VERCEL && fs.existsSync(gcloudLogin()));
async function googleClient() {
  if (adcOk === false || !googleReady()) return null;
  if (process.env.GOOGLE_WIF_AUDIENCE && process.env.GOOGLE_SERVICE_ACCOUNT) {
    if (!vercelId) {
      const { ExternalAccountClient } = await import('google-auth-library');
      const { getVercelOidcToken } = await import('@vercel/functions/oidc');
      vercelId = ExternalAccountClient.fromJSON({
        type: 'external_account', audience: process.env.GOOGLE_WIF_AUDIENCE,
        subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', token_url: 'https://sts.googleapis.com/v1/token',
        service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${process.env.GOOGLE_SERVICE_ACCOUNT}:generateAccessToken`,
        scopes: ['https://www.googleapis.com/auth/cloud-platform'],
        subject_token_supplier: { getSubjectToken: () => getVercelOidcToken() },
      });
    }
    return vercelId;
  }
  try {
    const { GoogleAuth } = await import('google-auth-library');
    const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    googleAuth ??= new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'], ...(json ? { credentials: JSON.parse(json) } : {}) });
    const c = await googleAuth.getClient();
    adcOk = true;
    return c;
  } catch { adcOk = false; return null; }
}

export const aiState = { ok: !!(client || GEMINI_KEY || googleReady()), provider: client && !GEMINI_KEY && !googleReady() ? 'claude' : 'gemini', last_error: client || GEMINI_KEY || googleReady() ? null : 'No AI credentials are set', down_until: 0, gemini_down_until: 0 };

// Token usage of each model reply, keyed by the reply text, so callers can meter it.
const lastUsage = new Map();
const usageOf = (text) => { const u = lastUsage.get(text); lastUsage.delete(text); return u || null; };

// One Gemini request: Vertex AI with Google credentials first, then the Gemini API with a key.
async function geminiCall(model, body) {
  const google = await googleClient();
  if (google) {
    try {
      const r = await google.request({
        url: `https://aiplatform.googleapis.com/v1/projects/${GOOGLE_PROJECT}/locations/global/publishers/google/models/${model}:generateContent`,
        method: 'POST', headers: { 'x-goog-user-project': GOOGLE_PROJECT }, data: body, timeout: 25000,
      });
      return r.data;
    } catch (e) {
      if (!GEMINI_KEY) throw new Error(`Vertex ${e?.response?.status || ''}: ${e?.response?.data?.error?.message || e.message}`);
    }
  }
  if (!GEMINI_KEY) throw new Error('No Google credentials or Gemini API key');
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': GEMINI_KEY }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Gemini ${r.status}: ${j.error?.message || 'error'}`);
  return j;
}
async function askGemini(system, prompt, max_tokens) {
  if (Date.now() < aiState.gemini_down_until) throw new Error('Gemini paused after an auth error');
  const body = (model) => ({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    // Gemini 3 thinks from the same token budget as the answer: keep thinking low and leave room for both.
    generationConfig: { maxOutputTokens: Math.max(max_tokens, 1024) + 2000, temperature: 0.2, ...(/gemini-3/.test(model) ? { thinkingConfig: { thinkingLevel: 'LOW' } } : {}) },
  });
  let model = GEMINI_MODEL, j;
  try { j = await geminiCall(model, body(model)); } catch (e) {
    if (/ (401|403):/.test(e.message)) { aiState.gemini_down_until = Date.now() + 120_000; throw e; }
    model = GEMINI_STEADY; j = await geminiCall(model, body(model));
  }
  const text = (j.candidates?.[0]?.content?.parts || []).filter((x) => !x.thought).map((x) => x.text || '').join('').trim();
  if (!text) throw new Error('Gemini returned no text');
  lastUsage.set(text, { model, input_tokens: j.usageMetadata?.promptTokenCount || 0, output_tokens: j.usageMetadata?.candidatesTokenCount || 0 });
  return text;
}
async function askClaude(model, system, prompt, max_tokens) {
  if (!client || Date.now() < aiState.down_until) throw new Error(aiState.last_error || 'Claude unavailable');
  try {
    const r = await client.messages.create({ model, max_tokens, system, messages: [{ role: 'user', content: prompt }] });
    if (r.stop_reason === 'refusal') throw new Error('model declined');
    const text = r.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    lastUsage.set(text, { model, input_tokens: r.usage?.input_tokens || 0, output_tokens: r.usage?.output_tokens || 0 });
    return text;
  } catch (e) {
    const status = e?.status;
    if (status === 401 && keyIndex + 1 < keys.length) { client = makeClient(keys[++keyIndex]); return askClaude(model, system, prompt, max_tokens); }
    // An auth or billing problem won't fix itself in seconds: stop calling for a minute.
    if (status === 401 || status === 403 || status === 402) aiState.down_until = Date.now() + 60_000;
    throw new Error(e?.error?.error?.message || e?.message || String(e));
  }
}
// Gemini first, Claude as backup.
async function ask(model, system, prompt, max_tokens = 1200) {
  const errors = [];
  for (const [name, fn] of [['gemini', () => askGemini(system, prompt, max_tokens)], ['claude', () => askClaude(model, system, prompt, max_tokens)]]) {
    try { const t = await fn(); aiState.ok = true; aiState.provider = name; aiState.last_error = null; return t; } catch (e) { errors.push(`${name}: ${e.message}`); }
  }
  aiState.ok = false; aiState.last_error = errors.join(' · ');
  throw new Error(aiState.last_error);
}
function parseJson(text) {
  const s = text.indexOf('{'), e = text.lastIndexOf('}');
  return JSON.parse(text.slice(s, e + 1));
}
const sentences = (t) => t.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+/g) || [t];

export async function packagePage(a, url) {
  const base = { title: a.title, canonical_url: url, published: a.date, author: a.author, section: a.section, word_count: a.body.split(/\s+/).length };
  try {
    const raw = await ask(FAST,
      'You turn web pages (articles, product pages, rate cards, listings) into clean packages for AI agents. Reply with JSON only.',
      `Page title: ${a.title}\nSection: ${a.section}\n\n${a.body}\n\nReturn JSON with keys: "summary" (2 sentences), "key_points" (3 to 5 short strings), "entities" (array of {"name","type"} for organisations, places, people, products, figures), "markdown" (the page as clean markdown with a # title).`);
    const out = parseJson(raw);
    const u = usageOf(raw);
    return { ...base, ...out, generated_by: u?.model || FAST, ai_usage: u };
  } catch {
    const s = sentences(a.body);
    const entities = [...new Set((a.body.match(/\b[A-Z][a-zA-Z]+(?:\s[A-Z][a-zA-Z]+)*/g) || []).filter((w) => w.length > 3))].slice(0, 8).map((name) => ({ name, type: 'term' }));
    return { ...base, summary: s.slice(0, 2).join(' ').trim(), key_points: s.slice(2, 5).map((x) => x.trim()), entities, markdown: `# ${a.title}\n\n${a.body}`, generated_by: 'fallback-extractor' };
  }
}

export async function tierPage(a, prices = {}) {
  const names = Object.entries(TIERS).map(([k, t]) => `${k} = ${t.name}, for ${t.hint} ($${((prices[k] ?? t.price_mills) / 1000).toFixed(3)})`).join('; ');
  try {
    const raw = await ask(FAST,
      'You price web pages (news, research, product catalogs, rate cards, listings, docs) for AI agents that pay per page. Reply with JSON only.',
      `Tiers: ${names}.\nPick the tier that fits this page: time-sensitive news, prices, stock or rates are live; original research, datasets, case law or members-only material are premium; explainers, docs and listings are standard; reviews, opinion and marketing pages are basic.\n\nTitle: ${a.title}\nSection: ${a.section}\n${a.body.slice(0, 1500)}\n\nReturn {"tier": one of ${Object.keys(TIERS).join('|')}, "reason": one short sentence}.`, 300);
    const out = parseJson(raw);
    if (!TIERS[out.tier]) throw new Error('bad tier');
    return { tier: out.tier, reason: out.reason, priced_by: usageOf(raw)?.model || FAST };
  } catch {
    return { tier: sectionTier[a.section] || 'standard', reason: `Matched on the "${a.section}" section.`, priced_by: 'fallback-rules' };
  }
}

// Score pages by word overlap with the question; the best three become the sources.
export function retrieve(question, articles, k = 3) {
  const words = (question.toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  return articles.map((a) => {
    const text = (a.title + ' ' + a.body).toLowerCase();
    const score = words.reduce((s, w) => s + (text.includes(w) ? (a.title.toLowerCase().includes(w) ? 3 : 1) : 0), 0);
    return { a, score };
  }).filter((x) => x.score > 0).sort((x, y) => y.score - x.score).slice(0, k).map((x) => x.a);
}

export async function answer(question, sources, urlFor) {
  const cites = sources.map((a, i) => ({ n: i + 1, title: a.title, url: urlFor(a) }));
  if (!sources.length) return { answer: 'No page on this network answers that question.', citations: [], generated_by: 'retrieval' };
  try {
    const ctx = sources.map((a, i) => `[${i + 1}] ${a.title}\n${a.body}`).join('\n\n');
    const text = await ask(SMART,
      'Answer only from the numbered sources. Cite every claim with [n]. If the sources do not answer the question, say so. Keep it under 120 words.',
      `Sources:\n${ctx}\n\nQuestion: ${question}`, 600);
    const u = usageOf(text);
    return { answer: text, citations: cites, generated_by: u?.model || SMART, ai_usage: u };
  } catch {
    const words = (question.toLowerCase().match(/[a-z0-9]{3,}/g) || []);
    const picks = sources.flatMap((a, i) => sentences(a.body).map((s) => ({ s: s.trim(), i, score: words.filter((w) => s.toLowerCase().includes(w)).length })))
      .sort((x, y) => y.score - x.score).slice(0, 3).map((x) => `${x.s} [${x.i + 1}]`);
    return { answer: picks.join(' '), citations: cites, generated_by: 'fallback-extractor' };
  }
}

// ---- AI that does work in the product (not a chatbot) ----

// Review an agent's spending: patterns, risks, and spending rules that fit how it actually crawls.
export async function reviewSpend(d) {
  const facts = `Rules now: cap $${d.cap} per crawl, daily budget $${d.daily}, purposes ${d.purposes.join(', ')}.
Last 7 days: ${d.paid} paid crawls, $${d.spent.toFixed(3)} spent, ${d.blocked} refused (402), ${d.denied} denied (403).
Busiest day: $${d.maxDay.toFixed(3)}. Highest single price: $${d.maxPrice.toFixed(3)}.
Spend by site: ${d.bySite.map((x) => `${x.name} $${x.spent.toFixed(3)} (${x.n})`).join('; ') || 'none'}.
Refusal reasons: ${d.reasons.map((x) => `${x.reason} ${x.n}`).join('; ') || 'none'}.
Spend by purpose: ${d.byPurpose.map((x) => `${x.purpose} $${x.spent.toFixed(3)}`).join('; ') || 'none'}.`;
  try {
    const raw = await ask(FAST, 'You are a spend-control analyst for AI agents that pay per web crawl. Be specific and numeric. Reply with JSON only.',
      `${facts}\n\nReturn JSON: {"risk":"low|medium|high","summary":one sentence,"findings":[2 to 4 short strings],"suggested":{"max_per_crawl_usd":number,"daily_budget_usd":number,"purposes":[subset of search, answer, training]},"why":one sentence}. Suggest rules that let the agent keep doing its normal work but stop runaway spend.`, 700);
    const out = parseJson(raw);
    return { ...out, generated_by: usageOf(raw)?.model, facts };
  } catch {
    const cap = Math.min(1, Math.max(0.005, +(d.maxPrice * 1.5 || d.cap).toFixed(3)));
    const daily = Math.max(cap, +(Math.max(d.maxDay * 1.5, 1)).toFixed(2));
    const findings = [`${d.paid} paid crawls for $${d.spent.toFixed(3)} in 7 days`, d.bySite[0] ? `Most spend at ${d.bySite[0].name}` : 'No paid crawls yet', d.denied ? `${d.denied} crawls denied by your rules or site licences` : 'No denied crawls'];
    return { risk: d.blocked + d.denied > d.paid ? 'medium' : 'low', summary: 'Rules sized to your last 7 days of crawling.', findings,
      suggested: { max_per_crawl_usd: cap, daily_budget_usd: daily, purposes: d.byPurpose.length ? d.byPurpose.map((x) => x.purpose) : d.purposes }, why: 'Cap at 1.5× your highest price and budget at 1.5× your busiest day.', generated_by: 'rules-fallback', facts };
  }
}

// Draft a site's licence, allowed purposes and paid paths from its own terms and a list of its URLs.
export async function draftSiteSetup({ terms, urls, siteName }) {
  const list = urls.slice(0, 60).join('\n');
  try {
    const raw = await ask(FAST, 'You set up pay-per-crawl for websites. You read terms of use and URL lists and propose machine-readable policy. Reply with JSON only.',
      `Site: ${siteName}\nTerms of use (excerpt):\n${terms.slice(0, 4000)}\n\nURLs:\n${list}\n\nTiers: ${Object.entries(TIERS).map(([k, t]) => `${k} (${t.hint})`).join('; ')}.
Return JSON: {"licence": one line agents will see, "policy":{"search":bool,"answer":bool,"training":bool}, "rules":[{"pattern":"/path/*","tier":tier key,"label":short label,"why":short reason}] (3 to 8 rules; group URLs by path prefix; leave marketing, about, contact and legal pages free by not listing them), "notes": one sentence}.`, 1200);
    const out = parseJson(raw);
    out.rules = (out.rules || []).filter((r) => TIERS[r.tier] && /^\/[\w\-/.*]*$/.test(r.pattern || '')).slice(0, 8);
    return { ...out, generated_by: usageOf(raw)?.model };
  } catch {
    const t = terms.toLowerCase();
    const noTrain = /(train|machine learning|model)/.test(t) && /(not|prohibit|forbid|no )/.test(t);
    const groups = {};
    for (const u of urls) { try { const seg = new URL(u.startsWith('http') ? u : `https://x${u.startsWith('/') ? '' : '/'}${u}`).pathname.split('/').filter(Boolean)[0]; if (seg) groups[seg] = (groups[seg] || 0) + 1; } catch {} }
    const guess = (seg) => (/(rate|price|pricing|stock|news|live|quote)/.test(seg) ? 'live' : /(research|report|data|case|journal|premium|member)/.test(seg) ? 'premium' : /(video|watch|reel|short)/.test(seg) ? 'video' : /(photo|image|gallery)/.test(seg) ? 'image' : /(doc|guide|listing|product|catalog)/.test(seg) ? 'standard' : /(blog|post|review|opinion)/.test(seg) ? 'basic' : null);
    const rules = Object.keys(groups).map((seg) => ({ pattern: `/${seg}/*`, tier: guess(seg), label: seg, why: `${groups[seg]} URLs under /${seg}/` })).filter((r) => r.tier).slice(0, 8);
    return { licence: `${siteName}: agents may quote with a link${noTrain ? '; no model training' : ''}`, policy: { search: true, answer: true, training: !noTrain }, rules, notes: 'Drafted by keyword rules (AI unavailable).', generated_by: 'rules-fallback' };
  }
}

// Dispute evidence in plain language, from the receipt log.
export async function disputeNarrative(d) {
  try {
    const raw = await ask(FAST, 'You write concise, factual card-dispute evidence for a usage-based API. No speculation. Plain text, under 120 words.',
      `Customer: ${d.customer}. Disputed: ${d.amount}. Reason given: ${d.reason}.\nUsage after purchase: ${d.n} paid crawls totalling $${d.total}, first on ${d.first}, last on ${d.last}, across ${d.sites} sites. Each crawl was made with the customer's API key, within spending rules the customer set (cap $${d.cap} per crawl, budget $${d.daily} a day), and returned a receipt. Sample receipts: ${d.sample}.`, 400);
    return { text: raw, generated_by: usageOf(raw)?.model };
  } catch {
    return { text: `${d.n} paid crawls totalling $${d.total} were made with this customer's API key between ${d.first} and ${d.last}, each within the spending rules the customer set and each with a receipt. The full receipt log is attached as access activity.`, generated_by: 'template' };
  }
}

// Budget planner on the overview: the costs are computed exactly in code; the model picks the best way to pay
// for this workload and gives concrete settings (plan, prepaid or postpaid, limit, daily budget, cap).
export async function planBudget(d) {
  const facts = `Workload: ${d.crawls} paid crawls a day at ${d.site} (${d.tier}, $${d.price.toFixed(3)} each) and ${d.answers} cited answers a day ($${d.answerPrice.toFixed(3)} each).
Usage: $${d.usage.toFixed(2)} a month (30 days), ${d.events.toLocaleString()} Stripe meter events.
Options per month: ${d.options.map((o) => `${o.label} $${o.monthly.toFixed(2)}`).join('; ')}.`;
  const best = d.options.reduce((a, b) => (b.monthly < a.monthly ? b : a));
  try {
    const raw = await ask(FAST, 'You are a billing advisor for AI agents that pay per web crawl through Stripe. Use only the numbers given. Reply with JSON only.',
      `${facts}\n\nReturn JSON: {"pick": one option label exactly as given, "mode": "prepaid" or "postpaid", "summary": one sentence with the monthly cost, "settings": {"daily_budget_usd": number, "max_per_crawl_usd": number, "postpaid_limit_usd": number or null, "auto_topup": true or false}, "tips": [2 or 3 short, specific ways to spend less on this workload]}. Prefer the cheapest option unless the difference is under $5 and another gives more headroom.`, 700);
    const out = parseJson(raw);
    if (!d.options.some((o) => o.label === out.pick)) out.pick = best.label;
    return { ...out, monthly_usd: d.options.find((o) => o.label === out.pick).monthly, generated_by: usageOf(raw)?.model };
  } catch {
    const daily = +(d.usage / 30 * 1.25).toFixed(2);
    const big = d.usage > 50;
    return {
      pick: best.label, mode: big ? 'postpaid' : 'prepaid', monthly_usd: best.monthly,
      summary: `${best.label} is cheapest for this workload at $${best.monthly.toFixed(2)} a month.`,
      settings: { daily_budget_usd: Math.max(1, daily), max_per_crawl_usd: +(Math.max(d.price, d.answerPrice) * 1.5).toFixed(3), postpaid_limit_usd: big ? Math.ceil(d.usage * 1.2) : null, auto_topup: !big },
      tips: [d.answers ? `Answers cost $${d.answerPrice.toFixed(3)}; crawling the source page instead costs $${d.price.toFixed(3)}.` : 'Preflight with /v1/authorize: it is free and shows the price first.', 'Set a daily budget about 25% above a normal day to stop runaway loops.'],
      generated_by: 'rules-fallback',
    };
  }
}
