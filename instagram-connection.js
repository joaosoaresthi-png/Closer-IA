const crypto = require('node:crypto');

function instagramConnection(db, env, panelPort) {
  const attempts = new Map();
  const oauthSecret = env.IG_OAUTH_APP_SECRET || env.IG_APP_SECRET;
  const legacy = /^\d+$/.test(env.IG_ACCOUNT_ID || '') && env.IG_ACCESS_TOKEN
    ? { id: env.IG_ACCOUNT_ID, token: env.IG_ACCESS_TOKEN } : null;
  const key = crypto.createHash('sha256').update(env.IG_APP_SECRET).digest();
  let redirect;
  try { redirect = new URL(env.IG_REDIRECT_URI); } catch {}
  const configured = Boolean(/^\d+$/.test(env.IG_APP_ID || '') && redirect?.protocol === 'https:' &&
    redirect.pathname === '/oauth/instagram/callback' && !redirect.search && !redirect.hash && !redirect.username && !redirect.password);

  function current() {
    const saved = db.readSetting('instagram_connection');
    if (!saved) return legacy;
    try {
      const [iv, tag, data] = saved.split('.').map(value => Buffer.from(value, 'base64url'));
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      cipher.setAuthTag(tag);
      const account = JSON.parse(Buffer.concat([cipher.update(data), cipher.final()]));
      return account.expires > Date.now() ? account : null;
    } catch { return null; }
  }

  async function request(url, options) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result || result.error) throw new Error('A Meta retornou HTTP ' + response.status + '.');
    return result;
  }

  function graph(endpoint, token, params, method = 'GET') {
    const url = new URL('https://graph.instagram.com/' + env.IG_GRAPH_VERSION + '/' + endpoint);
    url.search = new URLSearchParams(params).toString();
    return request(url, { method, headers: { Authorization: 'Bearer ' + token } });
  }

  function begin(_req, res) {
    if (!configured) return res.status(409).json({ error: 'Configure IG_APP_ID e IG_REDIRECT_URI.' });
    const now = Date.now();
    for (const [state, until] of attempts) if (until < now) attempts.delete(state);
    if (attempts.size >= 20) return res.status(429).json({ error: 'Aguarde antes de iniciar outra conexão.' });
    const state = crypto.randomBytes(32).toString('hex');
    attempts.set(state, now + 600000);
    const url = new URL('https://www.instagram.com/oauth/authorize');
    url.search = new URLSearchParams({
      client_id: env.IG_APP_ID, redirect_uri: redirect.href, response_type: 'code', state, enable_fb_login: '0',
      scope: 'instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments'
    }).toString();
    res.json({ url: url.href });
  }

  async function complete(req, res) {
    const { state, code } = req.query;
    const until = attempts.get(state);
    attempts.delete(state);
    res.set('Referrer-Policy', 'no-referrer');
    if (!configured || !until || until < Date.now()) return res.sendStatus(403);
    const back = 'http://localhost:' + panelPort + '/operacao.html?instagram=';
    if (typeof code !== 'string' || !code) return res.redirect(back + 'cancelado#marketing');
    try {
      const body = new FormData();
      for (const [name, value] of Object.entries({ client_id: env.IG_APP_ID, client_secret: oauthSecret,
        redirect_uri: redirect.href, grant_type: 'authorization_code', code })) body.append(name, value);
      const short = await request('https://api.instagram.com/oauth/access_token', { method: 'POST', body });
      const shortToken = short.access_token || short.data?.[0]?.access_token;
      if (typeof shortToken !== 'string') throw new Error('A Meta não retornou o token inicial.');
      const exchange = new URL('https://graph.instagram.com/access_token');
      exchange.search = new URLSearchParams({ grant_type: 'ig_exchange_token',
        client_secret: oauthSecret, access_token: shortToken }).toString();
      const long = await request(exchange);
      if (typeof long.access_token !== 'string' || !Number.isFinite(long.expires_in) || long.expires_in <= 0) {
        throw new Error('A Meta não retornou um token válido.');
      }
      const identity = await graph('me', long.access_token, { fields: 'user_id,username' });
      const id = String(identity.user_id || identity.id || '');
      if (!/^\d+$/.test(id) || typeof identity.username !== 'string') throw new Error('Conta profissional não identificada.');
      const bound = db.readSetting('instagram_account_id') || legacy?.id;
      if (bound && bound !== id) throw new Error('Use outro perfil para conectar uma conta diferente.');
      const subscribed = await graph(id + '/subscribed_apps', long.access_token, { subscribed_fields: 'messages,comments' }, 'POST');
      if (!subscribed.success) throw new Error('A Meta não confirmou a inscrição no webhook.');
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(JSON.stringify({ id, username: identity.username,
        token: long.access_token, expires: Date.now() + long.expires_in * 1000 })), cipher.final()]);
      db.writeSetting('instagram_account_id', id);
      db.writeSetting('instagram_connection', [iv, cipher.getAuthTag(), data].map(value => value.toString('base64url')).join('.'));
      res.redirect(back + 'conectado#marketing');
    } catch (error) {
      console.error('[Conexão Instagram]', error.message);
      res.redirect(back + 'falha#marketing');
    }
  }

  async function media(after) {
    const account = current();
    if (!account) throw new Error('Conecte sua conta do Instagram primeiro.');
    const list = await graph(account.id + '/media', account.token, {
      fields: 'id,caption,permalink,media_type,media_product_type', limit: '50', ...(after ? {after} : {})
    });
    return { items: (list.data || []).filter(x => /^\d+$/.test(x.id)), after: list.paging?.next ? list.paging?.cursors?.after : null };
  }

  return { configured, current, begin, complete, media };
}
module.exports = { instagramConnection };

