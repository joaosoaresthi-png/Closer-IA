require('dotenv').config({ path: require('node:path').join(__dirname, '.env') });
const { buildSystemPrompt, generateReply, transcribeAudio } = require('./sales-agent');
const express = require('express');
const { openPipeline } = require('./pipeline');
const { mountSpecialists } = require('./specialists');
const { mountInstagram } = require('./instagram');
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const qrcodeTerminal = require('qrcode-terminal');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage
} = require('@whiskeysockets/baileys');

const app = express();
app.use((req, res, next) => {
  const host = req.get('host') || '';
  const origin = req.get('origin');
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ||
      (origin && origin !== 'http://' + host)) return res.sendStatus(403);
  next();
});
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const profile = process.env.CLOSER_PROFILE || 'default';
if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(profile)) throw new Error('CLOSER_PROFILE inválido');
const dataDirectory = profile === 'default' ? __dirname : path.join(__dirname, 'profiles', profile);
fs.mkdirSync(dataDirectory, { recursive: true });
const CONFIG_PATH = path.join(dataDirectory, 'config.json');
const AUTH_PATH = path.join(dataDirectory, 'auth_info');

const DEFAULT_CONFIG = {
  botActive: true,
  sellerName: 'João Soares',
  businessName: 'Mentoria IA na Prática (@soares.vende)',
  location: 'São José dos Pinhais - PR (Atendimento Online para todo o Brasil via Google Meet)',
  businessHours: 'Segunda a Sábado, das 08h às 21h',
  toneOfVoice: 'Direto, parceiro, confiante e zero corporativo. Usa expressões naturais como "Fala, tudo certo?", "Show", "Bora pra cima", "Na prática". Nunca usa "Prezado", "Agradeço o contato" ou emojis exagerados. Faz uma pergunta por vez para conduzir o lead.',
  productDetails: 'Mentoria individual de 1 hora ao vivo no Google Meet onde abro a tela e ensino do zero a criar sites e sistemas personalizados para comércios locais usando IA, mesmo sem saber programar. Entrego: 1) Ferramentas e prompts exatos de criação; 2) Como precificar entre R$ 500 e R$ 1.000+; 3) Roteiro de prospecção e fechamento no WhatsApp. Eu mesmo fecho contratos de R$ 750+ aplicando exatamente isso no dia a dia.',
  anchorPrice: 'R$ 497,00',
  pixPrice: 'R$ 247,00',
  closingBonus: '7 dias de suporte direto no WhatsApp',
  pixKey: 'seuemail@pix.com.br',
  pixOwner: 'João Victor Soares de Oliveira — Nubank',
  pixTriggers: ['quero fechar', 'manda o pix', 'pode mandar', 'como pago', 'bora começar', 'quero entrar', 'fechou', 'aceito'],
  adminAlertNumber: '5541998340497',
  debounceSeconds: 8,
  typingDelay: 2,
  splitBubbles: true,
  transcribeAudio: true,
  humanHandover: true,
  objections: [
    {
      trigger: 'Não sei programar / Sou totalmente iniciante',
      response: 'Pode ficar tranquilo! Você não precisa ser programador nem escrever código na mão. Na mentoria eu abro a tela e te mostro as ferramentas de IA que estruturam o site e o sistema pra você em poucas horas. O foco é saber o que montar e como vender.'
    },
    {
      trigger: 'Está caro / Sem dinheiro agora',
      response: 'Entendo totalmente. Mas pensa na conta: eu fecho projetos simples por R$ 750 ou mais. Na primeira venda que você fizer aplicando o passo a passo, você já paga a mentoria 3x e bota lucro no bolso. Consigo segurar esse valor promocional até amanhã pra você não perder a vaga, faz sentido?'
    },
    {
      trigger: 'Vou pensar / Te aviso depois',
      response: 'Tranquilo! Só pra eu te ajudar de verdade: qual é a sua maior dúvida hoje entre conseguir montar a solução com IA ou conseguir abordar os clientes pra vender?'
    }
  ]
};

const businessDefaults = profile === 'default' ? DEFAULT_CONFIG : {
  ...DEFAULT_CONFIG,
  botActive: false,
  businessName: '', sellerName: '', location: '', businessHours: '',
  productDetails: '', anchorPrice: '', pixPrice: '', closingBonus: '',
  pixKey: '', pixOwner: '', adminAlertNumber: '', objections: [],
  toneOfVoice: 'Natural, cordial e direto, em português do Brasil.'
};

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(businessDefaults, null, 2));
    return businessDefaults;
  }
  try {
    return { ...businessDefaults, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
  } catch (err) {
    return businessDefaults;
  }
}

function saveConfig(newConfig) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(newConfig, null, 2));
}

let config = loadConfig();
const pipeline = openPipeline(dataDirectory);
const instagramConfigured = mountInstagram(pipeline, profile, () => config, { buildSystemPrompt, generateReply }, app);
pipeline.mount(app, instagramConfigured);
mountSpecialists(app, pipeline, () => config, generateReply);
let sock = null;
let connectionStatus = 'disconnected';
let currentQR = null;

const messageBuffers = new Map();
const chatHistories = new Map();
const pendingReplies = new Map();
const humanPausedUntil = new Map();
const botSentIds = new Set();
const lastAlertSent = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendHumanizedMessages(jid, fullText, combinedUserText) {
  if (!sock || connectionStatus !== 'connected') return;

  const bubbles = config.splitBubbles
    ? fullText.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean)
    : [fullText];

  for (const bubble of bubbles) {
    if (!config.botActive || Date.now() < (humanPausedUntil.get(jid) || 0)) return;
    await sock.presenceSubscribe(jid);
    await sock.sendPresenceUpdate('composing', jid);

    const delayMs = Math.min(Math.max(config.typingDelay * 1000, 1000), 6000);
    await sleep(delayMs);

    if (!config.botActive || Date.now() < (humanPausedUntil.get(jid) || 0)) return;
    const sentMsg = await sock.sendMessage(jid, { text: bubble });
    if (sentMsg?.key?.id) {
      botSentIds.add(sentMsg.key.id);
      setTimeout(() => botSentIds.delete(sentMsg.key.id), 60000);
    }

    await sock.sendPresenceUpdate('paused', jid);
    await sleep(400);
  }

  const isPixMoment = config.pixKey?.trim() && fullText.includes(config.pixKey.trim());

  if (isPixMoment && config.adminAlertNumber) {
    const lastAlert = lastAlertSent.get(jid) || 0;
    if (Date.now() - lastAlert > 30 * 60 * 1000) {
      lastAlertSent.set(jid, Date.now());
      const cleanAdmin = config.adminAlertNumber.replace(/\D/g, '');
      const adminJid = `${cleanAdmin}@s.whatsapp.net`;
      const leadNumber = jid.split('@')[0];

      const alertMsg = await sock.sendMessage(adminJid, {
        text: `🔥 *LEAD QUENTE NO PIX!*\n\n*Contato:* +${leadNumber}\n*Mensagem:* "${combinedUserText}"\n\nO agente já enviou sua chave Pix (${config.pixPrice}). Fique atento ao comprovante!`
      });
      if (alertMsg?.key?.id) {
        botSentIds.add(alertMsg.key.id);
      }
    }
  }
}

function enqueueIncomingMessage(jid, text, audioPart) {
  if (!messageBuffers.has(jid)) {
    messageBuffers.set(jid, { texts: [], audioParts: [], timer: null });
  }

  const entry = messageBuffers.get(jid);
  if (text) entry.texts.push(text);
  if (audioPart) entry.audioParts.push(audioPart);

  if (entry.timer) clearTimeout(entry.timer);

  entry.timer = setTimeout(async () => {
    messageBuffers.delete(jid);

    if (!config.botActive) return;

    const combinedText = entry.texts.join('\n').trim();
    const message = [combinedText, ...entry.audioParts].filter(Boolean).join('\n');
    if (!message) return;

    const previous = pendingReplies.get(jid) || Promise.resolve();
    const turn = previous.then(async () => {
      const canReply = () => config.botActive && Date.now() >= (humanPausedUntil.get(jid) || 0);
      if (!canReply()) return;
      const history = chatHistories.get(jid) || [];
      const input = [...history, { role: 'user', content: message }].slice(-19);
      const reply = await generateReply(buildSystemPrompt(config), input);
      if (!canReply() || connectionStatus !== 'connected') return;
      await sendHumanizedMessages(jid, reply, message);
      chatHistories.set(jid, [...input, { role: 'assistant', content: reply }]);
    }).catch((err) => console.error('[Atendimento]', err.message));
    pendingReplies.set(jid, turn);
    await turn;
    if (pendingReplies.get(jid) === turn) pendingReplies.delete(jid);
  }, config.debounceSeconds * 1000);
}

async function connectWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_PATH);
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    logger: pino({ level: 'silent' }),
    auth: state,
    printQRInTerminal: false,
    browser: ['Closer AI', 'Chrome', '1.0.0']
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      currentQR = qr;
      connectionStatus = 'qr';
      console.log('\n[WhatsApp] Escaneie o QR Code abaixo ou no painel http://localhost:3000\n');
      qrcodeTerminal.generate(qr, { small: true });
    }

    if (connection === 'close') {
      currentQR = null;
      connectionStatus = 'disconnected';
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      console.log('[WhatsApp] Conexão fechada. Reconectando:', shouldReconnect);
      if (shouldReconnect) {
        setTimeout(connectWhatsApp, 3000);
      } else {
        fs.rmSync(AUTH_PATH, { recursive: true, force: true });
        setTimeout(connectWhatsApp, 2000);
      }
    } else if (connection === 'open') {
      currentQR = null;
      connectionStatus = 'connected';
      console.log('\n✅ [WhatsApp] Conectado e pronto para vender!\n');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      if (!msg.message) continue;
      const jid = msg.key.remoteJid;
      if (!jid || jid.endsWith('@g.us') || jid === 'status@broadcast' || jid.endsWith('@newsletter')) {
        continue;
      }

      const text =
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        '';
      const hasAudio = Boolean(msg.message.audioMessage);

      if (msg.key.fromMe) {
        if ((text || hasAudio) && !botSentIds.has(msg.key.id) && config.humanHandover) {
          console.log(`[Handover] Você assumiu manualmente o chat com ${jid.split('@')[0]}. IA pausada por 2h.`);
          humanPausedUntil.set(jid, Date.now() + 2 * 60 * 60 * 1000);
        }
        continue;
      }

      let audioPart = null;
      if (hasAudio && config.transcribeAudio) {
        try {
          const buffer = await downloadMediaMessage(
            msg,
            'buffer',
            {},
            { logger: pino({ level: 'silent' }) }
          );
          audioPart = await transcribeAudio(buffer);
        } catch (err) {
          console.error('[Erro ao processar áudio]:', err.message);
        }
      }

      if (text || audioPart) {
        try {
          pipeline.recordWhatsApp(jid.split('@')[0], text || audioPart);
        } catch (err) {
          console.error('[CRM]', err.message);
        }
        enqueueIncomingMessage(jid, text, audioPart);
      }
    }
  });
}

app.get('/api/config', (req, res) => {
  res.json(config);
});

app.post('/api/config', (req, res) => {
  config = { ...config, ...req.body };
  saveConfig(config);
  console.log('[Painel] Configurações atualizadas em tempo real!');
  res.json({ ok: true, config });
});

app.post('/api/simulate', async (req, res) => {
  const input = req.body?.input;
  if (!Array.isArray(input) || input.length === 0 || input.length > 19 ||
      input.at(-1)?.role !== 'user' ||
      !input.every((item, index) => item && item.role === (index % 2 ? 'assistant' : 'user') &&
        typeof item.content === 'string' && item.content.trim() && item.content.length <= 4000)) {
    return res.status(400).json({ error: 'Conversa de teste inválida.' });
  }
  try {
    const reply = await generateReply(buildSystemPrompt(config), input);
    res.json({ reply, splitBubbles: config.splitBubbles });
  } catch (err) {
    console.error('[Simulador]', err.message);
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/status', (req, res) => {
  res.json({
    status: connectionStatus,
    qr: currentQR,
    botActive: config.botActive
  });
});

app.post('/api/logout', async (req, res) => {
  try {
    if (sock) await sock.logout();
  } catch (e) {}
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(Number(PORT), '127.0.0.1', () => {
  console.log('[Closer AI] Perfil ' + profile + ' em http://127.0.0.1:' + PORT);
  if (!process.env.CLOSER_SIMULATOR_ONLY) {
    connectWhatsApp().catch((err) => console.error('[WhatsApp]', err.message));
  }
});
