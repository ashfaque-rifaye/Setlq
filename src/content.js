// Chennai Tech Daily: a fictional publisher used to demo Setlq. All people, firms and figures are invented.
export const SITE = { name: 'Chennai Tech Daily', tagline: 'Technology and business from South India', licence: 'CTD-AI-1.0: agents may quote with a link; no model training' };

// Price tiers that fit any site or creator: news, research, catalogs, rate cards, listings, videos, photos, posts.
// Each site sets its own price per tier.
export const TIERS = {
  live: { name: 'Live data', hint: 'news, prices, stock, fares, rates', price_mills: 8 },
  premium: { name: 'Premium / paywalled', hint: 'research, datasets, case law, members-only pages', price_mills: 15 },
  standard: { name: 'Standard page', hint: 'explainers, docs, listings', price_mills: 4 },
  basic: { name: 'Basic page', hint: 'reviews, opinion, social posts, marketing pages', price_mills: 2 },
  video: { name: 'Video', hint: 'videos and shorts: transcript, key frames, clip link', price_mills: 25 },
  image: { name: 'Image', hint: 'photos and illustrations: caption, licence, full-size link', price_mills: 10 },
};
export const ANSWER_MILLS = 20;

export const ARTICLES = [
  {
    slug: 'port-ai-customs-pilot', section: 'News', author: 'Meera Krishnan', date: '2026-12-04',
    title: 'Chennai port trials AI pre-checks for export paperwork',
    body: `A three-month pilot at the Chennai port will let exporters upload shipping bills and commercial invoices to an AI checker before cargo reaches the gate. The port trust says the checker flags mismatched HS codes, missing certificates of origin and weight discrepancies, the three errors behind most of last quarter's held containers.

Fourteen exporters of seafood, auto parts and leather goods have joined the first phase. Each upload is checked in under a minute, and flagged documents go to a human customs broker before submission.

Officials did not say which model powers the checker. A wider rollout depends on whether the pilot cuts average dwell time, which the port trust put at 2.9 days in November.`,
  },
  {
    slug: 'saas-startups-usd-pricing', section: 'News', author: 'Arjun Rao', date: '2026-12-03',
    title: 'Tamil Nadu SaaS startups move to usage pricing for US buyers',
    body: `At least six Chennai software firms selling to American mid-market companies have dropped flat annual licences in favour of usage-based plans this year, founders said at a meetup in Guindy on Tuesday.

"Our US customers wanted to start small," said the founder of a contract-review startup that now bills per document. Another firm, which sells call-analytics software, charges per minute of audio processed and says its average deal size fell but its win rate doubled.

Founders cited prepaid credits as the common pattern: customers buy a block of credits by card, usage draws it down, and an invoice at month end shows what was used.`,
  },
  {
    slug: 'ev-two-wheeler-batteries-q3', section: 'News', author: 'Divya Subramanian', date: '2026-12-02',
    title: 'Two-wheeler battery swaps double in Chennai, operators say',
    body: `Battery-swapping stations for electric scooters in Chennai logged about twice as many swaps in October as in July, according to figures shared by two operators.

Delivery riders account for most swaps. One operator said a typical rider swaps 2.4 times a day and pays per swap rather than a monthly plan, because rider earnings vary week to week.

Operators expect growth to slow during the northeast monsoon, when deliveries rise but riders avoid waterlogged stations.`,
  },
  {
    slug: 'state-of-ai-crawlers-2026', section: 'Research', author: 'CTD Research Desk', date: '2026-11-28',
    title: 'Report: what AI crawlers took from 40 Indian news sites this year',
    body: `Our research desk analysed twelve months of server logs from 40 Indian news and magazine sites that agreed to share them. AI crawlers made up 31 percent of all page requests by October, up from 9 percent in January.

Fewer than one in two hundred AI crawler visits sent a human reader back to the site. Training crawlers fetched archives in bulk; agent crawlers, which fetch pages to answer a user's question in real time, grew fastest in the second half of the year.

Publishers that blocked AI crawlers outright saw requests fall by 70 percent within a month, but agent traffic returned through rotating user agents. The report recommends priced access over blocking: a published rate per page, enforced at the edge, with a clear licence.

Methodology: user agents were matched against published crawler lists, and unlabelled traffic was classified by request patterns. Sites are anonymised.`,
  },
  {
    slug: 'gcc-hiring-index-q4', section: 'Research', author: 'CTD Research Desk', date: '2026-11-20',
    title: 'Global capability centres in Chennai: Q4 hiring index',
    body: `The CTD hiring index for global capability centres in Chennai rose to 118 in the fourth quarter (base 100 in Q1 2025). Data engineering, cloud security and AI evaluation roles grew fastest; traditional application support declined for a third straight quarter.

Median offers for AI evaluation engineers with three to five years of experience reached 24 lakh rupees, 18 percent above comparable backend roles. Centres serving US healthcare and European insurance clients led hiring.

The index is built from 2,300 public job postings by 61 centres, weighted by seniority. Full tables are available to subscribers.`,
  },
  {
    slug: 'what-is-http-402', section: 'Explainer', author: 'Arjun Rao', date: '2026-10-15',
    title: 'Explainer: HTTP 402, the status code the web forgot',
    body: `HTTP status code 402 means Payment Required. It was reserved in the early days of the web for digital payments that never arrived, and most servers never use it.

AI agents have revived interest in it. An agent that requests a page and receives a 402 can read the price and payment terms from the response, top up an account, and try again without a human in the loop. Unlike a login wall, a 402 tells the machine exactly what it needs to do.

A useful 402 response includes the price of the resource, the caller's current balance, and a link to add funds. Payments are best handled in prepaid blocks, since card networks cannot charge fractions of a cent per request.`,
  },
  {
    slug: 'filter-coffee-economics', section: 'Explainer', author: 'Meera Krishnan', date: '2026-09-30',
    title: 'The economics of a Chennai filter coffee stall',
    body: `A busy filter coffee stall in Mylapore sells about 900 tumblers a day at 25 rupees each. Milk is the largest cost, roughly 40 percent of the price, followed by coffee powder blended with chicory at about 15 percent.

The stall's margins depend on volume more than price: rent is fixed, and every extra tumbler in the morning rush is mostly profit. Owners told us UPI payments now account for nine in ten sales, which ended the daily hunt for change.

The lesson travels well beyond coffee: when unit prices are small, the business is won on throughput and on making each payment effortless.`,
  },
  {
    slug: 'monsoon-ready-servers', section: 'Explainer', author: 'Divya Subramanian', date: '2026-08-12',
    title: 'How Chennai data centres prepare for the northeast monsoon',
    body: `Data centres in Chennai's Ambattur and Siruseri clusters plan for the northeast monsoon months ahead. Generators and fuel stores sit above the 2015 flood line, and most operators keep 72 hours of diesel on site from October to December.

Network resilience matters as much as power. Facilities contract at least two fibre routes that leave the city in different directions, after the 2015 floods cut a single trunk route for days.

For customers, the practical step is to place backups in a second region outside the coastal flood zone and to test failover before the rains, not during them.`,
  },
  {
    slug: 'review-budget-laptops-2026', section: 'Review', author: 'Karthik Iyer', date: '2026-11-25',
    title: 'Review: the best budget laptops for students in 2026',
    body: `We tested seven laptops under 50,000 rupees for a month of college use: note-taking, video calls, light coding and streaming.

The best all-rounder had a sharp 14-inch screen, a comfortable keyboard and nine hours of real battery life. Its weak point is a 256 GB drive that fills quickly. The cheapest model we tested is fine for documents but struggles with more than ten browser tabs.

Our advice: prioritise 16 GB of memory over a faster processor. Memory is what keeps a budget laptop usable for four years.`,
  },
  {
    slug: 'opinion-pay-the-publishers', section: 'Opinion', author: 'Lakshmi Narayanan', date: '2026-11-30',
    title: 'Opinion: AI agents should pay for what they read',
    body: `Every day, AI agents read our reporting to answer questions for their users. They rarely send readers back, and they never pay. That cannot last.

Blocking crawlers is a losing game; agents change their user agents faster than we can update our lists. The better answer is a price. If an agent wants a page, it should pay a fraction of a cent for it, the way a reader once paid for a newspaper.

The technology exists: a status code that says payment is required, prepaid credits, and billing that can count every page. What is missing is the will to set a price. Publishers should set one now, while agents still need us.`,
  },
];

export const bySlug = Object.fromEntries(ARTICLES.map((a) => [a.slug, a]));
export const sectionTier = { News: 'live', Rates: 'live', Product: 'live', Research: 'premium', Dataset: 'premium', 'Case law': 'premium', Explainer: 'standard', Listing: 'standard', Docs: 'standard', Review: 'basic', Opinion: 'basic', Guide: 'basic', Post: 'basic', Video: 'video', Short: 'video', Photo: 'image', Gallery: 'image' };
