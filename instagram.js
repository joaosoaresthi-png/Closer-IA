const crypto = require('node:crypto');
const express = require('express');
const { instagramConnection } = require('./instagram-connection');

function mountInstagram(pipeline, profile, config, sales, panel) {
  const env = process.env;
  const port = Number(env.IG_WEBHOOK_PORT);
  const version = env.IG_GRAPH_VERSION;
  const phone = env.IG_WHATSAPP_NUMBER?.replace(/\D/g, '');
  const missing = [];
  if ((env.IG_PROFILE || 'default') !== profile) missing.push('IG_PROFILE');
  if (!/^v\d+\.\d+$/.test(version || '')) missing.push('IG_GRAPH_VERSION');
  if (!/^\d{8,15}$/.test(phone || '')) missing.push('IG_WHATSAPP_NUMBER');
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === Number(env.PORT || 3000)) missing.push('IG_WEBHOOK_PORT');
  if (!env.IG_APP_SECRET?.trim()) missing.push('IG_APP_SECRET');
  if (!env.IG_VERIFY_TOKEN?.trim()) missing.push('IG_VERIFY_TOKEN');
  const oauthMissing = [];
  if (!/^\d+$/.test(env.IG_APP_ID || '')) oauthMissing.push('IG_APP_ID');
  try {
    const url = new URL(env.IG_REDIRECT_URI);
    if (url.protocol !== 'https:' || url.pathname !== '/oauth/instagram/callback' || url.search || url.hash || url.username || url.password) throw Error();
  } catch { oauthMissing.push('IG_REDIRECT_URI'); }
  if (missing.length) {
    panel.get('/api/instagram/status', (_req, res) => res.json({
      configured: false, connected: false, missing: [...missing, ...oauthMissing]
    }));
    return false;
  }

  const router = express();
  const endpoint = '/webhook/instagram';
  const connection = instagramConnection(pipeline, env, Number(env.PORT || 3000));
  router.get('/oauth/instagram/callback', connection.complete);
  panel.post('/api/instagram/connect', connection.begin);
  panel.get('/api/instagram/status', (_req, res) => {
    const current = connection.current();
    res.json({ configured: connection.configured, connected: Boolean(current), username: current?.username || '', expires: current?.expires || null, missing: oauthMissing });
  });
  panel.get('/api/instagram/media', async (req, res) => {
    const after = req.query.after;
    if (after !== undefined && (typeof after !== 'string' || after.length > 1500)) return res.sendStatus(400);
    try { res.json(await connection.media(after)); }
    catch (error) { res.status(502).json({ error: error.message }); }
  });
  const conversations = new Map();
  const pending = new Map();
  const link = lead => 'https://wa.me/' + phone + '?text=' + encodeURIComponent('Olá! Vim do Instagram. CL-' + lead.bridge);
  const stop = /^(parar|sair|stop|cancelar|n[aã]o quero|n[aã]o tenho interesse)[.! ]*$/i;

  async function send(recipient, text) {
    const current = connection.current();
    if (!current) throw new Error('Conta do Instagram desconectada.');
    const response = await fetch('https://graph.instagram.com/' + version + '/' + current.id + '/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + current.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient, message: { text: text.slice(0, 950) } }),
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      const code = data?.error?.code;
      throw new Error('Meta HTTP ' + response.status + (Number.isInteger(code) ? ' (' + code + ')' : ''));
    }
    await response.body?.cancel();
  }

  async function handle(id, contact, event) {
    if (!pipeline.claim(id)) return;
    const previous = pending.get(contact) || Promise.resolve();
    const work = previous.then(event).catch(err => {
      pipeline.release(id);
      console.error('[Instagram]', err.message);
    });
    pending.set(contact, work);
    await work;
    if (pending.get(contact) === work) pending.delete(contact);
  }

  router.get(endpoint, (req, res) => {
    if (req.query['hub.mode'] !== 'subscribe' || req.query['hub.verify_token'] !== env.IG_VERIFY_TOKEN ||
        typeof req.query['hub.challenge'] !== 'string') return res.sendStatus(403);
    res.type('text').send(req.query['hub.challenge']);
  });

  router.post(endpoint, express.raw({ type: 'application/json', limit: '512kb' }), (req, res) => {
    const provided = req.get('x-hub-signature-256') || '';
    if (!Buffer.isBuffer(req.body) || !/^sha256=[a-f0-9]{64}$/.test(provided)) return res.sendStatus(401);
    const expected = crypto.createHmac('sha256', env.IG_APP_SECRET).update(req.body).digest();
    if (!crypto.timingSafeEqual(expected, Buffer.from(provided.slice(7), 'hex'))) return res.sendStatus(401);
    let body;
    try { body = JSON.parse(req.body); } catch { return res.sendStatus(400); }
    if (body?.object !== 'instagram' || !Array.isArray(body.entry)) return res.sendStatus(200);

    const account = connection.current()?.id;
    if (!account) return res.sendStatus(200);
    for (const entry of body.entry) {
      if (String(entry?.id) !== account) continue;
      for (const event of Array.isArray(entry.messaging) ? entry.messaging : []) {
        const msg = event?.message;
        const contact = event?.sender?.id;
        if (typeof msg?.mid !== 'string' || msg.is_echo || typeof msg.text !== 'string' ||
            typeof contact !== 'string' || contact === account || !/^\d+$/.test(contact)) continue;
        const timestamp = Number(event.timestamp);
        if (!Number.isFinite(timestamp) || Date.now() - timestamp > 24 * 60 * 60 * 1000) continue;
        void handle('dm:' + msg.mid, contact, async () => {
          const lead = pipeline.record('Instagram', contact, msg.text, 'Instagram Direct');
          if (stop.test(msg.text.trim())) pipeline.optOut(contact);
          if (!config().botActive || pipeline.optedOut(contact)) return;
          const state = pipeline.flowState(contact);
          const flow = state && pipeline.campaignsFor(state.media).find(item => item.keyword === state.keyword && item.enabled !== false);
          const explicitHandoff = /\b(whatsapp|zap)\b/i.test(msg.text);
          if (flow && ['first_dm', 'qualified_prompt'].includes(state.step)) {
            if (/^(n[aã]o|agora n[aã]o|dispenso|deixa pra l[aá])[.! ]*$/i.test(msg.text.trim())) {
              pipeline.setFlowState(contact, state.media, state.keyword, 'declined');
              return;
            }
            if (!explicitHandoff && state.step === 'first_dm' && flow.question) {
              await send({ id: contact }, flow.question);
              pipeline.setFlowState(contact, state.media, state.keyword, 'qualified_prompt');
              return;
            }
            if (explicitHandoff || state.step === 'qualified_prompt' || flow.handoff) {
              await send({ id: contact }, (flow.handoff || 'Vamos continuar pelo WhatsApp?') + '\n\n' + link(lead));
              pipeline.setFlowState(contact, state.media, state.keyword, 'handed_off');
              return;
            }
          }
          const input = [...(conversations.get(contact) || []), { role: 'user', content: msg.text }].slice(-9);
          const rules = sales.buildSystemPrompt(config()) +
            '\nVocê está no Instagram Direct. Quando a pessoa solicitar WhatsApp ou estiver pronta para continuar o atendimento, inclua exatamente este link: ' + link(lead) +
            '\nUse apenas este link para encaminhar ao WhatsApp. Deixe-o no final e escreva menos de 800 caracteres.';
          const reply = await sales.generateReply(rules, input);
          if (!config().botActive) return;
          const handoff = /\b(whatsapp|zap)\b/i.test(msg.text) || reply.includes(link(lead));
          const message = handoff ? reply.replaceAll(link(lead), '').trim().slice(0, 650) + '\n\n' + link(lead) : reply;
          await send({ id: contact }, message);
          conversations.set(contact, [...input, { role: 'assistant', content: message }]);
        });
      }

      for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
        const value = change?.value;
        const contact = value?.from?.id;
        const post = String(value?.media?.id || '');
        if (change?.field !== 'comments' || !/^\d+$/.test(post) ||
            typeof value?.id !== 'string' || typeof contact !== 'string' || contact === account ||
            !/^\d+$/.test(contact) || typeof value.text !== 'string') continue;
        const words = value.text.toLocaleLowerCase('pt-BR').split(/[^\p{L}\p{N}]+/u);
        const flow = pipeline.campaignsFor(post).find(item => item.enabled !== false && words.includes(item.keyword));
        if (!flow) continue;
        const { keyword } = flow;
        const published = Number(entry.time) * 1000;
        if (!Number.isFinite(published) || Date.now() - published > 7 * 24 * 60 * 60 * 1000) continue;
        void handle('comment:' + value.id, contact, async () => {
          const lead = pipeline.record('Instagram', contact, value.text, 'Instagram · publicação ' + post + ' · ' + keyword);
          if (!config().botActive || pipeline.optedOut(contact)) return;
          await send({ comment_id: value.id },
            flow.first || 'Oi! Vi seu comentário. Você quer que eu te mande mais detalhes por aqui?');
          pipeline.setFlowState(contact, post, keyword, 'first_dm');
        });
      }
    }
    res.sendStatus(200);
  });

  router.listen(port, '127.0.0.1', () => {
    console.log('[Instagram] Webhook local em 127.0.0.1:' + port + endpoint);
  }).on('error', error => console.error('[Instagram] Webhook:', error.code));
  return () => Boolean(connection.current());
}

module.exports = { mountInstagram };

