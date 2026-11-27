const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');
const path = require('node:path');

function openPipeline(directory) {
  const db = new DatabaseSync(path.join(directory, 'pipeline.sqlite'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec("CREATE TABLE IF NOT EXISTS leads (id INTEGER PRIMARY KEY, channel TEXT NOT NULL, contact TEXT NOT NULL, source TEXT NOT NULL, last_message TEXT NOT NULL, stage TEXT NOT NULL DEFAULT 'Novo', bridge TEXT UNIQUE, updated_at INTEGER NOT NULL, UNIQUE(channel, contact)); CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL REFERENCES leads(id), reference TEXT NOT NULL UNIQUE, amount INTEGER NOT NULL, refunded INTEGER NOT NULL DEFAULT 0, rate INTEGER NOT NULL, paid_at TEXT NOT NULL, eligible INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS workspace_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS instagram_opt_out (contact TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS campaigns (media TEXT NOT NULL, keyword TEXT NOT NULL, PRIMARY KEY(media,keyword)); CREATE TABLE IF NOT EXISTS instagram_events (id TEXT PRIMARY KEY);");
  if (!db.prepare('PRAGMA table_info(campaigns)').all().some(col => col.name === 'flow')) {
    db.exec("ALTER TABLE campaigns ADD COLUMN flow TEXT NOT NULL DEFAULT '{}'");
  }
  db.exec("CREATE TABLE IF NOT EXISTS instagram_flow (contact TEXT PRIMARY KEY, media TEXT NOT NULL, keyword TEXT NOT NULL, step TEXT NOT NULL);");
  const ingest = db.prepare('INSERT INTO leads(channel,contact,source,last_message,bridge,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(channel,contact) DO UPDATE SET last_message=excluded.last_message,updated_at=excluded.updated_at RETURNING *');
  const bridgeLead = db.prepare("SELECT source, id FROM leads WHERE bridge=? AND channel='Instagram'");
  const mark = db.prepare('INSERT OR IGNORE INTO instagram_events(id) VALUES(?)');
  const order = db.prepare('INSERT INTO orders(lead_id,reference,amount,rate,paid_at,eligible) VALUES(?,?,?,?,?,?)');
  const refund = db.prepare('UPDATE orders SET refunded=? WHERE id=? AND amount>=?');
  const stage = db.prepare("UPDATE leads SET stage=? WHERE id=?");
  const stages = ['Novo', 'Qualificado', 'Proposta', 'Aguardando pagamento', 'Perdido'];
  function record(channel, contact, message, source) {
    const token = channel === 'Instagram' ? randomBytes(8).toString('hex') : null;
    return ingest.get(channel, contact, source, message.slice(0, 1500), token, Date.now());
  }
  return {
    record,
    readSetting(key) { return db.prepare('SELECT value FROM workspace_settings WHERE key=?').get(key)?.value; },
    writeSetting(key, value) { db.prepare('INSERT INTO workspace_settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value); },
    flowState(contact) { return db.prepare('SELECT * FROM instagram_flow WHERE contact=?').get(contact); },
    setFlowState(contact, media, keyword, step) { db.prepare('INSERT INTO instagram_flow VALUES(?,?,?,?) ON CONFLICT(contact) DO UPDATE SET media=excluded.media,keyword=excluded.keyword,step=excluded.step').run(contact, media, keyword, step); },
    optOut(contact) { db.prepare('INSERT OR IGNORE INTO instagram_opt_out(contact) VALUES(?)').run(contact); },
    optedOut(contact) { return Boolean(db.prepare('SELECT 1 FROM instagram_opt_out WHERE contact=?').get(contact)); },
    campaignsFor(media) { return db.prepare('SELECT keyword, flow FROM campaigns WHERE media=? ORDER BY keyword').all(media).map(row => ({ keyword: row.keyword, ...JSON.parse(row.flow) })); },
    recordWhatsApp(contact, message) {
      const token = message.match(/\bCL-([0-9a-f]{16})\b/i)?.[1];
      const linked = token && bridgeLead.get(token.toLowerCase());
      const lead = record('WhatsApp', contact, message, linked ? linked.source + ' → WhatsApp #' + linked.id : 'WhatsApp direto');
      if (linked && lead.source === 'WhatsApp direto') {
        db.prepare('UPDATE leads SET source=? WHERE id=?').run(linked.source + ' → WhatsApp #' + linked.id, lead.id);
      }
    },
    claim(id) { return mark.run(id).changes === 1; },
    release(id) { db.prepare('DELETE FROM instagram_events WHERE id=?').run(id); },
    specialistContext(area, month) {
      const byStage = db.prepare("SELECT CASE WHEN EXISTS (SELECT 1 FROM orders o WHERE o.lead_id=l.id AND o.amount>o.refunded) THEN 'Pago' ELSE stage END AS etapa, COUNT(*) AS leads FROM leads l GROUP BY etapa").all();
      if (area === 'comercial') return { situacaoAtual: byStage };
      if (area === 'marketing') return {
        briefing: db.prepare("SELECT value FROM workspace_settings WHERE key='brand_brief'").get()?.value || '',
        campanhas: db.prepare('SELECT media, keyword FROM campaigns ORDER BY media LIMIT 30').all(),
        leadsPorOrigem: db.prepare('SELECT source AS origem, COUNT(*) AS leads FROM leads GROUP BY source ORDER BY leads DESC LIMIT 20').all()
      };
      const rows = db.prepare('SELECT amount, refunded, eligible, rate, source FROM orders JOIN leads ON leads.id=orders.lead_id WHERE substr(paid_at,1,7)=?').all(month);
      const totals = { pedidos: rows.length, recebido: 0, estornado: 0, liquido: 0, baseElegivel: 0, comissao: 0, ticketMedioLiquido: 0 };
      const bySource = new Map();
      for (const row of rows) {
        const net = row.amount - row.refunded;
        totals.recebido += row.amount;
        totals.estornado += row.refunded;
        totals.liquido += net;
        if (row.eligible) {
          totals.baseElegivel += net;
          totals.comissao += Math.round(net * row.rate / 10000);
        }
        bySource.set(row.source, (bySource.get(row.source) || 0) + net);
      }
      if (rows.length) totals.ticketMedioLiquido = Math.round(totals.liquido / rows.length);
      return { competencia: month, ...totals, liquidoPorOrigem: [...bySource].sort((a,b) => b[1] - a[1]).slice(0, 20) };
    },
    mount(app, instagramReady) {
      app.post('/api/pipeline/briefing', (req, res) => {
        const value = req.body?.briefing;
        if (typeof value !== 'string' || value.length > 4000) return res.sendStatus(400);
        db.prepare("INSERT INTO workspace_settings (key, value) VALUES ('brand_brief', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(value.trim());
        res.sendStatus(204);
      });
      app.get('/api/pipeline', (_req, res) => {
        const leads = db.prepare("SELECT l.*, CASE WHEN EXISTS (SELECT 1 FROM orders o WHERE o.lead_id=l.id AND o.amount>o.refunded) THEN 'Pago' ELSE l.stage END AS display_stage FROM leads l ORDER BY l.updated_at DESC").all();
        const orders = db.prepare('SELECT orders.*, leads.source FROM orders JOIN leads ON leads.id=orders.lead_id ORDER BY paid_at DESC,id DESC').all();
        const counts = db.prepare('SELECT media, keyword, SUM(step = ?) AS handedOff, COUNT(*) AS started FROM instagram_flow GROUP BY media, keyword').all('handed_off');
        const metrics = new Map(counts.map(row => [row.media + ':' + row.keyword, { started: row.started, handedOff: row.handedOff }]));
        const campaigns = db.prepare('SELECT * FROM campaigns ORDER BY media, keyword').all().map(({media, keyword, flow}) => ({
          media, keyword, ...JSON.parse(flow), metrics: metrics.get(media + ':' + keyword) || { started: 0, handedOff: 0 }
        }));
        const briefing = db.prepare("SELECT value FROM workspace_settings WHERE key='brand_brief'").get()?.value || '';
        res.json({ leads, orders, stages, instagramReady: typeof instagramReady === 'function' ? instagramReady() : instagramReady, campaigns, briefing });
      });
      app.post('/api/pipeline/campaigns', (req, res) => {
        const { media, keyword, remove = false, first = '', question = '', handoff = '', enabled = true } = req.body || {};
        if (typeof media !== 'string' || !/^\d{1,30}$/.test(media) || typeof keyword !== 'string' ||
            !/^[\p{L}\p{N}]{1,40}$/u.test(keyword.trim()) || typeof remove !== 'boolean' || typeof enabled !== 'boolean' ||
            [first, question, handoff].some(value => typeof value !== 'string' || value.length > 650)) return res.sendStatus(400);
        const term = keyword.trim().toLocaleLowerCase('pt-BR');
        if (remove) db.prepare('DELETE FROM campaigns WHERE media=? AND keyword=?').run(media, term);
        else db.prepare('INSERT INTO campaigns(media,keyword,flow) VALUES(?,?,?) ON CONFLICT(media,keyword) DO UPDATE SET flow=excluded.flow')
          .run(media, term, JSON.stringify({ first: first.trim(), question: question.trim(), handoff: handoff.trim(), enabled }));
        res.sendStatus(204);
      });
      app.post('/api/pipeline/leads', (req, res) => {
        const { id, status } = req.body || {};
        if (!Number.isSafeInteger(id) || !stages.includes(status)) return res.sendStatus(400);
        if (!stage.run(status, id).changes) return res.sendStatus(404);
        res.sendStatus(204);
      });
      app.post('/api/pipeline/orders', (req, res) => {
        const { lead, reference, amount, rate, paidAt, eligible } = req.body || {};
        if (!Number.isSafeInteger(lead) || typeof reference !== 'string' ||
            !reference.trim() || reference.length > 120 || !Number.isSafeInteger(amount) ||
            amount < 1 || amount > 10000000000 || !Number.isInteger(rate) || rate < 0 || rate > 10000 ||
            typeof eligible !== 'boolean' || typeof paidAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(paidAt) ||
            !Number.isFinite(Date.parse(paidAt)) || new Date(paidAt).toISOString().slice(0, 10) !== paidAt) return res.sendStatus(400);
        if (!db.prepare('SELECT id FROM leads WHERE id=?').get(lead)) return res.sendStatus(404);
        if (db.prepare('SELECT id FROM orders WHERE reference=?').get(reference.trim())) {
          return res.status(409).json({ error: 'Já existe um pedido com essa referência.' });
        }
        order.run(lead, reference.trim(), amount, rate, paidAt, Number(eligible));
        res.sendStatus(204);
      });
      app.post('/api/pipeline/refund', (req, res) => {
        const { id, amount } = req.body || {};
        if (!Number.isSafeInteger(id) || !Number.isSafeInteger(amount) || amount < 0 ||
            !refund.run(amount, id, amount).changes) return res.sendStatus(400);
        res.sendStatus(204);
      });
    }
  };
}

module.exports = { openPipeline };

