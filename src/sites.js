// Sites on the Setlq network. Any site can join: news, research, product catalogs, rate cards, listings, case law.
// The owner installs a connector on their own server and picks which paths cost money.
// The sites below are fictional (".example" domains; people, firms and figures invented). Setlq hosts their connector
// so the demo has live traffic; their pages are never shown to people here, only sold to agents as data.
import { sectionTier } from './content.js';

export const PURPOSES = {
  search: 'Search and retrieval (quote with a link)',
  answer: 'Cited answers inside an AI product',
  training: 'Model training',
};
export const GATES = { open: 'Free for people, priced for bots', paywall: 'Paywall for people, priced for bots', login: 'Customer login for people, priced for bots' };
export const CONNECTORS = { express: 'Node / Express middleware', worker: 'Cloudflare Worker', nginx: 'Nginx auth_request', hosted: 'Hosted by Setlq' };

const SECTION_PATH = { News: 'news', Research: 'research', Explainer: 'explainers', Review: 'reviews', Opinion: 'opinion', Product: 'products', Rates: 'rates', Listing: 'listings', Dataset: 'data', 'Case law': 'case-law', Docs: 'docs', Guide: 'guides', Video: 'videos', Short: 'shorts', Photo: 'photos', Gallery: 'galleries', Post: 'posts' };
export const pathFor = (a) => `/${SECTION_PATH[a.section] || 'pages'}/${a.slug}`;

const page = (section, slug, title, author, date, body, media) => ({ section, slug, title, author, date, body, ...(media && { media }) });

export const MOCK_SITES = [
  {
    id: 'northwind-parts', name: 'Northwind Parts', kind: 'B2B product catalog', domain: 'northwindparts.example', country: 'US', gate: 'login',
    licence: 'NWP-AI-1.0: show trade prices with a link; prices valid 24 hours',
    prices: { live: 5, premium: 12, standard: 3, basic: 1 }, answer_mills: 15, policy: { search: true, answer: true, training: false },
    pages: [
      page('Product', 'm8-stainless-hex-bolts-200', 'M8 x 30 stainless hex bolts, A2-70, box of 200', 'Catalog', '2026-12-05',
        `Trade price US$38.40 per box of 200, falling to US$34.10 from 20 boxes. 1,240 boxes in stock at the Ohio warehouse; ships in 1 business day.\n\nGrade A2-70 stainless, full thread, DIN 933. Certificate of conformity available on request.`),
      page('Product', 'servo-motor-750w', 'AC servo motor, 750 W, 2.39 Nm, with 3 m cable', 'Catalog', '2026-12-05',
        `Trade price US$412 each. 38 units in stock; next batch of 120 lands on 18 December.\n\nRated speed 3,000 rpm, 17-bit encoder, IP65. Compatible with the NW-D7 drive series.`),
      page('Docs', 'bulk-order-terms', 'Bulk order terms for trade accounts', 'Trade desk', '2026-10-01',
        `Orders over US$5,000 get net-30 terms after a credit check. Quotes hold for 7 days. Freight is free in the contiguous US above US$1,500.\n\nInternational orders ship DAP; duties are paid by the buyer.`),
    ],
  },
  {
    id: 'harbourline-freight', name: 'Harbourline Freight', kind: 'Freight rate cards', domain: 'harbourline.example', country: 'AE', gate: 'login',
    licence: 'HLF-AI-1.0: quote rates with the week and a link; no resale of rate tables',
    prices: { live: 20, premium: 35, standard: 5, basic: 2 }, answer_mills: 45, policy: { search: true, answer: true, training: false },
    pages: [
      page('Rates', 'jebel-ali-chennai-40ft', 'Spot rate: Jebel Ali to Chennai, 40 ft container, week 49', 'Rates desk', '2026-12-05',
        `All-in spot rate US$1,180 per 40 ft container, valid 1 to 7 December, down 6 percent on week 48. Transit 9 days; weekly sailings on Tuesday.\n\nBunker surcharge is included. Space is tight on the 9 December sailing.`),
      page('Rates', 'air-dubai-singapore-kg', 'Air freight: Dubai to Singapore, general cargo per kg', 'Rates desk', '2026-12-05',
        `US$2.35 per kg for 100 to 500 kg, US$1.95 per kg above 500 kg. Daily flights; 1 to 2 days door to airport.\n\nDangerous goods and temperature-controlled cargo are quoted separately.`),
      page('Docs', 'incoterms-we-quote', 'Which Incoterms we quote in', 'Operations', '2026-09-15',
        `We quote FOB, CIF and DAP for sea freight and FCA, CPT and DAP for air. DDP is available for the UAE, India and Singapore only.\n\nEvery quote names the Incoterm and the named place.`),
    ],
  },
  {
    id: 'meridian-health-review', name: 'Meridian Health Review', kind: 'Medical research journal', domain: 'meridianhealth.example', country: 'US', gate: 'paywall',
    licence: 'MHR-AI-2.1: cite the study and link; no training on patient cases',
    prices: { live: 10, premium: 25, standard: 8, basic: 5 }, answer_mills: 40, policy: { search: true, answer: true, training: false },
    pages: [
      page('Research', 'glp1-adherence-12-month', 'GLP-1 adherence drops by half within a year, registry review finds', 'Dana Whitfield', '2026-11-30',
        `A review of 41,000 patient records across nine outpatient networks found that 52 percent of people starting a GLP-1 medication had stopped within twelve months. Cost and supply gaps were the most cited reasons.\n\nPatients with a pharmacist follow-up in the first month were 1.6 times more likely to still be on treatment at twelve months.`),
      page('News', 'ambient-scribes-er-study', 'Emergency departments report shorter charting time with ambient AI scribes', 'Luis Ortega', '2026-12-02',
        `Three emergency departments that tested ambient AI scribes for eight weeks reported a median 31 percent cut in after-shift charting time. Physicians still edited about one note in five before signing.\n\nThe hospitals kept a human review step for all prescriptions.`),
      page('Explainer', 'number-needed-to-treat', 'What "number needed to treat" tells you', 'Priya Natarajan', '2026-10-12',
        `The number needed to treat (NNT) is how many people must receive a treatment for one extra person to benefit, compared with a control. An NNT of 20 means 20 people treated for one to be helped.\n\nIt is the inverse of the absolute risk reduction. Lower is better.`),
    ],
  },
  {
    id: 'ledger-and-lane', name: 'Ledger & Lane', kind: 'Market data and finance', domain: 'ledgerandlane.example', country: 'GB', gate: 'paywall',
    licence: 'L&L-AI-1.3: quote up to 60 words with a link; training licensed at the training price',
    prices: { live: 15, premium: 30, standard: 6, basic: 4 }, answer_mills: 50, policy: { search: true, answer: true, training: true },
    pages: [
      page('Research', 'sme-cross-border-fx-fees', 'Small exporters lose 2.8% to FX fees, survey of 600 firms finds', 'Harriet Cole', '2026-11-27',
        `A survey of 600 small exporters in the UK and India found an average 2.8 percent of each foreign payment lost to exchange spreads and bank fees. Firms that invoiced in the buyer's currency were paid 9 days sooner on average.\n\nLocal-currency checkout and prepaid balances cut both cost and delay for low-value cross-border sales.`),
      page('News', 'gilts-week-ahead', 'Gilt yields steady ahead of next week\'s inflation print', 'Omar Haddad', '2026-12-04',
        `Ten-year gilt yields held near 3.9 percent on Thursday as traders waited for November inflation data. Futures price a quarter-point cut by March at roughly even odds.`),
      page('Opinion', 'micropayments-for-machines', 'Micropayments failed for people. They will work for machines', 'Grace Mbeki', '2026-11-20',
        `Readers never wanted to approve a 2-cent charge for every article. Software agents do not mind: they carry a budget, follow rules and pay per request without fatigue.`),
    ],
  },
  {
    id: 'casa-lumen', name: 'Casa Lumen', kind: 'Property listings', domain: 'casalumen.example', country: 'ES', gate: 'open',
    licence: 'CL-AI-1.0: show listings with a link; no copying of photos',
    prices: { live: 6, premium: 18, standard: 4, basic: 2 }, answer_mills: 25, policy: { search: true, answer: true, training: false },
    pages: [
      page('Listing', 'gracia-2-bed-flat', '2-bed flat in Gràcia, Barcelona: €1,650 a month', 'Listings', '2026-12-04',
        `72 m², third floor with lift, balcony, renovated 2024. €1,650 a month plus one month's deposit; available from 1 January. Pets allowed.\n\nNearest metro: Fontana (L3), 4 minutes on foot.`),
      page('Dataset', 'barcelona-rent-index-q4', 'Barcelona rent index, Q4 2026', 'Casa Lumen Data', '2026-12-01',
        `Median asking rent across 9,400 listings: €21.80 per m² a month, up 4.1 percent on the year. Gràcia and Sant Martí rose fastest; Nou Barris was flat.`),
      page('Guide', 'renting-in-spain-as-a-foreigner', 'Renting in Spain as a foreigner: what landlords ask for', 'Casa Lumen', '2026-09-10',
        `Expect to show an NIE or passport, proof of income of about three times the rent, and sometimes a bank guarantee. Deposits are capped at two months for long-term homes.`),
    ],
  },
  {
    id: 'statute-weekly', name: 'Statute Weekly', kind: 'Legal database', domain: 'statuteweekly.example', country: 'DE', gate: 'paywall',
    licence: 'SW-AI-1.1: quote with citation; not legal advice; training licensed at the training price',
    prices: { live: 12, premium: 28, standard: 10, basic: 6 }, answer_mills: 45, policy: { search: true, answer: true, training: true },
    pages: [
      page('Case law', 'hamburg-crawler-licence-case', 'Hamburg regional court: paid crawler licences after an opt-out', 'Johanna Weber', '2026-12-03',
        `A regional court in Hamburg heard a dispute between a trade publisher and an AI search start-up over pages crawled after a machine-readable opt-out. A ruling is expected in February.\n\nBoth sides agreed that a published per-request price would have settled the question of consent.`),
      page('Research', 'ai-act-gpai-obligations', 'AI Act: what general-purpose model providers must document', 'Johanna Weber', '2026-11-25',
        `Providers of general-purpose AI models must keep technical documentation, publish a summary of training content and have a copyright policy that respects machine-readable opt-outs.`),
      page('Explainer', 'text-and-data-mining-optout', 'The text-and-data-mining opt-out, explained', 'Marc Dubois', '2026-10-30',
        `EU copyright law lets anyone mine lawfully accessed text unless the rights holder reserved that right in a machine-readable way. A reservation does not ban access; it means miners need a licence.`),
    ],
  },
  // Creators and media libraries: agents pay per video, short, photo or post. The body is the transcript or caption.
  {
    id: 'tiffin-tales-tv', name: 'Tiffin Tales TV', kind: 'Creator video channel', domain: 'tiffintales.example', country: 'IN', gate: 'open',
    licence: 'TTV-AI-1.0: summarise and quote the transcript with a link; no re-upload; clips under 10 s with credit',
    prices: { live: 6, premium: 20, standard: 4, basic: 2, video: 30, image: 8 }, answer_mills: 30, policy: { search: true, answer: true, training: false },
    pages: [
      page('Video', 'chettinad-chicken-one-pot', 'Chettinad chicken in one pot, start to finish (8:42)', 'Tiffin Tales', '2026-11-29',
        `Transcript summary: dry-roast 6 red chillies, 1 tsp fennel, 1 tsp cumin and 8 peppercorns, grind with grated coconut. Brown 2 onions, add 500 g chicken, the masala and 300 ml water; simmer 25 minutes.\n\nThe host's tip: add curry leaves at the end so they stay green. 1.2 million views; chapters at 0:40, 3:15 and 6:50.`,
        { type: 'video', duration: '8:42', format: '1080p', chapters: 3 }),
      page('Short', 'idli-batter-in-60-seconds', 'Idli batter ratio in 60 seconds', 'Tiffin Tales', '2026-12-03',
        `Transcript: four parts idli rice to one part urad dal, soak 6 hours, grind the dal fluffy first, ferment 10 hours somewhere warm.`,
        { type: 'video', duration: '0:58', format: '1080x1920 vertical' }),
      page('Photo', 'banana-leaf-meal-overhead', 'Overhead photo: full banana-leaf meal, 14 dishes labelled', 'Tiffin Tales', '2026-10-20',
        `Caption: a festival meal on banana leaf, clockwise from salt at the top left: pickle, kosambari, poriyal, avial, sambar rice, rasam, payasam. Each dish is labelled in the alt text.`,
        { type: 'image', resolution: '6000 x 4000', format: 'JPEG' }),
    ],
  },
  {
    id: 'northlight-stock', name: 'Northlight Stock', kind: 'Photo and video library', domain: 'northlightstock.example', country: 'NL', gate: 'login',
    licence: 'NLS-AI-2.0: describe and link; full-size download for model training only at the training price',
    prices: { live: 8, premium: 25, standard: 5, basic: 3, video: 40, image: 15 }, answer_mills: 25, policy: { search: true, answer: true, training: true },
    pages: [
      page('Photo', 'rotterdam-port-cranes-dusk', 'Container cranes at Rotterdam port, dusk', 'M. de Vries', '2026-11-12',
        `Caption: ship-to-shore cranes unloading a 24,000 TEU vessel at Maasvlakte II, shot at dusk. Model and property released. Keywords: logistics, shipping, port, containers.`,
        { type: 'image', resolution: '8256 x 5504', format: 'RAW + JPEG' }),
      page('Video', 'drone-tulip-fields-4k', 'Drone flyover of tulip fields, 4K, 30 s', 'Northlight Aerial', '2026-04-22',
        `Description: slow forward drone pass over red and yellow tulip rows near Lisse at golden hour; no people; licensed for commercial use.`,
        { type: 'video', duration: '0:30', format: '4K 60fps' }),
      page('Gallery', 'remote-work-diverse-teams', 'Gallery: remote teams on video calls (40 photos)', 'Northlight Studio', '2026-09-05',
        `40 photos of distributed teams on calls, home offices in five countries. All models released. Alt text and captions included for each image.`,
        { type: 'image', count: 40, resolution: 'up to 7000 x 4667' }),
    ],
  },
  {
    id: 'wanderlight', name: 'Wanderlight', kind: 'Travel creator (shorts, photos, posts)', domain: 'wanderlight.example', country: 'BR', gate: 'open',
    licence: 'WL-AI-1.0: quote posts and describe media with credit and a link; no training on faces',
    prices: { live: 5, premium: 12, standard: 3, basic: 2, video: 20, image: 6 }, answer_mills: 20, policy: { search: true, answer: true, training: false },
    pages: [
      page('Short', 'lencois-lagoons-rainy-season', 'Lençóis Maranhenses lagoons: when they are actually full (0:45)', 'Wanderlight', '2026-07-14',
        `Transcript: the lagoons fill from the rains between January and June and are fullest in July. Go from Barreirinhas; the 4x4 transfer takes 50 minutes. Bring sandals, not trainers.`,
        { type: 'video', duration: '0:45', format: '1080x1920 vertical' }),
      page('Post', 'budget-for-two-weeks-peru', 'Post: what two weeks in Peru cost us (itemised)', 'Wanderlight', '2026-11-02',
        `US$1,940 for two people over 14 days: flights inside Peru $410, hotels $620, Machu Picchu tickets and train $480, food $290, buses and taxis $140.`),
      page('Photo', 'salar-de-uyuni-mirror', 'Photo: Salar de Uyuni mirror at sunrise', 'Wanderlight', '2026-03-03',
        `Caption: the salt flat flooded to a few centimetres, sunrise reflection, two travellers for scale. Faces not identifiable.`,
        { type: 'image', resolution: '5472 x 3648', format: 'JPEG' }),
    ],
  },
  {
    id: 'circuit-review', name: 'Circuit Review', kind: 'Product reviews and lab tests', domain: 'circuitreview.example', country: 'SG', gate: 'open',
    licence: 'CR-AI-1.0: quote scores with a link; benchmark tables may not be redistributed',
    prices: { live: 5, premium: 9, standard: 4, basic: 3 }, answer_mills: 25, policy: { search: true, answer: true, training: false },
    pages: [
      page('Review', 'budget-phones-battery-2026', 'Five budget phones under US$250, tested for battery life', 'Wei Ling Tan', '2026-11-28',
        `On the same video loop the best phone lasted 19 h 40 min and the worst 11 h. Two models throttled hard after ten minutes of gaming.`),
      page('Research', 'wifi7-routers-lab', 'Lab test: Wi-Fi 7 routers deliver 38% more throughput through two walls', 'Arif Rahman', '2026-11-15',
        `Across six Wi-Fi 7 routers, median throughput through two interior walls was 38 percent higher than last year's Wi-Fi 6E models. Gains at short range were about 12 percent.`),
      page('Explainer', 'how-we-test-batteries', 'How we test battery life', 'Wei Ling Tan', '2026-09-02',
        `Every phone plays the same 1080p loop at 200 nits with Wi-Fi on, from full charge to shutdown. We repeat the test twice and publish the raw logs.`),
    ],
  },
];

// Default paid-path rules for a mock site: one rule per section it publishes, priced by that section's tier.
export const defaultRules = (site) => [...new Set(site.pages.map((a) => a.section))]
  .map((s) => ({ pattern: `/${SECTION_PATH[s] || 'pages'}/*`, tier: sectionTier[s] || 'standard', label: s, enabled: 1 }));

// Every mock page, keyed by "<domain><path>" so a full URL finds it.
export const MOCK_PAGES = MOCK_SITES.flatMap((s) => s.pages.map((a) => ({ ...a, site: s.id, path: pathFor(a), url: `https://${s.domain}${pathFor(a)}` })));
export const mockPageByUrl = Object.fromEntries(MOCK_PAGES.map((p) => [p.url, p]));

// "/research/*" matches "/research/x"; "/pricing" matches only itself; "/*" matches everything.
export function matchRule(rules, path) {
  const hits = rules.filter((r) => r.pattern.endsWith('*') ? path.startsWith(r.pattern.slice(0, -1)) : path === r.pattern);
  return hits.sort((a, b) => b.pattern.length - a.pattern.length)[0] || null; // most specific wins
}
