# Setlq

AI agents crawl the web millions of times a day: news, research, product catalogs, rate cards, listings, paywalled pages, videos, photos and social posts. The sites get nothing back, and nobody checks whether a bot is allowed to take a page, or allowed to spend money on it.

**Setlq makes every AI crawl authorized and paid.** Crawl is Setlq's first product: a pay-per-crawl gate for any site or creator, billed entirely with Stripe.

- **Any site or creator joins** with a connector (Express middleware, Cloudflare Worker or Nginx `auth_request`). People pass straight through; only AI agents are checked.
- **The owner picks what costs money** with path rules (`/research/*`, `/pricing`) and sets its own price per tier: live data, premium, standard, basic, video, image. AI can suggest tiers; the owner sets every price.
- **Every crawl passes eight checks** before money moves: site on the network, a paid rule matches, the agent sent a key, the site licenses the purpose (search, answer, training), the agent's owner allows it, the price is under the agent's cap, the daily budget has room, and credit or the postpaid limit covers it.
- **402** means pay first. **403** means the site's licence or the agent's own rules say no; nothing is charged. **200** comes with `Setlq-Charged`, a receipt and a Stripe meter event.

Built for the Stripe × The Product Folks **Make It Count** buildathon, Chennai, 5 Dec 2026 (Micro-Transactions track).

## How agents pay

1. **Crawl credits first.** $10 free at signup (a Stripe promotional credit grant), plus the plan's monthly credits.
2. **Then prepaid or postpaid.**
   - *Prepaid:* $5, $10 or $25 packs in Stripe Checkout, in local currency, with optional auto top-up when credit runs low.
   - *Postpaid:* a card saved through Checkout in setup mode. Usage beyond credits goes on one Stripe usage invoice a month, up to a limit the owner sets.
3. **Plans.** Pay as you go (metered, $0), Pro ($49/month, 7-day free trial, $60 of crawl credits a month), Team ($15 per seat, 14-day free trial, $20 of credits per seat, prorated seat changes).
4. **Within the owner's rules.** A cap per crawl, a daily budget and allowed purposes. An AI review proposes rules from the last 7 days of crawling.
5. **Receipt for everything.** Each charge is a receipt and a Stripe meter event. Credit grants pay the invoice first.

## Stripe, end to end

| Stripe product | What Setlq does with it |
|---|---|
| Customers | One per agent team, with billing country and saved card. |
| Checkout | Credit packs, plan sign-ups with trials, and card setup for postpaid. Adaptive Pricing for local currency; billing address required (India export rules); dynamic payment methods. |
| Subscriptions | A metered pay-as-you-go subscription from signup; Pro and Team plans with free trials; Team billed per seat with prorations. |
| Billing meters | Every paid crawl, cited answer and AI token fee is a meter event (`setlq_page_mills`, `setlq_answer_mills`, `setlq_ai_token_mills`). |
| AI token metering | Model tokens on each answer are billed at wholesale model cost plus a markup (25% by default), as their own meter. |
| Credit grants | Welcome credit (promotional, expires in 90 days), packs and captured holds (paid), plan credits each month. On a refund the grant is voided and the rest re-granted. |
| Invoices | "Close the month now" ends the usage period: Stripe invoices metered usage, applies credits and charges the card. Later top-ups get an invoice too. |
| Holds and captures | A big crawl job authorizes $20 on the card (`capture_method: manual`). When it ends, Setlq captures what was used (Stripe's $0.50 minimum) and releases the rest. |
| Refunds | Unspent credit back to the card, in full or in part, in the currency it was charged in. |
| Off-session payments | Auto top-up charges the saved card. Declines pause auto top-up; 3D Secure requests ask the cardholder to confirm. |
| Radar, declines, 3D Secure | A test panel runs real $5 charges with Stripe test cards: insufficient funds, expired card, wrong CVC, Radar block, 3D Secure (with the Stripe.js pop-up), and dispute. |
| Disputes | `charge.dispute.created` pauses the agent's key and submits evidence to Stripe: the receipt log plus an AI-written summary. |
| Connect | Each site onboards its own Stripe account (Express). Earnings minus a 20% platform fee are transferred to it. Needs Connect turned on in the Stripe account. |
| Billing Portal | Invoices, cards and plan changes on a Stripe-hosted page. |
| Webhooks | Signed and deduplicated: checkout (including async payments), payment intents, invoices, subscriptions, credit grants, refunds, disputes. |

## AI in Setlq

Gemini 3 Flash on Vertex AI does the AI work (Gemini 2.5 Flash takes over if it is slow), with Claude as backup; without a working key, rule-based fallbacks run, and every result says which one made it.

| Where | What AI does |
|---|---|
| Crawl | Turns each paid page, video transcript or photo caption into clean JSON and markdown (summary, key points, entities). Packaged once, sold many times. |
| Cited answers | Answers only from paid pages and cites every claim. The answering site is paid; the tokens are metered with a markup. |
| Site setup | Reads the owner's terms of use and URLs, and drafts the licence, allowed uses and paid paths with tiers. The owner reviews and applies. |
| Tier suggestions | Suggests a tier per page. The owner sets the price. |
| Spending review | Reads an agent's last 7 days of crawls, flags risks and proposes a cap, daily budget and purposes. One click applies them. |
| Dispute evidence | Writes the evidence summary from the receipt log for Stripe. |
| MCP | Setlq is an MCP server at `/mcp`: AI assistants list sites, preflight, crawl and buy answers as tools, with the same checks and receipts. |
| Agentic commerce | Single-use spend tokens (`spt_...`): pay once, up to a set amount, on one site, within 15 minutes. |

## Sites and creators on the network

Ten fictional sample sites in nine countries, hosted by Setlq so the demo has live traffic:

| Site | Kind | Country |
|---|---|---|
| Northwind Parts | B2B product catalog | US |
| Harbourline Freight | Freight rate cards | AE |
| Meridian Health Review | Medical research (paywall) | US |
| Ledger & Lane | Market data and finance (paywall) | GB |
| Casa Lumen | Property listings | ES |
| Statute Weekly | Legal database (paywall) | DE |
| Tiffin Tales TV | Creator video channel | IN |
| Northlight Stock | Photo and video library | NL |
| Wanderlight | Travel creator: shorts, photos, posts | BR |
| Circuit Review | Product reviews and lab tests | SG |

## Run it

Needs Node 22.5 or later (it uses the built-in `node:sqlite`).

```
npm install
cp .env.example .env      # add your Stripe sandbox keys
npm start
```

| Route | Screen |
|---|---|
| `/` | Overview: live totals, cost calculator, how agents pay, Stripe and AI maps, connectors, network |
| `/signup`, `/login` | Accounts, plus one-click demo agent and demo site owner (Harbourline Freight) |
| `/onboarding` | Agent: key, credit, auto top-up, rules, first crawl. Site: connect, paid paths, prices, test bot |
| `/agent` | Balance, how you pay (credits, prepaid, postpaid), plans, refunds and holds, payment scenarios, spending rules with AI review, spend tokens, the agent runner, API and MCP |
| `/sites` | Connector and site key, AI setup, paid paths, prices and licence, Connect payouts, live crawls |

Light and dark themes: the switch is in the top bar. Every screen works on mobile.

**Webhooks:** set `PUBLIC_URL` to a deployed URL or a tunnel (`cloudflared tunnel --url http://localhost:3000`) and the server registers `/stripe/webhook`. Or run `stripe listen --forward-to localhost:3000/stripe/webhook` and set `STRIPE_WEBHOOK_SECRET`.

**Test cards:** `4242 4242 4242 4242` succeeds, `4000 0000 0000 0002` is declined, `4000 0027 6000 3184` asks for 3D Secure, `4000 0000 0000 0259` gets disputed.

## Agent API

```
GET  /v1/sites                              free: sites, paid paths, prices, licences
GET  /v1/authorize?url=<url>                free: would this crawl be allowed, and at what price?
GET  /v1/crawl?url=<url>                    paid: the page (or video/photo) as JSON + markdown, with a receipt
POST /v1/answer  {"question": "..."}        paid: a cited answer, plus metered AI tokens
POST /mcp                                   MCP (JSON-RPC): setlq_list_sites, setlq_authorize, setlq_crawl, setlq_answer, setlq_balance
Authorization: Bearer stq_test_...          (or a single-use spt_test_... token)
Setlq-Purpose: search | answer | training
```

Discovery: `/llms.txt`, `/.well-known/setlq.json`, `/v1/sites/<id>/llms.txt`.

## Connector API (for site owners)

```
POST /v1/gate   Authorization: Bearer sst_test_... (site key)
{ "url": "https://yoursite.com/pricing", "agent_key": "stq_...", "user_agent": "GPTBot/1.2", "purpose": "search" }
→ { "decision": "allow" | "free" | "payment_required" | "denied", "status": 200 | 402 | 403, "headers": {...}, "body": {...}, "receipt": {...} }
```

Ready-made connectors are in `public/connectors/`.

## Environment

See `.env.example`. Data lives in Turso when `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` are set (Setlq's tables are prefixed `setlq_`), else in a local SQLite file. Stripe keys must be sandbox keys; the server refuses a live key. AI is optional. Gemini runs on Vertex AI with Google credentials (Vertex does not accept API keys): your gcloud login locally (`gcloud auth application-default login`), and on Vercel either workload identity (`GOOGLE_WIF_AUDIENCE`, `GOOGLE_SERVICE_ACCOUNT`) or `GOOGLE_SERVICE_ACCOUNT_JSON`. `GOOGLE_CLOUD_PROJECT` names the project. `GEMINI_API_KEY` (AI Studio) and `ANTHROPIC_API_KEY` are backups. `AI_INPUT_USD_PER_MTOK`, `AI_OUTPUT_USD_PER_MTOK` and `AI_MARKUP` set the token metering.

## Compliance

Every paid crawl has a receipt naming the site, licence, purpose and price, and a Stripe meter event. Site earnings are paid through Stripe Connect, so Setlq never holds a site's funds beyond the payout cycle.

## Files

```
server.js                 gate (8 checks), agent API, MCP, connector API, accounts, billing routes, webhook, consoles
src/billing.js            Stripe: catalog, Checkout, credit grants, meters, plans, postpaid, holds, refunds, disputes, Connect
src/ai.js                 Gemini + Claude: packaging, answers, tiers, site setup, spending review, dispute evidence
src/sites.js              sample sites and creators, paid-path rules
src/content.js            price tiers
src/auth.js, src/db.js    accounts, sessions, the credit ledger; Turso (setlq_ tables) or local SQLite
public/                   overview, sign up, log in, onboarding, agent console, site console (light and dark)
public/connectors/        Express middleware, Cloudflare Worker, Nginx config
scripts/demo-agent.mjs    a terminal agent that crawls paid pages
```
