// Setlq connector for Node / Express. People browse as usual; AI agents pay per request.
//   import { setlq } from './setlq-express.js';
//   app.use(setlq({ siteId: process.env.SETLQ_SITE_ID, siteKey: process.env.SETLQ_SITE_KEY }));
// Keep SETLQ_SITE_KEY on the server only. Paths and prices are set in your Setlq site console.
const AI_BOTS = /GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-User|Claude-SearchBot|anthropic-ai|PerplexityBot|Perplexity-User|CCBot|Bytespider|Amazonbot|Google-Extended|Applebot-Extended|meta-externalagent|cohere-ai|Diffbot|YouBot/i;

export function setlq({ siteId, siteKey, gate = 'https://setlq.example/v1/gate', failOpen = false }) {
  return async function setlqConnector(req, res, next) {
    // Lets the site console check the connector is installed.
    if (req.path === '/.well-known/setlq-connector') return res.json({ site_id: siteId, connector: 'express' });
    const ua = req.get('user-agent') || '';
    const agentKey = req.get('setlq-key') || (req.get('authorization') || '').match(/^Bearer\s+(stq_\S+)/i)?.[1];
    if (!agentKey && !AI_BOTS.test(ua)) return next(); // a person: nothing to do
    try {
      const r = await fetch(gate, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${siteKey}` },
        body: JSON.stringify({ url: `${req.protocol}://${req.get('host')}${req.originalUrl}`, agent_key: agentKey, user_agent: ua, purpose: req.get('setlq-purpose') || 'search', connector: 'express' }),
        signal: AbortSignal.timeout(3000),
      });
      const d = await r.json();
      if (d.decision === 'allow' || d.decision === 'free') { res.set(d.headers || {}); return next(); } // paid (with a receipt) or not priced
      return res.status(d.status || 402).set(d.headers || {}).json(d.body || d);
    } catch (e) {
      return failOpen ? next() : res.status(503).json({ error: 'setlq_unavailable', message: 'Payment check failed; try again shortly.' });
    }
  };
}
