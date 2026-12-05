# Setlq Crawl

Pay-per-crawl for AI agents, billed with Stripe.

Publishers put Setlq in front of their site. AI agents pay from prepaid Stripe credits:

| What the agent gets | Price |
|---|---|
| An AI-ready page (clean, structured text) | $0.004 |
| A cited answer drawn from the site | $0.02 |
| Publisher's share of every read | 85% |

Bots without credits get an HTTP `402 Payment Required` with a link to top up. Claude reads each page once and assigns it a price tier.

Built for the Stripe × The Product Folks **"Make it Count"** buildathon, Chennai, 5 Dec 2026 (Micro-Transactions track).

## Design: Chrome Dark & Light

The chosen visual direction: monochrome chrome, 3D renders, glass panels, live counters.

```
designs/
  chrome-dark/     9 screens, dark theme
  chrome-light/    9 screens, light theme
  renders/         3D renders used by the screens (WebP)
  canvas.json      where each screen sits on the design canvas
blender/
  chrome_light.py  Blender Cycles script for the chrome renders
```

Each theme has the same nine screens:

| Screen | File |
|---|---|
| Immersive landing (hero, live meter, how it works, pricing) | `*Landing.dc.html` |
| Publisher sign-up and connect | `*Onboarding.dc.html` |
| Publisher overview, live reads and earnings | `*Dashboard.dc.html` |
| Page and AI pricing tiers | `*Pricing.dc.html` |
| Agent console and credit top-up | `*Agent.dc.html` |
| Mobile: sign up, earnings, wallet, top-up success | `*Mobile*.dc.html` |

The `.dc.html` files are design-canvas artboards (HTML plus a small logic class). Images in them point at the canvas's hosted copies (`/_blob/<id>`); the same images are in `designs/renders/`:

| Render | Canvas image id |
|---|---|
| `chrome-hero.webp` | `0c664eec56deeec14a2c99eb41b5eaf9` |
| `chrome-cube.webp` | `622c999263b6bea7fd9320183a123cd9` |
| `chrome-petals.webp` | `53568b047c6b88cc0f7e3b402dd5bcb6` |
| `chrome-dark-knot.webp` | `e8de4e1ab338e9c0dd83ab62e56f26fd` |
| `chrome-light-valley.webp` | `78447cf730e72da27b41f69bd34d6144` |
| `chrome-light-cube.webp` | `1d58beded8fada2c2c4904b38080a6ba` |
| `chrome-light-knot.webp` | `c5b7a16eace4218ade1924b56450a838` |

### Re-rendering the chrome scenes

Needs Blender 4.x or newer; a GPU (OptiX or CUDA) is used when present.

```sh
blender -b --factory-startup --python blender/chrome_light.py -- out valley        # light studio
blender -b --factory-startup --python blender/chrome_light.py -- out knot 1920 1080 dark
```

Scenes: `valley`, `cube`, `knot`. Convert to WebP with `ffmpeg -i in.png -c:v libwebp -quality 86 out.webp`.

## Stack

Node + Express, SQLite, the Stripe SDK (Sandbox), the Claude API, and a plain HTML dashboard.

## Secrets

Copy `.env.example` to `.env` and fill in **Sandbox** keys. `.env` is git-ignored and must never be committed. Only `pk_test_` keys may reach browser code; `sk_test_` and `whsec_` stay on the server.
