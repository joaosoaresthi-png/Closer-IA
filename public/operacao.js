const byId = id => document.getElementById(id);
const form = byId('order');
const month = byId('month');
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const today = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Sao_Paulo', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
form.elements.paidAt.value = today;
month.value = today.slice(0, 7);
let data;
const format = cents => currency.format(cents / 100);
const commission = order => order.eligible ? Math.round((order.amount - order.refunded) * order.rate / 10000) : 0;
const feedback = message => { byId('feedback').textContent = message; };

async function api(path, body) {
  const response = await fetch('/api/pipeline' + path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  } : undefined);
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || 'Não foi possível concluir. Confira os dados (HTTP ' + response.status + ').');
  }
  return response.status === 204 ? null : response.json();
}

function addCell(row, text) {
  const cell = row.insertCell();
  cell.textContent = text;
  return cell;
}

function empty(table, columns, label) {
  if (table.rows.length) return;
  const cell = addCell(table.insertRow(), label);
  cell.colSpan = columns;
}

function render() {
  const campaignList = byId('campaigns');
  campaignList.replaceChildren();
  for (const campaign of data.campaigns) {
    const item = document.createElement('li');
    item.textContent = campaign.keyword.toUpperCase() + ' · ' + (campaign.enabled === false ? 'Pausado' : 'Ativo') + ' · ' + campaign.media + ' ';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'Editar';
    edit.onclick = () => {
      const fields = byId('campaign').elements;
      for (const key of ['media','keyword','first','question','handoff']) fields[key].value = campaign[key] || '';
      fields.media.focus();
    };
    const button = document.createElement('button');
    button.textContent = campaign.enabled === false ? 'Retomar' : 'Pausar';
    button.onclick = async () => {
      try { await api('/campaigns', { ...campaign, enabled: campaign.enabled === false }); await refresh(); }
      catch (error) { feedback(error.message); }
    };
    const stats = document.createElement('small');
    stats.textContent = campaign.metrics.started + ' conversas registradas · ' + campaign.metrics.handedOff + ' encaminhadas ao WhatsApp';
    stats.style.display = 'block';
    item.append(edit, ' ', button, stats);
    campaignList.append(item);
  }
  const briefing = byId('briefing');
  const dirty = briefing.value !== briefing.defaultValue;
  const draft = briefing.value;
  briefing.defaultValue = data.briefing || '';
  briefing.value = dirty ? draft : briefing.defaultValue;
  byId('commercialCount').textContent = data.leads.length;
  byId('commercialPending').textContent = data.leads.filter(lead => ['Proposta', 'Aguardando pagamento'].includes(lead.display_stage)).length;
  byId('commercialPaid').textContent = data.leads.filter(lead => lead.display_stage === 'Pago').length;
  const selected = form.elements.lead.value;
  const leads = byId('leads');
  const orders = byId('orders');
  leads.replaceChildren();
  orders.replaceChildren();
  form.elements.lead.replaceChildren(new Option('Selecione o lead', ''));
  for (const lead of data.leads) {
    const row = leads.insertRow();
    const contact = addCell(row, '#' + lead.id + ' · ' + lead.channel + ' · ' + lead.contact);
    const message = document.createElement('small');
    message.textContent = lead.last_message;
    contact.append(message);
    addCell(row, lead.source);
    const cell = addCell(row, '');
    if (lead.display_stage === 'Pago') cell.textContent = 'Pago';
    else {
      const select = document.createElement('select');
      select.setAttribute('aria-label', 'Etapa do lead ' + lead.id);
      select.append(...data.stages.map(stage => new Option(stage, stage)));
      select.value = lead.stage;
      select.onchange = async () => {
        try { await api('/leads', {id: lead.id, status: select.value}); await refresh(); }
        catch (error) { select.value = lead.stage; feedback(error.message); }
      };
      cell.append(select);
    }
    form.elements.lead.add(new Option('#' + lead.id + ' · ' + lead.channel + ' · ' + lead.contact, lead.id));
  }
  if (selected) form.elements.lead.value = selected;
  const matching = data.orders.filter(order => order.paid_at.startsWith(month.value || today.slice(0,7)));
  for (const order of matching) {
    const row = orders.insertRow();
    addCell(row, order.reference + ' · ' + order.paid_at);
    addCell(row, '#' + order.lead_id + ' · ' + order.source);
    addCell(row, format(order.amount));
    const cell = addCell(row, format(order.refunded) + ' ');
    const button = document.createElement('button');
    button.textContent = 'Ajustar';
    button.onclick = async () => {
      const value = prompt('Valor total já estornado, em reais', (order.refunded / 100).toFixed(2).replace('.', ','));
      if (value === null) return;
      if (!/^\d+(?:[,.]\d{1,2})?$/.test(value.trim())) return feedback('Digite um valor válido, como 10,50.');
      try {
        await api('/refund', { id: order.id, amount: Math.round(Number(value.replace(',', '.')) * 100) });
        await refresh();
      } catch (error) { feedback(error.message); }
    };
    cell.append(button);
    addCell(row, order.eligible ? format(commission(order)) + ' (' + order.rate / 100 + '%)' : 'Sem comissão');
  }
  empty(leads, 3, 'As mensagens recebidas no Instagram e no WhatsApp aparecerão aqui.');
  empty(orders, 5, 'Nenhum pagamento registrado no mês.');
  const received = matching.reduce((sum, order) => sum + order.amount, 0);
  const refunded = matching.reduce((sum, order) => sum + order.refunded, 0);
  byId('gross').textContent = format(received);
  byId('refundTotal').textContent = format(refunded);
  byId('average').textContent = format(matching.length ? Math.round((received - refunded) / matching.length) : 0);
  byId('count').textContent = matching.length;
  byId('revenue').textContent = format(matching.reduce((sum, order) => sum + (order.eligible ? order.amount - order.refunded : 0), 0));
  byId('commission').textContent = format(matching.reduce((sum, order) => sum + commission(order), 0));
}

async function refresh() { data = await api(''); render(); }
month.addEventListener('change', () => { if (data) render(); });
form.addEventListener('submit', async event => {
  event.preventDefault();
  const fields = form.elements;
  form.querySelector('button').disabled = true;
  try {
    await api('/orders', {
      lead: Number(fields.lead.value), reference: fields.reference.value,
      amount: Math.round(Number(fields.amount.value) * 100),
      paidAt: fields.paidAt.value, rate: Math.round(Number(fields.rate.value) * 100),
      eligible: fields.eligible.checked
    });
    month.value = fields.paidAt.value.slice(0, 7);
    form.reset();
    fields.paidAt.value = today;
    await refresh();
    feedback('Pagamento registrado.');
  } catch (error) { feedback(error.message); }
  finally { form.querySelector('button').disabled = false; }
});
byId('campaign').addEventListener('submit', async event => {
  event.preventDefault();
  const campaign = event.currentTarget;
  byId('saveCampaign').disabled = true;
  byId('igFlowStatus').textContent = 'Validando publicação…';
  try {
    const fields = campaign.elements;
    const media = await resolveInstagramMedia(fields.media.value);
    const existing = data?.campaigns.find(flow => flow.media === media && flow.keyword === fields.keyword.value.trim().toLocaleLowerCase('pt-BR'));
    await api('/campaigns', { media, keyword: fields.keyword.value, first: fields.first.value, question: fields.question.value, handoff: fields.handoff.value, enabled: existing?.enabled !== false });
    campaign.reset();
    await refresh();
    byId('igFlowStatus').textContent = 'Fluxo salvo.';
  } catch (error) { byId('igFlowStatus').textContent = error.message; }
  finally { byId('saveCampaign').disabled = false; }
});
refresh().catch(error => feedback(error.message));

byId('refresh').addEventListener('click', () => refresh().catch(error => feedback(error.message)));

const areas = {
  comercial: {
    name: 'Rafael',
    hint: 'Analisa o funil e ajuda a preparar abordagens, follow-ups e respostas a objeções.',
    suggestions: ['Analise meu funil e priorize as próximas ações.', 'Crie um follow-up para um orçamento em aberto.']
  },
  marketing: {
    name: 'Helena',
    hint: 'Usa o briefing e as campanhas cadastradas para planejar o posicionamento e o conteúdo da marca.',
    suggestions: ['Proponha meu posicionamento, diferencial e pilares de conteúdo.', 'Crie uma campanha de Reel com CTA para DM e WhatsApp.']
  },
  financeiro: {
    name: 'Clara',
    hint: 'Analisa os pedidos registrados na competência selecionada.',
    suggestions: ['Resuma as vendas, os estornos e a comissão deste mês.', 'O que devo revisar antes de fechar o mês?']
  }
};
const conversations = new Map();
const pending = new Set();
const errors = new Map();
let currentArea = 'comercial';

function renderConversation() {
  const entry = areas[currentArea];
  byId('agentTitle').textContent = 'Conversar com ' + entry.name;
  byId('agentHint').textContent = entry.hint;
  byId('agentSend').disabled = pending.has(currentArea);
  byId('agentStatus').textContent = pending.has(currentArea)
    ? entry.name + ' está analisando…' : errors.get(currentArea) || '';
  const log = byId('agentHistory');
  log.replaceChildren();
  for (const turn of conversations.get(currentArea) || []) {
    const bubble = document.createElement('p');
    bubble.dataset.role = turn.role;
    const name = document.createElement('strong');
    name.textContent = turn.role === 'user' ? 'Você' : entry.name;
    bubble.append(name, document.createTextNode(turn.content));
    log.append(bubble);
  }
}

function navigate() {
  const requested = location.hash.slice(1);
  const next = Object.hasOwn(areas, requested) ? requested : 'comercial';
  if (next !== currentArea) byId('agentMessage').value = '';
  currentArea = next;
  for (const key of Object.keys(areas)) {
    byId(key).hidden = key !== currentArea;
    const link = document.querySelector('[data-area="' + key + '"]');
    if (key === currentArea) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const suggestions = byId('suggestions');
  suggestions.replaceChildren();
  for (const text of areas[currentArea].suggestions) {
    const option = document.createElement('button');
    option.type = 'button';
    option.textContent = text;
    option.onclick = () => { byId('agentMessage').value = text; byId('agentMessage').focus(); };
    suggestions.append(option);
  }
  renderConversation();
}

byId('agentForm').addEventListener('submit', async event => {
  event.preventDefault();
  const area = currentArea;
  const field = byId('agentMessage');
  const message = field.value.trim();
  if (!message || pending.has(area)) return;
  const history = conversations.get(area) || [];
  const turn = [...history, {role:'user', content:message}];
  conversations.set(area, turn);
  pending.add(area);
  errors.delete(area);
  field.value = '';
  renderConversation();
  try {
    const response = await fetch('/api/especialistas/' + area, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, month: month.value || today.slice(0,7), history: history.slice(-8) })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Falha ao consultar o especialista.');
    if (conversations.get(area) === turn) {
      conversations.set(area, [...turn,{role:'assistant',content:result.reply}]);
    }
  } catch (error) {
    if (conversations.get(area) === turn) {
      conversations.set(area, history);
      errors.set(area, error.message);
      if (currentArea === area && !field.value) field.value = message;
    }
  } finally {
    pending.delete(area);
    if (currentArea === area) renderConversation();
  }
});

byId('clearAgent').addEventListener('click', () => {
  conversations.delete(currentArea);
  errors.delete(currentArea);
  renderConversation();
});

byId('briefingForm').addEventListener('submit', async event => {
  event.preventDefault();
  const field = byId('briefing');
  try {
    await api('/briefing', { briefing: field.value });
    field.defaultValue = field.value.trim();
    field.value = field.defaultValue;
    feedback('Briefing salvo. Helena vai usá-lo na próxima consulta.');
  } catch (error) { feedback(error.message); }
});
window.addEventListener('hashchange', navigate);
navigate();

let igConfigured = false;
let igAfter;
const igMedia = new Map();

async function instagramApi(endpoint, options) {
  const response = await fetch('/api/instagram/' + endpoint, options);
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error || 'Configure a integração do Instagram no servidor.');
  return result;
}

function instagramPostCode(value) {
  try {
    const parsed = new URL(value);
    if (!['www.instagram.com','instagram.com'].includes(parsed.hostname) || parsed.protocol !== 'https:') return '';
    return parsed.pathname.match(/^\/(?:p|reels?|tv)\/([A-Za-z0-9_-]+)\/?$/)?.[1] || '';
  } catch { return ''; }
}

async function loadInstagramPage() {
  const result = await instagramApi('media' + (igAfter ? '?after=' + encodeURIComponent(igAfter) : ''));
  igAfter = result.after || null;
  for (const media of result.items) {
    const code = instagramPostCode(media.permalink);
    if (!code || igMedia.has(code)) continue;
    igMedia.set(code, media);
    const label = (media.media_product_type === 'REELS' ? 'Reel' : 'Post') + ' · ' + (media.caption || 'Sem legenda').slice(0, 80);
    byId('igMedia').append(new Option(label, media.permalink));
  }
}

async function resolveInstagramMedia(value) {
  const input = value.trim();
  if (/^\d{1,30}$/.test(input)) return input;
  const code = instagramPostCode(input);
  if (!code) throw new Error('Cole um link HTTPS de post ou Reel do Instagram.');
  for (let page = 0; !igMedia.has(code) && igAfter !== null && page < 12; page++) {
    await loadInstagramPage();
  }
  const media = igMedia.get(code);
  if (!media) throw new Error('A publicação não apareceu nas mídias carregadas da conta conectada. Confirme a conta ou carregue mais publicações.');
  return media.id;
}

async function syncInstagramConnection() {
  const status = byId('instagram');
  try {
    const result = await instagramApi('status');
    status.textContent = result.connected
      ? 'Conta conectada' + (result.username ? ' · @' + result.username : '') +
        (result.expires ? ' · autorização até ' + new Intl.DateTimeFormat('pt-BR', {timeZone:'America/Sao_Paulo'}).format(result.expires) : '')
      : 'Conecte uma conta profissional do Instagram.';
    byId('igConnect').textContent = result.connected ? 'Renovar conexão' : 'Conectar Instagram';
    igConfigured = result.configured;
    if (!igConfigured && !result.connected) byId('igConnect').textContent = 'Configurar conexão';
    byId('igMissing').textContent = result.missing?.length ? 'Variáveis ausentes ou inválidas no .env: ' + result.missing.join(', ') + '.' : '';
    byId('igLoad').disabled = !result.connected;
    if (!result.configured) status.textContent += ' Veja a configuração necessária abaixo.';
  } catch (error) {
    status.textContent = error.message;
    byId('igConnect').textContent = 'Configurar conexão';
  }
  const outcome = new URLSearchParams(location.search).get('instagram');
  if (outcome) {
    byId('igFlowStatus').textContent = {conectado:'Conta autorizada.',cancelado:'Autorização cancelada.',falha:'A Meta não concluiu a conexão. Confira o terminal para ver o erro.'}[outcome] || '';
    window.history.replaceState(null, '', location.pathname + location.hash);
  }
}

byId('igConnect').addEventListener('click', async () => {
  if (!igConfigured) {
    const setup = byId('igSetup');
    setup.open = true;
    setup.querySelector('summary').focus();
    return;
  }
  try {
    const { url } = await instagramApi('connect', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'});
    location.assign(url);
  } catch (error) { byId('igFlowStatus').textContent = error.message; }
});

byId('igLoad').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    if (igAfter !== null) await loadInstagramPage();
    button.textContent = igAfter ? 'Carregar mais publicações' : 'Publicações carregadas';
    byId('igFlowStatus').textContent = 'Você pode selecionar uma mídia na lista ou colar o link do Instagram.';
  } catch (error) { byId('igFlowStatus').textContent = error.message; }
  finally { button.disabled = igAfter === null; }
});
syncInstagramConnection();
