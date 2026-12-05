// Setlq connector as a Cloudflare Worker in front of any site (WordPress, Shopify, static, anything).
// Set SETLQ_SITE_ID and SETLQ_SITE_KEY (secret) in the Worker settings, then route your domain through it.
const AI_BOTS = /GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-User|Claude-SearchBot|anthropic-ai|PerplexityBot|Perplexity-User|CCBot|Bytespider|Amazonbot|Google-Extended|Applebot-Extended|meta-externalagent|cohere-ai|Diffbot|YouBot/i;
const GATE = 'https://setlq.example/v1/gate';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/.well-known/setlq-connector') return Response.json({ site_id: env.SETLQ_SITE_ID, connector: 'worker' });
    const ua = request.headers.get('user-agent') || '';
    const agentKey = request.headers.get('setlq-key') || (request.headers.get('authorization') || '').match(/^Bearer\s+(stq_\S+)/i)?.[1];
    if (!agentKey && !AI_BOTS.test(ua)) return fetch(request); // a person: pass through

    const r = await fetch(GATE, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.SETLQ_SITE_KEY}` },
      body: JSON.stringify({ url: request.url, agent_key: agentKey, user_agent: ua, purpose: request.headers.get('setlq-purpose') || 'search', connector: 'worker' }),
    });
    const d = await r.json();
    if (d.decision === 'allow' || d.decision === 'free') {
      const page = await fetch(request);
      const out = new Response(page.body, page);
      for (const [k, v] of Object.entries(d.headers || {})) out.headers.set(k, v); // Setlq-Charged, Setlq-Receipt
      return out;
    }
    return Response.json(d.body || d, { status: d.status || 402, headers: d.headers || {} });
  },
};
