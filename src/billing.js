// Everything Setlq does with Stripe: catalog, Checkout, credit grants, meter events, webhooks, proof.
import Stripe from 'stripe';
import { get, all, run, setting, moveCredits, now } from './db.js';
import { disputeNarrative } from './ai.js';

const key = (process.env.STRIPE_SECRET_KEY || '').trim();
if (key.startsWith('sk_live_') || key.startsWith('rk_live_')) throw new Error('Refusing to start with a live Stripe key. Use the sandbox key.');
export const stripe = key ? new Stripe(key) : null;
export const PACKS = { 5: 5000, 10: 10000, 25: 25000 }; // dollars -> mills
export const METERS = { page: 'setlq_page_mills', answer: 'setlq_answer_mills', ai: 'setlq_ai_token_mills' };
// AI token metering: what the model costs Setlq (wholesale, per million tokens; set to your contract in .env) plus a markup.
export const AI_RATES = { input: Number(process.env.AI_INPUT_USD_PER_MTOK || 3), output: Number(process.env.AI_OUTPUT_USD_PER_MTOK || 15), markup: Number(process.env.AI_MARKUP || 0.25) };
export function aiCost(u) {
  if (!u) return null;
  const wholesale = (u.input_tokens * AI_RATES.input + u.output_tokens * AI_RATES.output) / 1e6 * 1000; // mills
  const billed = Math.max(1, Math.ceil(wholesale * (1 + AI_RATES.markup)));
  return { model: u.model, input_tokens: u.input_tokens, output_tokens: u.output_tokens, wholesale_usd: +(wholesale / 1000).toFixed(5), markup_pct: AI_RATES.markup * 100, billed_mills: billed, billed_usd: +(billed / 1000).toFixed(3), meter_event: 'setlq_ai_token_mills' };
}
// Meter the AI fee; the usage subscription gets the AI price item the first time it is needed.
export async function meterAi(agent, readId, mills) {
  if (!agent.stripe_customer || !agent.stripe_subscription) return;
  const k = `ai_item_${agent.stripe_subscription}`;
  if (!setting(k)) {
    const sub = await stripe.subscriptions.retrieve(agent.stripe_subscription);
    if (!sub.items.data.some((i) => i.price.id === catalog.setlq_ai_mill)) await stripe.subscriptionItems.create({ subscription: sub.id, price: catalog.setlq_ai_mill, proration_behavior: 'none' });
    setting(k, '1');
  }
  await stripe.billing.meterEvents.create({ event_name: METERS.ai, identifier: `ai-${readId}`, payload: { stripe_customer_id: agent.stripe_customer, value: String(mills) } });
}
export const catalog = {};

// Create (once) or find the products, meters and prices the app bills with. Safe to run on every start.
export async function ensureCatalog() {
  if (!stripe) throw new Error('STRIPE_SECRET_KEY is not set');
  const meters = await stripe.billing.meters.list({ limit: 100, status: 'active' });
  for (const [kind, event_name] of Object.entries(METERS)) {
    let m = meters.data.find((x) => x.event_name === event_name);
    if (!m) {
      m = await stripe.billing.meters.create({
        display_name: { page: 'Setlq AI-ready pages (mills)', answer: 'Setlq cited answers (mills)', ai: 'Setlq AI tokens with markup (mills)' }[kind],
        event_name,
        default_aggregation: { formula: 'sum' },
        customer_mapping: { type: 'by_id', event_payload_key: 'stripe_customer_id' },
        value_settings: { event_payload_key: 'value' },
      });
    }
    catalog[`meter_${kind}`] = m.id;
  }
  const want = {
    setlq_page_mill: { product: 'Setlq AI-ready pages', meter: catalog.meter_page, desc: 'Billed in mills: 1 unit = $0.001' },
    setlq_answer_mill: { product: 'Setlq cited answers', meter: catalog.meter_answer, desc: 'Billed in mills: 1 unit = $0.001' },
    setlq_ai_mill: { product: 'Setlq AI tokens', meter: catalog.meter_ai, desc: 'Model tokens at wholesale cost plus markup, in mills' },
    setlq_pack_5: { product: 'Setlq credit pack', amount: 500 },
    setlq_pack_10: { product: 'Setlq credit pack', amount: 1000 },
    setlq_pack_25: { product: 'Setlq credit pack', amount: 2500 },
    setlq_plan_pro: { product: 'Setlq Pro', amount: 4900, interval: 'month', desc: 'Monthly plan: $60 of crawl credits each month, $200 postpaid limit' },
    setlq_plan_team_seat: { product: 'Setlq Team', amount: 1500, interval: 'month', desc: 'Per seat per month: $20 of crawl credits per seat, shared' },
  };
  const found = await stripe.prices.list({ lookup_keys: Object.keys(want), limit: 20, active: true });
  const products = {};
  for (const [lookup_key, w] of Object.entries(want)) {
    let p = found.data.find((x) => x.lookup_key === lookup_key);
    if (!p) {
      if (!products[w.product]) {
        const existing = await stripe.products.search({ query: `name:"${w.product}" AND active:"true"` }).catch(() => ({ data: [] }));
        products[w.product] = existing.data[0] || await stripe.products.create({ name: w.product, description: w.desc });
      }
      p = await stripe.prices.create(w.meter
        ? { product: products[w.product].id, currency: 'usd', unit_amount_decimal: '0.1', lookup_key, recurring: { interval: 'month', usage_type: 'metered', meter: w.meter } }
        : { product: products[w.product].id, currency: 'usd', unit_amount: w.amount, lookup_key, ...(w.interval && { recurring: { interval: w.interval } }) });
    }
    catalog[lookup_key] = p.id;
  }
  return catalog;
}

// Register this app's public URL as a webhook endpoint and keep its signing secret.
// One endpoint per app: when the public URL changes (a new tunnel), the same endpoint is pointed at it, so its secret stays valid.
const EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed',
  'payment_intent.succeeded', 'payment_intent.payment_failed', 'payment_intent.amount_capturable_updated', 'payment_intent.canceled',
  'invoice.paid', 'invoice.payment_failed', 'billing.credit_grant.created',
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'customer.subscription.trial_will_end',
  'charge.refunded', 'charge.dispute.created', 'charge.dispute.closed'];
const sameEvents = (a) => [...a].sort().join() === [...EVENTS].sort().join();
export async function ensureWebhook(publicUrl) {
  if (!publicUrl || process.env.STRIPE_WEBHOOK_SECRET) return;
  const url = publicUrl.replace(/\/$/, '') + '/stripe/webhook';
  const id = setting('webhook_id');
  if (id && setting('webhook_secret')) {
    const ep = await stripe.webhookEndpoints.retrieve(id).catch(() => null);
    if (ep && ep.status !== 'disabled') {
      if (ep.url !== url || !sameEvents(ep.enabled_events)) await stripe.webhookEndpoints.update(id, { url, enabled_events: EVENTS });
      setting('webhook_url', url);
      return;
    }
  }
  const ep = await stripe.webhookEndpoints.create({ url, description: 'Setlq', enabled_events: EVENTS, metadata: { app: 'setlq' } });
  setting('webhook_id', ep.id);
  setting('webhook_secret', ep.secret);
  setting('webhook_url', url);
}
export function webhookSecret() {
  return (process.env.STRIPE_WEBHOOK_SECRET || '').trim() || setting('webhook_secret');
}

export async function createCustomer({ name, email, company }) {
  return stripe.customers.create({ name, email, description: company ? `AI agent team: ${company}` : 'AI agent', metadata: { app: 'setlq' } });
}

export async function startCheckout(agent, dollars, origin, back = '/agent') {
  const mills = PACKS[dollars];
  if (!mills) throw new Error('Unknown pack');
  const meta = { agent_id: agent.id, pack_mills: String(mills), app: 'setlq' };
  const common = {
    customer: agent.stripe_customer,
    // Indian export rules need the buyer's name and address on every cross-border payment.
    customer_update: { address: 'auto', name: 'auto' },
    billing_address_collection: 'required',
    // Dynamic payment methods: whatever the Stripe account has turned on (cards, wallets, bank debits, BNPL).
    // Delayed methods finish later through checkout.session.async_payment_succeeded.
    // Agents abroad see the price in their own currency; the publisher still settles in USD.
    adaptive_pricing: { enabled: true },
    success_url: `${origin}${back}?paid={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}${back}?canceled=1`,
    metadata: meta,
  };
  const params = !agent.stripe_subscription
    ? { // First purchase: start the metered plan and buy the first credit pack in one Checkout.
        ...common, mode: 'subscription',
        line_items: [{ price: catalog.setlq_page_mill }, { price: catalog.setlq_answer_mill }, { price: catalog[`setlq_pack_${dollars}`], quantity: 1 }],
        subscription_data: { metadata: { agent_id: agent.id, app: 'setlq' }, description: 'Setlq pay-per-crawl plan' },
      }
    : { // Later top-ups: one-off payment, card saved for auto top-up, with an invoice as the receipt.
        ...common, mode: 'payment',
        line_items: [{ price: catalog[`setlq_pack_${dollars}`], quantity: 1 }],
        payment_intent_data: { metadata: meta },
        payment_method_options: { card: { setup_future_usage: 'off_session' } }, // save cards for auto top-up
        invoice_creation: { enabled: true, invoice_data: { description: 'Setlq credit top-up' } },
      };
  try {
    return await stripe.checkout.sessions.create(params);
  } catch (e) {
    if (!/adaptive/i.test(e.message)) throw e;
    const { adaptive_pricing, ...rest } = params; // account or mode without Adaptive Pricing: plain USD Checkout
    return stripe.checkout.sessions.create(rest);
  }
}

// Add paid credit once per payment (Checkout session or auto top-up PaymentIntent): ledger + Stripe credit grant.
async function credit({ agentId, customer, mills, ref, source, currency, amount, notify, pi }) {
  const claim = run('INSERT OR IGNORE INTO fulfilled (session_id, agent_id, mills, created_at, currency, amount, source) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ref, agentId, mills, now(), currency ?? 'usd', amount ?? Math.round(mills / 10), source);
  if (!claim.changes) return { already: true };
  if (pi) run('UPDATE fulfilled SET payment_intent = ? WHERE session_id = ?', pi, ref);
  moveCredits(agentId, mills, 'top-up', ref, `topup-${ref}`);
  if (currency) run('UPDATE agents SET paid_currency = ? WHERE id = ?', currency, agentId);
  let grant = null;
  try {
    grant = await stripe.billing.creditGrants.create({
      customer,
      name: `Setlq credit pack $${(mills / 1000).toFixed(2)}${source === 'auto' ? ' (auto top-up)' : ''}`,
      category: 'paid',
      amount: { type: 'monetary', monetary: { currency: 'usd', value: Math.round(mills / 10) } },
      applicability_config: { scope: { price_type: 'metered' } },
      metadata: { payment: ref, agent_id: agentId, source },
    }, { idempotencyKey: `grant-${ref}` });
    run('UPDATE fulfilled SET grant_id = ? WHERE session_id = ?', grant.id, ref);
  } catch (e) {
    console.error('credit grant failed:', e.message);
  }
  await syncCustomer(agentId, customer).catch((e) => console.error('customer sync failed:', e.message));
  const a = get('SELECT country FROM agents WHERE id = ?', agentId);
  if (a?.country) run('UPDATE fulfilled SET country = ? WHERE session_id = ?', a.country, ref);
  notify?.({ type: 'topup', agent_id: agentId, mills, session: ref, grant: grant?.id, source, currency, amount, country: a?.country });
  return { credited: mills, grant: grant?.id };
}

// Welcome credit for a new agent, once: a usage subscription (meters only, so nothing is due up front)
// plus a $10 promotional credit grant in Stripe Billing. Crawls are metered against it; the invoice shows them covered.
export const WELCOME_MILLS = 10000;
export async function welcomeCredit(agentId, customer, notify) {
  const sub = await stripe.subscriptions.create({
    customer, items: [{ price: catalog.setlq_page_mill }, { price: catalog.setlq_answer_mill }, { price: catalog.setlq_ai_mill }],
    description: 'Setlq pay-per-crawl plan', metadata: { agent_id: agentId, app: 'setlq' },
  }, { idempotencyKey: `welcome-sub-${agentId}` });
  run('UPDATE agents SET stripe_subscription = ? WHERE id = ?', sub.id, agentId);
  const grant = await stripe.billing.creditGrants.create({
    customer, name: 'Setlq welcome credit $10.00', category: 'promotional',
    amount: { type: 'monetary', monetary: { currency: 'usd', value: WELCOME_MILLS / 10 } },
    applicability_config: { scope: { price_type: 'metered' } },
    expires_at: Math.floor(Date.now() / 1000) + 90 * 86400,
    metadata: { agent_id: agentId, app: 'setlq', kind: 'welcome' },
  }, { idempotencyKey: `welcome-grant-${agentId}` });
  if (!get('SELECT id FROM ledger WHERE id = ?', `welcome-${agentId}`)) moveCredits(agentId, WELCOME_MILLS, 'welcome', grant.id, `welcome-${agentId}`);
  notify?.({ type: 'welcome', agent_id: agentId, mills: WELCOME_MILLS, grant: grant.id });
  return { subscription: sub.id, grant: grant.id };
}

// Where the agent pays from: billing country (from Checkout) and the saved card, for auto top-up.
export async function syncCustomer(agentId, customerId) {
  const [c, pms] = await Promise.all([stripe.customers.retrieve(customerId), stripe.customers.listPaymentMethods(customerId, { type: 'card', limit: 1 })]);
  const pm = pms.data[0];
  run('UPDATE agents SET country = COALESCE(?, country), payment_method = COALESCE(?, payment_method), card_brand = COALESCE(?, card_brand), card_last4 = COALESCE(?, card_last4), card_country = COALESCE(?, card_country) WHERE id = ?',
    c.address?.country ?? null, pm?.id ?? null, pm?.card?.brand ?? null, pm?.card?.last4 ?? null, pm?.card?.country ?? null, agentId);
}

// ---- Postpaid: card on file, usage beyond crawl credits goes on the monthly subscription invoice ----
// Save a card without charging it: Checkout in setup mode.
export async function startCardSetup(agent, origin, back = '/agent') {
  return stripe.checkout.sessions.create({
    mode: 'setup', customer: agent.stripe_customer, currency: 'usd',
    customer_update: { address: 'auto', name: 'auto' },
    billing_address_collection: 'required',
    setup_intent_data: { metadata: { agent_id: agent.id, app: 'setlq', purpose: 'postpaid' } },
    success_url: `${origin}${back}?paid={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}${back}?canceled=1`,
    metadata: { agent_id: agent.id, app: 'setlq', purpose: 'postpaid' },
  });
}
// Make the saved card the default for the customer and its usage subscription, then switch the agent to postpaid.
export async function enablePostpaid(agentId, paymentMethod, notify) {
  const a = get('SELECT * FROM agents WHERE id = ?', agentId);
  if (!a?.stripe_customer || !paymentMethod) throw new Error('No saved card');
  await stripe.customers.update(a.stripe_customer, { invoice_settings: { default_payment_method: paymentMethod } });
  if (a.stripe_subscription) await stripe.subscriptions.update(a.stripe_subscription, { default_payment_method: paymentMethod, collection_method: 'charge_automatically' });
  run("UPDATE agents SET billing_mode = 'postpaid', payment_method = ?, auto_topup = 0 WHERE id = ?", paymentMethod, agentId);
  await syncCustomer(agentId, a.stripe_customer).catch(() => {});
  notify?.({ type: 'postpaid', agent_id: agentId, agent: a.name });
  return { postpaid: true };
}
// Close the billing period now (demo of month end): Stripe invoices the metered usage, applies credit grants first,
// and charges the default card for the rest.
export async function settleNow(agent, notify) {
  if (!agent.stripe_subscription) throw new Error('No usage plan yet');
  // Close the period: end this usage subscription with a final invoice now, then start the next period right away.
  const old = await stripe.subscriptions.cancel(agent.stripe_subscription, { invoice_now: true, prorate: false });
  const next = await stripe.subscriptions.create({
    customer: agent.stripe_customer, items: [{ price: catalog.setlq_page_mill }, { price: catalog.setlq_answer_mill }, { price: catalog.setlq_ai_mill }],
    description: 'Setlq pay-per-crawl plan', metadata: { agent_id: agent.id, app: 'setlq' },
    ...(agent.payment_method && { default_payment_method: agent.payment_method }),
  });
  run('UPDATE agents SET stripe_subscription = ? WHERE id = ?', next.id, agent.id);
  let inv = await stripe.invoices.retrieve(typeof old.latest_invoice === 'string' ? old.latest_invoice : old.latest_invoice.id);
  if (inv.status === 'draft') inv = await stripe.invoices.finalizeInvoice(inv.id);
  if (inv.status === 'open' && inv.amount_due > 0) inv = await stripe.invoices.pay(inv.id).catch((e) => { throw new Error(`Card charge failed: ${e.message}`); });
  return { ...settleInvoice(inv, notify), next_subscription: next.id };
}
// A paid usage invoice settles what the agent owes locally, once.
export function settleInvoice(inv, notify) {
  const out = { id: inv.id, status: inv.status, total_cents: inv.total, paid_cents: inv.amount_paid, url: inv.hosted_invoice_url, number: inv.number, reason: inv.billing_reason };
  if (inv.status !== 'paid' || !inv.amount_paid) return out;
  if (inv.billing_reason !== 'subscription_cycle' && inv.billing_reason !== 'subscription_update') return out;
  const a = get('SELECT id, balance_mills FROM agents WHERE stripe_customer = ?', inv.customer);
  if (!a || get('SELECT id FROM ledger WHERE id = ?', `settle-${inv.id}`)) return out;
  const mills = Math.min(inv.amount_paid * 10, Math.max(0, -a.balance_mills));
  if (mills > 0) moveCredits(a.id, mills, 'postpaid', inv.id, `settle-${inv.id}`);
  notify?.({ type: 'settled', agent_id: a.id, invoice: inv.id, mills });
  return { ...out, settled_mills: mills };
}

// Turn a paid Checkout Session into credits, exactly once (webhook and return page may both call this).
export async function fulfill(sessionOrId, notify) {
  const s = typeof sessionOrId === 'string' ? await stripe.checkout.sessions.retrieve(sessionOrId) : sessionOrId;
  if (s.metadata?.app !== 'setlq') return { skipped: 'not ours' };
  if (s.metadata.purpose === 'plan') return planStarted(s, notify);
  if (s.mode === 'setup') {
    if (s.status !== 'complete') return { skipped: `setup ${s.status}` };
    const si = await stripe.setupIntents.retrieve(typeof s.setup_intent === 'string' ? s.setup_intent : s.setup_intent.id);
    return enablePostpaid(s.metadata.agent_id, typeof si.payment_method === 'string' ? si.payment_method : si.payment_method?.id, notify);
  }
  if (s.payment_status !== 'paid') return { skipped: `payment ${s.payment_status}` };
  if (s.subscription) run('UPDATE agents SET stripe_subscription = ? WHERE id = ?', s.subscription, s.metadata.agent_id);
  return credit({
    agentId: s.metadata.agent_id, customer: s.customer, mills: Number(s.metadata.pack_mills), ref: s.id, source: 'checkout', pi: typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent?.id,
    currency: s.presentment_details?.presentment_currency || s.currency, amount: s.presentment_details?.presentment_amount ?? s.amount_total, notify,
  });
}

// Auto top-up: when an agent runs low, charge its saved card off-session so it never stalls mid-task.
export const LOW_BALANCE_MILLS = 1000;
const charging = new Set();
export async function autoTopUp(agent, notify) {
  if (!agent.auto_topup || !agent.payment_method || charging.has(agent.id)) return { skipped: true };
  const mills = PACKS[agent.auto_topup];
  if (!mills) return { skipped: true };
  charging.add(agent.id);
  notify?.({ type: 'auto_topup_started', agent: agent.name, mills });
  try {
    const pi = await stripe.paymentIntents.create({
      amount: Math.round(mills / 10), currency: 'usd', customer: agent.stripe_customer, payment_method: agent.payment_method,
      off_session: true, confirm: true, description: 'Setlq auto top-up',
      metadata: { app: 'setlq', kind: 'auto_topup', agent_id: agent.id, pack_mills: String(mills) },
    }, { idempotencyKey: `auto-${agent.id}-${Math.floor(Date.now() / 60000)}` });
    if (pi.status !== 'succeeded') throw new Error(`payment ${pi.status}`);
    return await credit({ agentId: agent.id, customer: agent.stripe_customer, mills, ref: pi.id, source: 'auto', currency: pi.currency, amount: pi.amount, notify, pi: pi.id });
  } catch (e) {
    // 3D Secure on an off-session charge: the bank wants the cardholder. Pause and ask them to confirm in the console.
    if (e.code === 'authentication_required' || e.raw?.payment_intent?.status === 'requires_action') {
      notify?.({ type: 'auto_topup_needs_auth', agent: agent.name, agent_id: agent.id, pi: e.raw?.payment_intent?.id });
    }
    run('UPDATE agents SET auto_topup = 0 WHERE id = ?', agent.id); // stop retrying a failing card
    notify?.({ type: 'auto_topup_failed', agent: agent.name, agent_id: agent.id, reason: e.raw?.decline_code || e.code || e.message });
    return { failed: e.message };
  } finally {
    charging.delete(agent.id);
  }
}
// Webhook path for auto top-ups (the synchronous path normally gets there first; credit() runs once).
export async function fulfillPaymentIntent(pi, notify) {
  if (pi.metadata?.app !== 'setlq' || !['auto_topup', 'scenario'].includes(pi.metadata.kind)) return { skipped: 'not ours' };
  return credit({ agentId: pi.metadata.agent_id, customer: pi.customer, mills: Number(pi.metadata.pack_mills), ref: pi.id, source: pi.metadata.kind === 'scenario' ? 'test' : 'auto', currency: pi.currency, amount: pi.amount, notify, pi: pi.id });
}

// Stripe-hosted page where the agent's team updates its card and downloads invoices.
export async function portal(agent, returnUrl) {
  return stripe.billingPortal.sessions.create({ customer: agent.stripe_customer, return_url: returnUrl });
}

export async function meterRead(agent, read) {
  if (!agent.stripe_customer) return;
  await stripe.billing.meterEvents.create({
    event_name: read.kind === 'answer' ? METERS.answer : METERS.page,
    identifier: read.id,
    payload: { stripe_customer_id: agent.stripe_customer, value: String(read.price_mills) },
  });
  run('UPDATE reads SET metered = 1 WHERE id = ?', read.id);
}

// Live view of what Stripe holds for an agent: credits, usage totals and the upcoming invoice.
export async function proof(agent) {
  const out = { customer: agent.stripe_customer, subscription: agent.stripe_subscription };
  const jobs = [];
  jobs.push(stripe.billing.creditGrants.list({ customer: agent.stripe_customer, limit: 10 })
    .then((r) => { out.grants = r.data.map((g) => ({ id: g.id, name: g.name, category: g.category, cents: g.amount?.monetary?.value, expires_at: g.expires_at, created: g.created })); })
    .catch((e) => { out.grants_error = e.message; }));
  jobs.push(stripe.billing.creditBalanceSummaries.retrieve({ customer: agent.stripe_customer, filter: { type: 'applicability_scope', applicability_scope: { price_type: 'metered' } } })
    .then((b) => { out.credit_balance_cents = b.balances?.[0]?.available_balance?.monetary?.value ?? 0; })
    .catch((e) => { out.credit_error = e.message; }));
  if (agent.stripe_subscription) {
    jobs.push(stripe.invoices.createPreview({ customer: agent.stripe_customer, subscription: agent.stripe_subscription })
      .then((inv) => {
        out.invoice = {
          period_end: inv.period_end, subtotal: inv.subtotal, total: inv.total, amount_due: inv.amount_due,
          credits: (inv.total_pretax_credit_amounts || []).reduce((s, c) => s + (c.amount || 0), 0),
          lines: inv.lines.data.map((l) => ({ description: l.description, quantity: l.quantity, amount: l.amount })),
        };
      }).catch((e) => { out.invoice_error = e.message; }));
    const end = Math.ceil(Date.now() / 60000) * 60, start = end - 30 * 86400;
    for (const kind of ['page', 'answer']) {
      jobs.push(stripe.billing.meters.listEventSummaries(catalog[`meter_${kind}`], { customer: agent.stripe_customer, start_time: start, end_time: end })
        .then((r) => { out[`metered_${kind}_mills`] = r.data.reduce((s, x) => s + x.aggregated_value, 0); })
        .catch((e) => { out[`meter_${kind}_error`] = e.message; }));
    }
  }
  await Promise.all(jobs);
  return out;
}

export function verifyEvent(raw, sig) {
  return stripe.webhooks.constructEvent(raw, sig, webhookSecret());
}
export function seenEvent(evt) {
  return !run('INSERT OR IGNORE INTO stripe_events (id, type, created_at) VALUES (?, ?, ?)', evt.id, evt.type, now()).changes;
}
export { get };

// ======================= Plans: tiered SaaS, free trials, seats =======================
// Pay as you go is the metered subscription every agent gets at signup. Pro and Team are licensed plans on top,
// each with a free trial; Team is priced per seat. Each paid month adds the plan's crawl credits as a credit grant.
export const PLANS = {
  payg: { name: 'Pay as you go', usd: 0 },
  pro: { name: 'Pro', usd: 49, lookup: 'setlq_plan_pro', trial_days: 7, credit_mills: 60000, limit_mills: 200000 },
  team: { name: 'Team', usd: 15, per_seat: true, lookup: 'setlq_plan_team_seat', trial_days: 14, credit_mills: 20000, limit_mills: 50000, min_seats: 2, max_seats: 50 },
};
const planCredit = (plan, seats) => PLANS[plan].credit_mills * (PLANS[plan].per_seat ? seats : 1);
export async function startPlanCheckout(agent, plan, seats, origin, back = '/agent') {
  const P = PLANS[plan];
  if (!P?.lookup) throw new Error('Unknown plan');
  const qty = P.per_seat ? Math.min(P.max_seats, Math.max(P.min_seats, seats || 3)) : 1;
  return stripe.checkout.sessions.create({
    mode: 'subscription', customer: agent.stripe_customer,
    customer_update: { address: 'auto', name: 'auto' }, billing_address_collection: 'required',
    line_items: [{ price: catalog[P.lookup], quantity: qty, ...(P.per_seat && { adjustable_quantity: { enabled: true, minimum: P.min_seats, maximum: P.max_seats } }) }],
    subscription_data: { trial_period_days: P.trial_days, description: `Setlq ${P.name}`, metadata: { agent_id: agent.id, app: 'setlq', plan },
      trial_settings: { end_behavior: { missing_payment_method: 'cancel' } } },
    payment_method_collection: 'always',
    success_url: `${origin}${back}?paid={CHECKOUT_SESSION_ID}`, cancel_url: `${origin}${back}?canceled=1`,
    metadata: { agent_id: agent.id, app: 'setlq', purpose: 'plan', plan },
  });
}
async function grantPlanCredit(agentId, customer, mills, ref, name, category) {
  if (!mills || get('SELECT id FROM ledger WHERE id = ?', `plan-${ref}`)) return null;
  const g = await stripe.billing.creditGrants.create({
    customer, name, category, amount: { type: 'monetary', monetary: { currency: 'usd', value: Math.round(mills / 10) } },
    applicability_config: { scope: { price_type: 'metered' } }, metadata: { agent_id: agentId, app: 'setlq', kind: 'plan', ref },
  }, { idempotencyKey: `plan-grant-${ref}` });
  moveCredits(agentId, mills, 'plan', g.id, `plan-${ref}`);
  return g.id;
}
async function planStarted(s, notify) {
  const agentId = s.metadata.agent_id;
  if (!s.subscription) return { skipped: 'no subscription yet' };
  const sub = await stripe.subscriptions.retrieve(typeof s.subscription === 'string' ? s.subscription : s.subscription.id);
  const plan = s.metadata.plan, seats = sub.items.data[0]?.quantity || 1, P = PLANS[plan];
  run('UPDATE agents SET plan = ?, plan_subscription = ?, plan_seats = ?, plan_status = ?, postpaid_limit_mills = MAX(postpaid_limit_mills, ?) WHERE id = ?',
    plan, sub.id, seats, sub.status, P.limit_mills * (P.per_seat ? seats : 1), agentId);
  await syncCustomer(agentId, s.customer).catch(() => {});
  // The trial comes with the first month's crawl credits, as a promotional grant.
  const grant = await grantPlanCredit(agentId, s.customer, planCredit(plan, seats), `${sub.id}-start`, `Setlq ${P.name} ${sub.status === 'trialing' ? 'trial ' : ''}crawl credits`, sub.status === 'trialing' ? 'promotional' : 'paid');
  notify?.({ type: 'plan', agent_id: agentId, plan, seats, status: sub.status, grant });
  return { plan, seats, status: sub.status, trial_end: sub.trial_end };
}
export async function changeSeats(agent, seats) {
  if (agent.plan !== 'team' || !agent.plan_subscription) throw new Error('Seats apply to the Team plan');
  const P = PLANS.team;
  const q = Math.min(P.max_seats, Math.max(P.min_seats, Math.round(seats || 0)));
  const sub = await stripe.subscriptions.retrieve(agent.plan_subscription);
  await stripe.subscriptions.update(sub.id, { items: [{ id: sub.items.data[0].id, quantity: q }], proration_behavior: 'create_prorations' });
  run('UPDATE agents SET plan_seats = ? WHERE id = ?', q, agent.id);
  return { seats: q, prorated: true };
}
const subOf = (inv) => inv.parent?.subscription_details?.subscription || inv.subscription || null;
export async function invoicePaid(inv, notify) {
  const a = get('SELECT * FROM agents WHERE stripe_customer = ?', inv.customer);
  if (!a) return { skipped: 'not ours' };
  const subId = subOf(inv);
  if (subId && subId === a.plan_subscription && inv.amount_paid > 0) { // a paid plan month: add that month's crawl credits
    const P = PLANS[a.plan];
    const grant = await grantPlanCredit(a.id, a.stripe_customer, planCredit(a.plan, a.plan_seats || 1), inv.id, `Setlq ${P?.name} monthly crawl credits`, 'paid');
    notify?.({ type: 'plan_renewed', agent_id: a.id, invoice: inv.id, grant });
    return { plan_credit: grant };
  }
  return settleInvoice(inv, notify);
}
export function subscriptionChanged(sub, type, notify) {
  const a = get('SELECT id, name FROM agents WHERE plan_subscription = ?', sub.id);
  if (!a) return;
  if (type === 'customer.subscription.deleted') run('UPDATE agents SET plan = NULL, plan_subscription = NULL, plan_seats = NULL, plan_status = ? WHERE id = ?', 'canceled', a.id);
  else run('UPDATE agents SET plan_status = ?, plan_seats = ? WHERE id = ?', sub.status, sub.items?.data?.[0]?.quantity ?? null, a.id);
  notify?.({ type: type === 'customer.subscription.trial_will_end' ? 'trial_ending' : 'plan_status', agent: a.name, status: sub.status });
}

// ======================= Refunds: full or partial, of unspent credit =======================
async function paymentIntentOf(f) {
  if (f.payment_intent) return f.payment_intent;
  if (f.session_id.startsWith('pi_')) return f.session_id;
  const s = await stripe.checkout.sessions.retrieve(f.session_id);
  if (s.payment_intent) return typeof s.payment_intent === 'string' ? s.payment_intent : s.payment_intent.id;
  if (s.invoice) { // first pack was bought with the subscription: find the invoice's payment
    const pays = await stripe.invoicePayments.list({ invoice: typeof s.invoice === 'string' ? s.invoice : s.invoice.id, limit: 1 });
    const pi = pays.data[0]?.payment?.payment_intent;
    return typeof pi === 'string' ? pi : pi?.id;
  }
  return null;
}
export async function refundTopUp(agent, ref, mills, notify) {
  const f = get('SELECT * FROM fulfilled WHERE session_id = ? AND agent_id = ?', ref, agent.id);
  if (!f) throw Object.assign(new Error('Top-up not found'), { status: 404 });
  const left = f.mills - (f.refunded_mills || 0);
  const want = Math.min(mills || left, left);
  const refundable = Math.min(want, Math.max(0, agent.balance_mills));
  if (refundable < 500) throw Object.assign(new Error('Less than $0.50 of this credit is unspent, so there is nothing to refund.'), { status: 400 });
  const pi = await paymentIntentOf(f);
  if (!pi) throw new Error('No Stripe payment found for this top-up');
  const intent = await stripe.paymentIntents.retrieve(pi);
  const amount = Math.floor(intent.amount_received * refundable / f.mills); // in the currency the card was charged in
  const r = await stripe.refunds.create({ payment_intent: pi, amount, reason: 'requested_by_customer', metadata: { app: 'setlq', agent_id: agent.id, ref, mills: String(refundable) } },
    { idempotencyKey: `refund-${ref}-${f.refunded_mills || 0}-${refundable}` });
  moveCredits(agent.id, -refundable, 'refund-topup', r.id, `rf-${r.id}`);
  run('UPDATE fulfilled SET refunded_mills = refunded_mills + ?, payment_intent = ? WHERE session_id = ?', refundable, pi, ref);
  // Keep Stripe's credit balance true: void the pack's grant and re-grant what is still unrefunded.
  if (f.grant_id) {
    await stripe.billing.creditGrants.voidGrant(f.grant_id).catch((e) => console.error('void grant failed:', e.message));
    const remain = f.mills - (f.refunded_mills || 0) - refundable;
    if (remain > 0) {
      const g = await stripe.billing.creditGrants.create({
        customer: agent.stripe_customer, name: `Setlq credit pack (after refund) $${(remain / 1000).toFixed(2)}`, category: 'paid',
        amount: { type: 'monetary', monetary: { currency: 'usd', value: Math.round(remain / 10) } }, applicability_config: { scope: { price_type: 'metered' } },
        metadata: { app: 'setlq', agent_id: agent.id, payment: ref, after_refund: r.id },
      }, { idempotencyKey: `regrant-${r.id}` }).catch(() => null);
      if (g) run('UPDATE fulfilled SET grant_id = ? WHERE session_id = ?', g.id, ref);
    } else run('UPDATE fulfilled SET grant_id = NULL WHERE session_id = ?', ref);
  }
  notify?.({ type: 'refund', agent: agent.name, agent_id: agent.id, mills: refundable, refund: r.id });
  return { id: r.id, status: r.status, amount, currency: r.currency, mills: refundable, partial: refundable < left };
}

// ======================= Holds: authorize now, capture what the job used =======================
// A big crawl job reserves budget on the saved card (capture_method: manual). The hold is spendable at once;
// when the job ends, Setlq captures only what was used (Stripe minimum $0.50) and releases the rest.
export async function placeHold(agent, mills, notify) {
  if (!agent.payment_method) throw Object.assign(new Error('Save a card first (buy a pack or turn on postpaid).'), { status: 400 });
  if (mills < 5000 || mills > 100000) throw Object.assign(new Error('Holds are $5 to $100.'), { status: 400 });
  if (get("SELECT id FROM holds WHERE agent_id = ? AND status = 'authorized'", agent.id)) throw Object.assign(new Error('Finish the open hold first.'), { status: 400 });
  const pi = await stripe.paymentIntents.create({
    amount: Math.round(mills / 10), currency: 'usd', customer: agent.stripe_customer, payment_method: agent.payment_method,
    capture_method: 'manual', off_session: true, confirm: true, description: 'Setlq crawl job hold',
    metadata: { app: 'setlq', kind: 'hold', agent_id: agent.id, hold_mills: String(mills) },
  });
  if (pi.status !== 'requires_capture') throw new Error(`Hold not placed: ${pi.status}`);
  run("INSERT INTO holds (id, agent_id, mills, captured_mills, status, created_at) VALUES (?, ?, ?, 0, 'authorized', ?)", pi.id, agent.id, mills, now());
  moveCredits(agent.id, mills, 'hold', pi.id, `hold-${pi.id}`);
  notify?.({ type: 'hold', agent: agent.name, agent_id: agent.id, mills, pi: pi.id, status: 'authorized' });
  return { id: pi.id, status: 'authorized', mills, expires: 'in 7 days' };
}
export async function captureHold(agent, holdId, notify) {
  const h = get('SELECT * FROM holds WHERE id = ? AND agent_id = ?', holdId, agent.id);
  if (!h || h.status !== 'authorized') throw Object.assign(new Error('No open hold'), { status: 404 });
  const spent = get("SELECT COALESCE(SUM(price_mills), 0) AS m FROM reads WHERE agent_id = ? AND status = 'paid' AND created_at >= ?", agent.id, h.created_at).m;
  const used = Math.min(h.mills, Math.ceil(spent / 10) * 10);
  let captured = 0, status = 'released';
  if (used > 0) {
    captured = Math.max(used, 500); // Stripe's minimum charge; anything above what was used stays as credit
    await stripe.paymentIntents.capture(h.id, { amount_to_capture: Math.round(captured / 10) });
    status = captured < h.mills ? 'partly captured' : 'captured';
    await stripe.billing.creditGrants.create({
      customer: agent.stripe_customer, name: `Setlq crawl job (captured hold) $${(captured / 1000).toFixed(2)}`, category: 'paid',
      amount: { type: 'monetary', monetary: { currency: 'usd', value: Math.round(captured / 10) } }, applicability_config: { scope: { price_type: 'metered' } },
      metadata: { app: 'setlq', agent_id: agent.id, hold: h.id },
    }, { idempotencyKey: `hold-grant-${h.id}` }).catch((e) => console.error('hold grant failed:', e.message));
  } else await stripe.paymentIntents.cancel(h.id);
  moveCredits(agent.id, -(h.mills - captured), 'hold-release', h.id, `release-${h.id}`, -1e12);
  run('UPDATE holds SET status = ?, captured_mills = ?, closed_at = ? WHERE id = ?', status, captured, now(), h.id);
  notify?.({ type: 'hold', agent: agent.name, agent_id: agent.id, mills: captured, pi: h.id, status });
  return { id: h.id, status, used_mills: used, captured_mills: captured, released_mills: h.mills - captured };
}

// ======================= Declines, Radar, 3D Secure and disputes =======================
// Stripe test payment methods, run as a real $5 top-up on the agent's account, so the console shows what Setlq does with each.
export const SCENARIOS = {
  success: { pm: 'pm_card_visa', label: 'Card succeeds' },
  insufficient_funds: { pm: 'pm_card_visa_chargeDeclinedInsufficientFunds', label: 'Insufficient funds' },
  expired_card: { pm: 'pm_card_chargeDeclinedExpiredCard', label: 'Expired card' },
  incorrect_cvc: { pm: 'pm_card_chargeDeclinedIncorrectCvc', label: 'Incorrect CVC' },
  radar_block: { pm: 'pm_card_radarBlock', label: 'Blocked by Radar' },
  three_d_secure: { pm: 'pm_card_authenticationRequired', label: '3D Secure required' },
  dispute: { pm: 'pm_card_createDispute', label: 'Charge gets disputed' },
};
const WHAT_SETLQ_DOES = {
  insufficient_funds: 'No credit added. Auto top-up pauses and the agent gets 402 until the owner updates the card.',
  expired_card: 'No credit added. The console asks for a new card through the Stripe portal.',
  incorrect_cvc: 'No credit added. Checkout asks the person to re-enter the card.',
  radar_block: 'Stripe Radar blocked it as high risk. No credit, and the attempt is logged.',
  card_declined: 'No credit added. Auto top-up pauses.',
};
export async function runScenario(agent, key, notify) {
  if (key.startsWith('pi_')) { // after the 3D Secure pop-up: check and credit
    const pi = await stripe.paymentIntents.retrieve(key);
    if (pi.metadata?.agent_id !== agent.id) throw Object.assign(new Error('Not yours'), { status: 403 });
    if (pi.status === 'succeeded') return { outcome: 'succeeded', ...(await fulfillPaymentIntent(pi, notify)) };
    return { outcome: pi.status, message: pi.last_payment_error?.message || 'Not authenticated' };
  }
  const sc = SCENARIOS[key];
  if (!sc) throw Object.assign(new Error('Unknown scenario'), { status: 400 });
  try {
    const meta = { app: 'setlq', kind: 'scenario', scenario: key, agent_id: agent.id, pack_mills: '5000' };
    const description = `Setlq test top-up: ${sc.label}`;
    // 3D Secure runs on-session so the cardholder sees the bank's pop-up. The others run like auto top-up:
    // the test card is saved to the customer and charged off-session.
    const pi = key === 'three_d_secure'
      ? await stripe.paymentIntents.create({ amount: 500, currency: 'usd', customer: agent.stripe_customer, payment_method: sc.pm, confirm: true,
          automatic_payment_methods: { enabled: true, allow_redirects: 'never' }, description, metadata: meta })
      : await stripe.paymentIntents.create({ amount: 500, currency: 'usd', customer: agent.stripe_customer,
          payment_method: (await stripe.paymentMethods.attach(sc.pm, { customer: agent.stripe_customer })).id,
          off_session: true, confirm: true, description, metadata: meta });
    if (pi.status === 'requires_action') return { outcome: 'requires_action', pi: pi.id, client_secret: pi.client_secret, message: 'The bank asks the cardholder to confirm (3D Secure). Complete the pop-up.' };
    if (pi.status === 'succeeded') {
      const r = await fulfillPaymentIntent(pi, notify);
      return { outcome: 'succeeded', ...r, message: key === 'dispute' ? 'Paid, then the cardholder disputes it. Watch for charge.dispute.created: Setlq pauses the account and sends receipts as evidence.' : '$5 of credit added as a paid credit grant.' };
    }
    return { outcome: pi.status };
  } catch (e) {
    const code = e.raw?.decline_code || e.code;
    const out = { outcome: key === 'radar_block' ? 'blocked' : 'declined', code, message: e.message, setlq: WHAT_SETLQ_DOES[key] || WHAT_SETLQ_DOES.card_declined };
    notify?.({ type: 'payment_failed', agent: agent.name, reason: code, scenario: key });
    return out;
  }
}
export function paymentFailed(pi, notify) {
  if (pi.metadata?.app !== 'setlq') return;
  notify?.({ type: 'payment_failed', agent_id: pi.metadata.agent_id, reason: pi.last_payment_error?.decline_code || pi.last_payment_error?.code, kind: pi.metadata.kind });
}
// A disputed charge: pause the agent's key, then answer with Setlq's receipts as evidence.
export async function disputeOpened(d, notify) {
  const ch = await stripe.charges.retrieve(typeof d.charge === 'string' ? d.charge : d.charge.id);
  const a = get('SELECT * FROM agents WHERE stripe_customer = ?', ch.customer);
  if (!a) return { skipped: 'not ours' };
  run('UPDATE agents SET frozen = 1, auto_topup = 0 WHERE id = ?', a.id);
  const rows = all("SELECT id, url, path, site_id, purpose, price_mills, created_at FROM reads WHERE agent_id = ? AND status = 'paid' ORDER BY created_at DESC LIMIT 60", a.id);
  const total = get("SELECT COUNT(*) AS n, COALESCE(SUM(price_mills), 0) AS m, MIN(created_at) AS first FROM reads WHERE agent_id = ? AND status = 'paid'", a.id);
  const log = rows.map((r) => `${new Date(r.created_at).toISOString()} receipt ${r.id} ${r.site_id} ${r.url || r.path} purpose=${r.purpose} $${(r.price_mills / 1000).toFixed(3)}`).join('\n');
  const evidence = {
    product_description: 'Prepaid crawl credit for the Setlq API. Each crawl is authorized by the customer\'s API key and spending rules and returns a receipt.',
    customer_name: a.name, customer_email_address: a.email,
    service_date: total.first ? new Date(total.first).toISOString().slice(0, 10) : undefined,
    access_activity_log: log.slice(0, 19000) || 'No crawls yet.',
    uncategorized_text: '',
  };
  const last = rows[0]?.created_at;
  const story = await disputeNarrative({ customer: a.name, amount: `${(d.amount / 100).toFixed(2)} ${d.currency.toUpperCase()}`, reason: d.reason, n: total.n, total: (total.m / 1000).toFixed(3),
    first: total.first ? new Date(total.first).toISOString().slice(0, 10) : 'n/a', last: last ? new Date(last).toISOString().slice(0, 10) : 'n/a',
    sites: new Set(rows.map((r) => r.site_id)).size, cap: (a.mandate_max_mills / 1000).toFixed(3), daily: (a.mandate_daily_mills / 1000).toFixed(2), sample: rows.slice(0, 3).map((r) => r.id).join(', ') });
  evidence.uncategorized_text = story.text.slice(0, 19000);
  let status = d.status;
  try { status = (await stripe.disputes.update(d.id, { evidence, submit: true, metadata: { app: 'setlq', agent_id: a.id } })).status; } catch (e) { console.error('dispute evidence failed:', e.message); }
  run('INSERT OR REPLACE INTO disputes (id, agent_id, charge, amount, currency, reason, status, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    d.id, a.id, ch.id, d.amount, d.currency, d.reason, status, `${total.n} receipts · summary by ${story.generated_by}`, now());
  notify?.({ type: 'dispute', agent: a.name, agent_id: a.id, dispute: d.id, status, receipts: total.n });
  return { dispute: d.id, status };
}
export function disputeClosed(d, notify) {
  const row = get('SELECT * FROM disputes WHERE id = ?', d.id);
  if (!row) return;
  run('UPDATE disputes SET status = ? WHERE id = ?', d.status, d.id);
  if (d.status === 'won') run('UPDATE agents SET frozen = 0 WHERE id = ?', row.agent_id);
  notify?.({ type: 'dispute', agent_id: row.agent_id, dispute: d.id, status: d.status });
}

// ======================= Connect: route earnings to each site, minus Setlq's fee =======================
export const PLATFORM_FEE = 0.2;
const connectHelp = (e) => (/signed up for Connect/i.test(e.message) ? Object.assign(new Error('Stripe Connect is not turned on for this Stripe sandbox yet. Turn it on in the Stripe Dashboard under Connect, then try again.'), { status: 409, code: 'connect_off' }) : e);
export async function connectOnboard(site, origin) {
  try {
    let acct = site.stripe_account;
    if (!acct) {
      const a = await stripe.accounts.create({
        controller: { stripe_dashboard: { type: 'express' }, fees: { payer: 'application' }, losses: { payments: 'application' } },
        capabilities: { transfers: { requested: true } },
        business_profile: { name: site.name, url: `https://${site.domain}` }, metadata: { app: 'setlq', site_id: site.id },
      });
      acct = a.id;
      run('UPDATE sites SET stripe_account = ? WHERE id = ?', acct, site.id);
    }
    const link = await stripe.accountLinks.create({ account: acct, type: 'account_onboarding', refresh_url: `${origin}/sites?connect=retry`, return_url: `${origin}/sites?connect=done` });
    return { url: link.url, account: acct };
  } catch (e) { throw connectHelp(e); }
}
export async function connectStatus(site) {
  if (!site.stripe_account) return { connected: false };
  const a = await stripe.accounts.retrieve(site.stripe_account);
  return { connected: true, account: a.id, details_submitted: a.details_submitted, payouts_enabled: a.payouts_enabled, transfers: a.capabilities?.transfers, due: a.requirements?.currently_due?.length || 0 };
}
export async function payoutSite(site, grossMills, notify) {
  const fee = Math.round(grossMills * PLATFORM_FEE), net = grossMills - fee;
  if (net < 100) throw Object.assign(new Error('Less than $0.10 to pay out yet.'), { status: 400 });
  const pid = `po_${Date.now().toString(36)}`;
  try {
    if (!site.stripe_account) throw Object.assign(new Error('Connect a Stripe account first.'), { status: 400 });
    const t = await stripe.transfers.create({ amount: Math.round(net / 10), currency: 'usd', destination: site.stripe_account, description: `Setlq earnings for ${site.name}`, metadata: { app: 'setlq', site_id: site.id, gross_mills: String(grossMills), fee_mills: String(fee) } });
    run("INSERT INTO payouts (id, site_id, gross_mills, fee_mills, net_mills, transfer, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'paid', ?)", pid, site.id, grossMills, fee, net, t.id, now());
    notify?.({ type: 'payout', site: site.name, net_mills: net, fee_mills: fee, transfer: t.id });
    return { id: pid, transfer: t.id, gross_mills: grossMills, fee_mills: fee, net_mills: net };
  } catch (e) { throw connectHelp(e); }
}
