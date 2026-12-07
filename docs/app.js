'use strict';
const $ = selector => document.querySelector(selector);
const storage = 'em-ordem-gui-suite-v1';
const backup = 'em-ordem-gui-suite-connection';
const defaultCards = [];
const incomeTypes = {
  salary:'Salário',
  advance:'Adiantamento',
  thirteenth:'13º salário',
  bonus:'Bônus ou comissão',
  reimbursement:'Reembolso',
  freelance:'Trabalho extra',
  other:'Outros'
};
const cardFor = id => [...defaultCards,...customCards].find(card => card.id===id);
let cardId = null;
const read = (key, fallback) => JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback));
let limits, customCards, investments, banks, transfers, incomeCredits, cardBrands;
let investmentId = null;
const priorDebts = read('em-ordem-gui-debts', []);
let data = read(storage, {rows: priorDebts.map(row => ({
  id:row.id,type:'debt',name:row.name,amount:row.amount,date:row.due,paid:row.paid,current:1,total:1
})), revision:0});
let connection = null;
let bankId = null;
let month = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Fortaleza',year:'numeric',month:'2-digit'}).format(new Date());
let period = '05';
let page = '';
let edit = null;
let editingInstallments = [];
let editRevision;
let busy = false;
let syncState = connection ? 'Conectando…' : 'Neste aparelho';
// The deployed storage API preserves extra fields on records. Use reserved
// record IDs for metadata, outside the date range of ordinary transactions.
const detailsRecordId = 'em-ordem-gui-details-v1';
const metadataIds = new Set([detailsRecordId,'em-dia-private-vault-v1']);
let metadata = [];

function applySyncedData(next) {
  metadata = next.rows.filter(row=>metadataIds.has(row.id));
  data = {...next,rows:next.rows.filter(row=>!metadataIds.has(row.id))};
  const details = metadata.find(row=>row.id===detailsRecordId)?.details;
  ({banks,transfers,investments,limits,customCards}=details ?? {
    banks:[],transfers:[],investments:[],limits:{},customCards:[]
  });
  incomeCredits = details?.incomeCredits ?? {};
  cardBrands = details?.cardBrands ?? {};
}
applySyncedData(data);

function detailsMetadata(changes) {
  const details = {banks,transfers,investments,limits,customCards,incomeCredits,cardBrands,...changes};
  const record = {id:detailsRecordId,type:'debt',name:'Configurações sincronizadas',
    date:'1900-01-01',amount:1,current:1,total:1,paid:true,details};
  return [...metadata.filter(row=>row.id!==detailsRecordId),record];
}
function creditFor(id) {
  return Object.hasOwn(incomeCredits,id) ? incomeCredits[id] : null;
}
function incomeBankChanges(rows,affectedIds,includeExisting) {
  const credits = new Map(Object.entries(incomeCredits));
  const differences = new Map();
  let changed = false;
  const adjust = (id,delta) => differences.set(id,(differences.get(id) ?? 0)+delta);

  for (const id of affectedIds) {
    const previous = data.rows.find(row=>row.id===id);
    const row = rows.find(row=>row.id===id);
    const credited = creditFor(id);
    if (!credited && !includeExisting && previous?.paid && row?.paid &&
        previous.destinationAccount===row.destinationAccount) continue;
    const account = row?.paid && row.type==='income' && banks.find(bank=>bank.id===row.destinationAccount);
    const next = account ? {account:account.id,amount:row.amount} : null;
    if (credited?.account===next?.account && credited?.amount===next?.amount) continue;
    changed = true;
    if (credited) adjust(credited.account,-credited.amount);
    if (next) {
      adjust(next.account,next.amount);
      credits.set(id,next);
    } else credits.delete(id);
  }

  if (!changed) return null;
  const updatedAt = new Date().toISOString();
  return {
    banks:banks.map(bank=>{
      const delta = differences.get(bank.id);
      return delta ? {...bank,amount:bank.amount+delta,updatedAt} : bank;
    }),
    incomeCredits:Object.fromEntries(credits)
  };
}
async function updateDetails(changes) {
  if (busy) throw Error('Aguarde a sincronização e tente novamente.');
  busy = true;
  try {
    const rows = [...data.rows,...detailsMetadata(changes)];
    if (!connection) { await setData({rows,revision:data.revision+1}); return; }
    const result = await api(connection,{action:'save',revision:data.revision,rows});
    if (result.conflict) {
      await setData(result.data);
      throw Error('Outro aparelho fez uma alteração. Confira os dados e tente de novo.');
    }
    if (!result.ok) throw Error(result.error || 'Não foi possível sincronizar.');
    await setData(result.data);
    message('');
  } finally { busy = false; }
}
const money = cents => new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(cents/100);
const dateLabel = date => date.slice(8,10)+'/'+date.slice(5,7);
function debtPeriod(date) {
  const day = date.slice(-2);
  if (Number(day) <= 5) return '05';
  if (day === '20' || day === '23') return day;
  return 'other';
}
const today = () => new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Fortaleza'}).format(new Date());
const sum = rows => rows.reduce((total,row) => total+row.amount,0);
const escape = text => String(text).replace(/[&<>"']/g,char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const uniqueId = () => crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint32Array(4)),x=>x.toString(16)).join('-');
function shifted(date, offset) {
  const [year,month,day] = date.split('-').map(Number);
  const result = new Date(Date.UTC(year,month-1+offset,1));
  const last = new Date(Date.UTC(result.getUTCFullYear(),result.getUTCMonth()+1,0)).getUTCDate();
  result.setUTCDate(Math.min(day,last));
  return result.toISOString().slice(0,10);
}
function rowsOfMonth() {
  return data.rows.filter(row=>row.date.startsWith(month+'-')).sort((a,b)=>a.date.localeCompare(b.date));
}
function empty(message) {
  return '<p class="empty">'+message+'</p>';
}
function list(rows) {
  return '<div class="panel">'+(rows.map(row=>{
    const action = row.paid ? 'Desfazer baixa' : row.type==='income' ? 'Marcar recebido' : 'Marcar pago';
    const status = row.paid ? row.type==='income' ? ' · Recebido' : ' · Pago' : '';
    const part = row.total>1 ? ' · Parcela '+row.current+'/'+row.total : '';
    const tags = row.type==='income' ? [
      Object.hasOwn(incomeTypes,row.incomeType) ? incomeTypes[row.incomeType] : '',
      banks.find(bank=>bank.id===row.destinationAccount)?.name ?? row.destinationName
    ] : [cardFor(row.cardId)?.name ?? row.cardName];
    const details = tags.filter(Boolean).map(value=>' · '+escape(value)).join('');
    return '<div class="row"><button class="state" data-toggle="'+row.id+'" aria-pressed="'+row.paid+'" aria-label="'+action+': '+escape(row.name)+'">'+(row.paid?'✓':'○')+'</button><button class="row-text" data-edit="'+row.id+'"><span>'+escape(row.name)+'</span><small>'+dateLabel(row.date)+details+part+status+'</small></button><b>'+money(row.amount)+'</b></div>';
  }).join('') || empty('Nenhum lançamento aqui.'))+'</div>';
}
function alerts(rows, message) {
  return '<div class="panel">'+(rows.map(row=>'<div class="alert"><span aria-hidden="true">'+(row.current===row.total&&row.total>1?'✓':'◷')+'</span><div><b>'+escape(row.name)+'</b><small>'+message(row)+'</small></div></div>').join('') || empty('Nenhum aviso neste mês.'))+'</div>';
}
function render() {
  page = ['dividas','ganhos','bancos','cartoes','investimentos'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'inicio';
  document.querySelectorAll('nav button').forEach(button=>button.setAttribute('aria-current',button.dataset.page===page?'page':'false'));
  const label = new Intl.DateTimeFormat('pt-BR',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T00:00:00Z'));
  $('#month').textContent = label;
  $('.month').classList.toggle('bank-month', ['bancos','investimentos'].includes(page));
  if ($('#syncIndicator')) $('#syncIndicator').textContent = syncState;
  if (page === 'investimentos') {
    renderInvestments();
    return;
  }
  if (page === 'cartoes') {
    renderCards();
    return;
  }
  if (page === 'bancos') {
    renderBanks();
    return;
  }
  const rows = rowsOfMonth();
  const debts = rows.filter(row=>row.type==='debt');
  const incomes = rows.filter(row=>row.type==='income');
  const due = debts.filter(row=>!row.paid);
  if (page==='inicio') {
    const final = debts.filter(row=>row.total>1 && row.current===row.total);
    const soon = debts.filter(row=>row.total>1 && row.total-row.current===1);
    const coming = due.filter(row=>row.date>=today()).slice(0,5);
    const paid = sum(debts)-sum(due);
    const received = sum(incomes.filter(row=>row.paid));
    const paidPercent = sum(debts) ? Math.round(100*paid/sum(debts)) : 0;
    $('#view').innerHTML = '<section class="home-overview" aria-label="Resumo do mês"><h2>Falta pagar</h2><strong>'+money(sum(due))+'</strong>'
      +'<p class="home-count">'+due.length+' '+(due.length===1?'conta em aberto':'contas em aberto')+'</p>'
      +'<div class="quick-actions" aria-label="Atalhos">'
      +'<button data-debt-chat><span aria-hidden="true">✎</span>Lançar por chat</button>'
      +'<button data-add="income"><span aria-hidden="true">↙</span>Novo ganho</button>'
      +'<button '+(banks.length>=2?'data-bank-transfer':'data-open-page="bancos"')+'><span aria-hidden="true">⇄</span>Transferir</button>'
      +'<button data-open-page="cartoes"><span aria-hidden="true">▱</span>Cartões</button></div>'
      +'<dl class="home-totals"><div><dt>Recebido</dt><dd>'+money(received)+'</dd></div><div><dt>Saldo previsto</dt><dd>'+money(sum(incomes)-sum(debts))+'</dd></div></dl>'
      +'<div class="home-progress"><progress value="'+paidPercent+'" max="100" aria-label="Percentual pago no mês"></progress><p><span>'+money(paid)+' pagos</span><span>'+paidPercent+'%</span></p></div></section>'
      +'<section class="section home-due"><div class="section-head"><h2>Próximos vencimentos</h2><button class="home-link" data-open-page="dividas">Ver dívidas</button></div>'
      +alerts(coming,row=>dateLabel(row.date)+' · '+money(row.amount))+'</section>'
      +'<div class="dashboard-grid">'
      +'<section class="section"><div class="section-head"><h2>Últimas parcelas</h2></div>'+alerts(final,row=>'Termina neste mês · '+dateLabel(row.date)+' · '+money(row.amount))+'</section>'
      +'<section class="section"><div class="section-head"><h2>Falta só mais uma</h2></div>'+alerts(soon,row=>'Última parcela em '+dateLabel(shifted(row.date,1))+' · '+money(row.amount))+'</section></div>';
    return;
  }
  if (page==='dividas') {
    const selected = debts.filter(row=>debtPeriod(row.date)===period);
    $('#view').innerHTML = '<section><div class="section-head"><h2>Dívidas</h2><div class="debt-actions"><button data-add="debt" class="card-secondary">+ Nova dívida</button><button data-debt-chat class="primary">Lançar por chat</button></div></div><div class="tabs">'+[['05','Dia 05'],['20','Dia 20'],['23','Dia 23'],['other','Outras datas']].map(([id,label])=>'<button data-period="'+id+'" class="'+(id===period?'selected':'')+'" aria-pressed="'+(id===period)+'">'+label+'</button>').join('')+'</div><p class="summary">Em aberto '+money(sum(selected.filter(row=>!row.paid)))+' · Total '+money(sum(selected))+'</p>'+list(selected)+'</section>';
    return;
  }
  $('#view').innerHTML = '<section><div class="section-head"><h2>Recebimentos</h2><button data-add="income" class="primary">+ Novo ganho</button></div><p class="summary">Recebido '+money(sum(incomes.filter(row=>row.paid)))+' · Previsto '+money(sum(incomes))+'</p>'+list(incomes)+'</section>';
}
function renderRedemptions(items) {
  if (!items.length) return '';
  const available = items.filter(item=>item.redeemable!=null);
  const total = available.reduce((sum,item)=>sum+item.redeemable,0);
  const label = available.length===items.length ? 'Total disponível' : 'Total informado';
  const rows = items.map(item=>'<div><dt>'+escape(item.bank+' · '+item.product)+'</dt><dd>'
    +(item.redeemable==null?'A informar':money(item.redeemable))+'</dd></div>').join('');
  return '<section class="redemption-summary" aria-labelledby="redemptionSummaryTitle">'
    +'<div class="section-head"><h2 id="redemptionSummaryTitle">Líquido disponível para resgate</h2></div>'
    +(available.length ? '<p class="redemption-total"><span>'+label+'</span><strong>'+money(total)+'</strong></p>' : '')
    +'<dl class="redemption-list">'+rows+'</dl></section>';
}
function renderInvestments() {
  $('#month').textContent = 'Meus investimentos';
  const total = investments.reduce((sum, item) => sum+item.balance,0);
  const groups = investments.reduce((map,item)=>{
    if (!map.has(item.bank)) map.set(item.bank,[]);
    map.get(item.bank).push(item);
    return map;
  },new Map());
  const figures = new Map(investments.map(item=>[item.id,accruedInvestment(item)]));
  const tracked = figures.size && [...figures.values()].some(Boolean);
  const associated = [...figures.values()].filter(Boolean);
  const liquid = associated.every(item=>item.net!==null);
  const gross = associated.reduce((sum,item)=>sum+item.principal+item.gross,0);
  const net = associated.reduce((sum,item)=>sum+item.principal+(item.net ?? 0),0);
  const summary = [...groups].map(([bank,items])=>{
    const ordered = items.map(item=>{
      const figure = figures.get(item.id);
      const lines = figure ? '<small>Rendimento bruto '+money(figure.gross)
        +' · Líquido '+(figure.net===null ? 'tributação não informada' : money(figure.net))+'</small>'
        +'<small>Saldo bruto '+money(figure.principal+figure.gross)
        +' · Saldo líquido '+(figure.net===null?'—':money(figure.principal+figure.net))+'</small>'
        : '<small>'+(item.lots?.length?'Aguardando CDI publicado':'Adicione os aportes para calcular o rendimento')+'</small>';
      return '<div class="row investment-row"><button class="row-text" data-investment="'+escape(item.id)+'"><span>'+escape(item.product)+'</span>'
        +'<small>'+item.cdi.toLocaleString('pt-BR')+'% do CDI'+(item.guarantee?' · Garantia do cartão':'')+'</small>'+lines
        +(!figure && item.yield != null ? '<small>'+money(item.yield)+' de rendimento informado</small>' : '')
        +(item.netYield != null ? '<small>Rendimento líquido informado: '+money(item.netYield)+'</small>' : '')
        +'</button><b>'+money(item.balance)+'</b></div>';
    }).join('');
    return '<section class="section"><div class="section-head"><h2>'+escape(bank)+'</h2><b>'+money(items.reduce((sum,item)=>sum+item.balance,0))+'</b></div><div class="panel">'+ordered+'</div></section>';
  }).join('');
  const date = cdiHistory.last ? dateToBcb(cdiHistory.last) : '';
  const cdiStatus = cdiHistory.loading ? 'Buscando CDI no Banco Central…'
    : cdiHistory.error ? (date ? 'CDI indisponível agora. Último dado: '+date+'.' : 'Não consegui acessar o CDI agora.')
    : date ? 'CDI publicado até '+date : '';
  $('#view').innerHTML = '<section class="hero bank-total"><div class="hero-main"><p>Saldo total informado</p><strong>'+money(total)+'</strong></div>'
    +(tracked ? '<dl class="investment-projection"><div><dt>Saldo bruto acompanhado</dt><dd>'+money(gross)+'</dd></div>'
      +'<div><dt>Saldo líquido acompanhado</dt><dd>'+(liquid?money(net):'—')+'</dd></div></dl>' : '')
    +'</section>'+renderRedemptions(investments)
    +'<div class="investment-actions"><button class="primary" data-investment-add>+ Novo investimento</button>'
    +(investments.some(item=>item.lots?.length) ? '<button class="file-button" data-refresh-cdi'+(cdiHistory.loading?' disabled':'')+'>Atualizar CDI</button>' : '')
    +'<label class="file-button">Importar registros<input id="investmentImport" type="file" aria-label="Importar registros de investimentos" accept=".json,application/json"></label></div>'
    +(cdiStatus?'<p class="note" role="status">'+cdiStatus+'</p>':'')
    +'<p id="investmentImportStatus" role="status"></p>'+(summary || '<div class="panel empty">Nenhum investimento cadastrado.</div>')
    +'<p class="note">O cálculo usa o CDI diário e os aportes cadastrados. O líquido considera IR e IOF para CDB/RDB tributável. O valor de resgate é confirmado pelo banco.</p>';
  $('#investmentImport').onchange = importInvestments;
  void fetchCdiHistory();
}
const cdiHistory = {from:'',rates:[],last:'',attempt:0,loading:false,error:false};
function dateFromBcb(text) { return text.split('/').reverse().join('-'); }
function dateToBcb(text) { return text.split('-').reverse().join('/'); }
function validLot(lot) {
  return lot && Number.isSafeInteger(lot.amount) && lot.amount>0 && lot.amount<=100000000000 &&
    typeof lot.date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(lot.date) && lot.date>='1986-03-06' &&
    lot.date<=today() && !Number.isNaN(Date.parse(lot.date)) &&
    new Date(lot.date).toISOString().slice(0,10)===lot.date;
}
async function fetchCdiHistory(force=false) {
  const lots = investments.flatMap(item=>item.lots ?? []);
  if (!lots.length || cdiHistory.loading || !force && Date.now()-cdiHistory.attempt<60000) return;
  const earliest = lots.reduce((date,lot)=>lot.date<date ? lot.date : date,lots[0].date);
  const from = earliest.slice(0,4)+'-01-01';
  if (!force && cdiHistory.from && cdiHistory.from<=from && !cdiHistory.error && Date.now()-cdiHistory.attempt<900000) return;
  cdiHistory.loading=true;
  cdiHistory.attempt=Date.now();
  cdiHistory.error=false;
  if (page==='investimentos') renderInvestments();
  try {
    const now = today();
    const ranges = [];
    const firstYear = Number(from.slice(0,4));
    const lastYear = Number(now.slice(0,4));
    for (let year=firstYear;year<=lastYear;year+=5) {
      const endYear=Math.min(year+4,lastYear);
      ranges.push([year+'-01-01',endYear===lastYear ? now : endYear+'-12-31']);
    }
    const result = await Promise.all(ranges.map(async ([start,end])=>{
      const url = new URL('https://api.bcb.gov.br/dados/serie/bcdata.sgs.12/dados');
      url.search = new URLSearchParams({formato:'json',dataInicial:dateToBcb(start),dataFinal:dateToBcb(end)});
      const controller = new AbortController();
      const timer = setTimeout(()=>controller.abort(),15000);
      try {
        const response = await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal});
        if (!response.ok) throw Error('CDI indisponível.');
        const rows = await response.json();
        if (!Array.isArray(rows)) throw Error('Série de CDI inválida.');
        const rates = rows.map(row=>({date:dateFromBcb(row.data),rate:Number(row.valor)/100}));
        if (rates.some(rate=>!/^\d{4}-\d{2}-\d{2}$/.test(rate.date) || !Number.isFinite(rate.rate))) throw Error('Série de CDI inválida.');
        return rates;
      } finally { clearTimeout(timer); }
    }));
    const rates = result.flat().filter(row=>row.date<now).sort((a,b)=>a.date.localeCompare(b.date));
    if (!rates.length) throw Error('O CDI ainda não foi publicado para o período.');
    Object.assign(cdiHistory,{from,rates,last:rates.at(-1).date});
  } catch {
    cdiHistory.error=true;
  } finally {
    cdiHistory.loading=false;
    if (page==='investimentos') renderInvestments();
  }
}
function accruedInvestment(item,asOf=today()) {
  if (!item.lots?.length || !cdiHistory.from || item.lots.some(lot=>lot.date<cdiHistory.from)) return null;
  return item.lots.reduce((sum,lot)=>{
    let factor=1;
    for (const day of cdiHistory.rates) {
      if (day.date>=lot.date && day.date<asOf) factor*=1+day.rate*item.cdi/100;
    }
    const gross=Math.round(lot.amount*(factor-1));
    if (!Number.isSafeInteger(gross)) return sum;
    const calendarDays=Math.round((Date.parse(asOf)-Date.parse(lot.date))/86400000);
    const irRate=calendarDays<=180 ? .225 : calendarDays<=360 ? .20 : calendarDays<=720 ? .175 : .15;
    const iofRate=Math.max(0,Math.floor((30-calendarDays)*100/30))/100;
    const taxable=item.taxTreatment==='fixed';
    const iof=taxable ? Math.round(Math.min(Math.max(0,gross)*iofRate,(lot.amount+gross)*calendarDays*.01)) : 0;
    const ir=taxable ? Math.round(Math.max(0,gross-iof)*irRate) : 0;
    return {principal:sum.principal+lot.amount,gross:sum.gross+gross,
      tax:sum.tax+iof+ir,net:taxable ? sum.net+gross-iof-ir : null};
  },{principal:0,gross:0,tax:0,net:0});
}
function addContribution(lot) {
  const node = $('#contributionTemplate').content.firstElementChild.cloneNode(true);
  const fields = node.querySelectorAll('input');
  fields[0].value = lot?.date ?? '';
  fields[0].max = today();
  fields[1].value = lot ? (lot.amount/100).toFixed(2).replace('.',',') : '';
  node.querySelector('button').onclick=()=>node.remove();
  $('#investmentContributions').append(node);
}
$('#addContribution')?.addEventListener('click',()=>addContribution());
function storeInvestments(next) { return updateDetails({investments:next}); }
function openInvestment(id) {
  const item = investments.find(investment=>investment.id===id);
  investmentId = item?.id ?? null;
  const form = $('#investmentForm');
  form.reset();
  const decimal = value => value == null ? '' : (value/100).toFixed(2).replace('.',',');
  form.elements.bank.value = item?.bank ?? '';
  form.elements.product.value = item?.product ?? '';
  form.elements.balance.value = decimal(item?.balance);
  form.elements.cdi.value = item ? String(item.cdi).replace('.',',') : '100';
  form.elements.yield.value = decimal(item?.yield);
  form.elements.redeemable.value = decimal(item?.redeemable);
  form.elements.guarantee.checked = item?.guarantee ?? false;
  form.elements.taxTreatment.value = item?.taxTreatment ?? '';
  $('#investmentContributions').replaceChildren();
  for (const lot of item?.lots ?? []) addContribution(lot);
  $('#removeInvestment').hidden = !item;
  $('#investmentError').textContent = '';
  $('#investmentEditor').showModal();
}
function validInvestment(item) {
  const text = (value,length) => typeof value==='string' && value.trim() && value.length<=length;
  const cents = value => Number.isSafeInteger(value) && value>=0 && value<=100000000000;
  return item && typeof item.id==='string' && /^[\w-]{1,100}$/.test(item.id)
    && text(item.bank,45) && text(item.product,65)
    && cents(item.balance) && Number.isFinite(item.cdi) && item.cdi>0 && item.cdi<=1000
    && (item.yield===null || cents(item.yield))
    && (item.redeemable===null || cents(item.redeemable))
    && (item.netYield==null || cents(item.netYield))
    && (item.redemptionUpdatedAt===undefined || typeof item.redemptionUpdatedAt==='string' && Number.isFinite(Date.parse(item.redemptionUpdatedAt)))
    && [null,'bruto','líquido'].includes(item.yieldType) && typeof item.guarantee==='boolean'
    && (item.lots===undefined || Array.isArray(item.lots) && item.lots.length<=300 && item.lots.every(validLot))
    && [undefined,'','fixed'].includes(item.taxTreatment);
}
async function importInvestments(event) {
  try {
    const file = event.currentTarget.files[0];
    if (!file) return;
    if (file.size>1000000) throw Error('Arquivo grande demais.');
    const incoming = JSON.parse(await file.text()).investments;
    if (!Array.isArray(incoming) || !incoming.length || !incoming.every(validInvestment)) throw Error('Arquivo de investimentos inválido.');
    const existing = new Map(investments.map(item=>[item.id,item]));
    let added = 0;
    for (const item of incoming) {
      if (existing.has(item.id)) continue;
      existing.set(item.id,item);
      added+=1;
    }
    if (added) await storeInvestments([...existing.values()]);
    $('#investmentImportStatus').textContent = added ? added+' investimento(s) importado(s).' : 'Esses investimentos já estão cadastrados.';
  } catch (error) {
    $('#investmentImportStatus').textContent = error.message || 'Não consegui importar.';
  } finally {event.target.value='';}
}
$('#investmentForm')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const fields = event.currentTarget.elements;
  const optional = field => field.value.trim() ? parseCardAmount(field.value) : null;
  const current = investments.find(item=>item.id===investmentId);
  const lots = [...$('#investmentContributions').children].map(node=>{
    const [date,amount] = node.querySelectorAll('input');
    return {date:date.value,amount:parseCardAmount(amount.value)};
  });
  const item = {
    id:investmentId ?? uniqueId(), bank:fields.bank.value.trim(),product:fields.product.value.trim(),
    balance:parseCardAmount(fields.balance.value),cdi:Number(fields.cdi.value.trim().replace(',','.')),
    yield:optional(fields.yield),yieldType:current?.yieldType ?? null,redeemable:optional(fields.redeemable),guarantee:fields.guarantee.checked,
    lots,taxTreatment:fields.taxTreatment.value,netYield:current?.netYield ?? null,
    redemptionUpdatedAt:current?.redemptionUpdatedAt
  };
  if (!validInvestment(item)) {
    $('#investmentError').textContent = 'Confira os campos, as datas dos aportes e o valor disponível para resgate.';
    return;
  }
  try {
    await storeInvestments(investmentId ? investments.map(existing=>existing.id===investmentId?item:existing) : [...investments,item]);
    $('#investmentEditor').close();
  } catch(error) {$('#investmentError').textContent = error.message || 'Não foi possível sincronizar.';}
});
$('#removeInvestment')?.addEventListener('click',async ()=>{
  if (!investmentId || !confirm('Excluir este investimento?')) return;
  try {
    await storeInvestments(investments.filter(item=>item.id!==investmentId));
    $('#investmentEditor').close();
  } catch(error) {$('#investmentError').textContent = error.message || 'Não foi possível sincronizar.';}
});
// Tile order in banks/brands.png. Sources: rzmt/logos-bancos-br (Open Finance and bank sites).
const bankBrands = [
  ['nubank','Nubank','#820ad1',['nu']],
  ['itau','Itaú','#ef7300',['itau']],
  ['banrisul','Banrisul','#005bac',[]],
  ['bb','Banco do Brasil','#2856cf',['bb','banco do brasil']],
  ['caixa','Caixa','#0075b9',['cef','caixa economica']],
  ['bradesco','Bradesco','#c81950',[]],
  ['santander','Santander','#d80613',[]],
  ['inter','Inter','#ed6900',['banco inter']],
  ['picpay','PicPay','#0a9564',['pic pay']],
  ['mercadopago','Mercado Pago','#007de0',['mp','mercado pago']],
  ['c6','C6 Bank','#363637',['c6']],
  ['btg','BTG Pactual','#185ba8',['btg']],
  ['sicredi','Sicredi','#458724',[]],
  ['sicoob','Sicoob','#007b77',[]],
  ['neon','Neon','#007ead',[]],
  ['pagbank','PagBank','#957c00',['pagseguro','pag bank']],
  ['bmg','BMG','#eb6608',['banco bmg']],
  ['safra','Safra','#14254f',[]],
  ['brb','BRB','#075abb',['banco de brasilia']],
  ['sofisa','Sofisa','#267964',[]],
  ['infinitepay','InfinitePay','#548700',['infinite pay','cloudwalk']]
].map(([id,label,color,aliases],tile)=>({id,label,color,aliases,tile}));
const normalizeBrand = value => String(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'')
  .toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const validBrandColor = value => typeof value==='string' && /^#[\da-f]{6}$/i.test(value);
const validBrandLogo = value => typeof value==='string' && value.length<=5000
  && /^data:image\/(?:webp|jpeg|png);base64,[a-z0-9+/]+={0,2}$/i.test(value);
function brandFor(name,appearance) {
  const words = ' '+normalizeBrand(name)+' ';
  const brand = bankBrands.find(item=>item.id===appearance?.institution)
    ?? bankBrands.find(item=>[item.label,...item.aliases].some(alias=>words.includes(' '+normalizeBrand(alias)+' ')));
  const customLogo = validBrandLogo(appearance?.logo) ? appearance.logo : '';
  const initials = String(name).trim().split(/\s+/).slice(0,2).map(word=>[...word][0] ?? '').join('').toUpperCase() || '–';
  return {brand,customLogo,initials,color:validBrandColor(appearance?.color) ? appearance.color : brand?.color ?? '#515fb2'};
}
function brandBadge({brand,customLogo,initials}) {
  const tile = brand?.tile;
  const mark = customLogo ? '<img src="'+customLogo+'" alt="">'
    : brand ? '<span class="bank-mark" style="background-position:'+(tile%5*25)+'% '+(Math.floor(tile/5)*25)+'%"></span>'
    : escape(initials);
  return '<span class="brand-badge" aria-hidden="true">'+mark+'</span>';
}
async function prepareBrandImage(file) {
  if (!/^image\/(?:png|jpeg|webp)$/.test(file.type) || file.size>5000000) {
    throw Error('Escolha uma imagem PNG, JPG ou WebP de até 5 MB.');
  }
  const url = URL.createObjectURL(file);
  try {
    const picture = new Image();
    picture.src = url;
    await picture.decode();
    if (picture.naturalWidth * picture.naturalHeight > 25000000) throw Error('A imagem é muito grande.');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    for (const size of [64,48,32]) {
      canvas.width = canvas.height = size;
      const scale = size / Math.max(picture.naturalWidth,picture.naturalHeight);
      const width = picture.naturalWidth * scale;
      const height = picture.naturalHeight * scale;
      context.drawImage(picture,(size-width)/2,(size-height)/2,width,height);
      const logo = canvas.toDataURL('image/webp',.8);
      if (validBrandLogo(logo)) return logo;
    }
    throw Error('Escolha uma imagem mais simples para o logotipo.');
  } finally { URL.revokeObjectURL(url); }
}
function openBrandEditor(form,getName,appearance) {
  const root = form.querySelector('[data-brand-editor]');
  root.innerHTML = '<div class="brand-preview" aria-live="polite"></div><details>'
    +'<summary>Personalizar banco e aparência</summary>'
    +'<label>Instituição <select name="institution"><option value="">Reconhecer pelo nome</option>'
    +bankBrands.map(item=>'<option value="'+item.id+'">'+item.label+'</option>').join('')+'</select></label>'
    +'<div class="brand-actions"><label>Cor <input type="color" name="brandColor" aria-label="Cor personalizada"></label>'
    +'<button type="button" class="card-secondary" data-brand-reset>Cor automática</button></div>'
    +'<label>Imagem do logotipo <input type="file" name="brandLogo" accept="image/png,image/jpeg,image/webp"></label>'
    +'<button type="button" class="card-secondary" data-brand-remove>Remover imagem personalizada</button>'
    +'<p class="form-error" role="status"></p></details>';
  const {institution,brandColor,brandLogo} = form.elements;
  const remove = root.querySelector('[data-brand-remove]');
  const status = root.querySelector('.form-error');
  let logo = validBrandLogo(appearance?.logo) ? appearance.logo : '';
  let color = validBrandColor(appearance?.color) ? appearance.color : '';
  institution.value = bankBrands.some(item=>item.id===appearance?.institution) ? appearance.institution : '';
  const readAppearance = ()=>({institution:institution.value,color,logo});
  root.readAppearance = readAppearance;
  const updatePreview = ()=>{
    const name = getName().trim();
    const info = brandFor(name,readAppearance());
    const preview = root.querySelector('.brand-preview');
    preview.style.setProperty('--bank-color',info.color);
    preview.innerHTML = brandBadge(info)+'<div><strong>'+escape(name || 'Aparência')+'</strong><small>'
      +escape(info.brand?.label ?? 'Personalize sua conta ou cartão')+'</small></div>';
    brandColor.value = info.color;
    remove.hidden = !logo;
  };
  form.oninput = event=>{
    if (event.target===brandColor) color = brandColor.value;
    if (event.target!==brandLogo) updatePreview();
  };
  institution.onchange = updatePreview;
  root.querySelector('[data-brand-reset]').onclick = ()=>{color=''; updatePreview();};
  remove.onclick = ()=>{logo=''; brandLogo.value=''; updatePreview();};
  brandLogo.onchange = async ()=>{
    const file = brandLogo.files[0];
    if (!file) return;
    brandLogo.setCustomValidity('Aguarde o preparo da imagem.');
    status.textContent = '';
    try {
      const image = await prepareBrandImage(file);
      if (brandLogo.files[0]===file) logo = image;
    } catch(error) {
      if (brandLogo.files[0]===file) status.textContent = error.message || 'Não foi possível abrir essa imagem.';
    } finally {
      if (brandLogo.files[0]===file) {
        brandLogo.value = '';
        brandLogo.setCustomValidity('');
        updatePreview();
      }
    }
  };
  updatePreview();
}
function savedBrand(form) {
  const value = form.querySelector('[data-brand-editor]').readAppearance();
  return value.institution || value.color || value.logo ? value : undefined;
}
function renderCards() {
  const content = [...defaultCards,...customCards].map(card => {
    const open = data.rows.filter(row => cardFor(row.cardId)?.id === card.id && !row.paid);
    const used = sum(open);
    const invoice = sum(open.filter(row => row.date.startsWith(month+'-')));
    const limit = limits[card.id] ?? card.limit;
    const amount = Number.isSafeInteger(limit) ? money(limit) : 'A informar';
    const available = Number.isSafeInteger(limit) ? money(limit-used) : '—';
    const info = brandFor(card.name,cardBrands[card.id]);
    return '<article class="panel credit-card branded-card" style="--bank-color:'+info.color+'"><div class="section-head"><div class="brand-heading">'+brandBadge(info)+'<div><h2>'+escape(card.name)+'</h2><small>Vence dia '+card.day+'</small></div></div>'
      +'<button data-card-limit="'+card.id+'" class="card-secondary">Editar</button></div>'
      +'<dl class="credit-metrics"><div><dt>Limite total</dt><dd>'+amount+'</dd></div><div><dt>Limite livre estimado</dt><dd>'+available+'</dd></div>'
      +'<div><dt>Comprometido</dt><dd>'+money(used)+'</dd></div><div><dt>Fatura em aberto no mês</dt><dd>'+money(invoice)+'</dd></div></dl>'
      +'<button class="primary" data-card-purchase="'+card.id+'">+ Lançar compra</button></article>';
  });
  $('#view').innerHTML = '<section><div class="section-head"><h2>Cartões de crédito</h2><button class="primary" data-card-add>+ Novo cartão</button></div><div class="credit-grid">'+content.join('')+'</div>'
    +'<p class="note">Os cartões e os limites ficam salvos neste aparelho. A estimativa considera as parcelas em aberto lançadas no Em Ordem.</p></section>';
}
function parseCardAmount(value) {
  const input = value.trim();
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(input)) return NaN;
  const amount = Math.round(Number(input.replace(/\./g,'').replace(',','.'))*100);
  return Number.isSafeInteger(amount) && amount <= 100000000000 ? amount : NaN;
}
function openAddCard() {
  const form = $('#addCardForm');
  form.reset();
  openBrandEditor(form,()=>form.elements.cardName.value);
  $('#addCardError').textContent = '';
  $('#addCardEditor').showModal();
}
$('#addCardForm')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const fields = event.currentTarget.elements;
  const name = fields.cardName.value.trim();
  const day = Number(fields.dueDay.value);
  const raw = fields.cardLimit.value.trim();
  const limit = raw ? parseCardAmount(raw) : null;
  const error = $('#addCardError');
  if (!name || name.length>45 || !Number.isInteger(day) || day<1 || day>31 || (raw && !Number.isFinite(limit))) {
    error.textContent = 'Confira o nome, o limite e o dia de vencimento, de 1 a 31.';
    return;
  }
  const next = [...customCards,{id:uniqueId(),name,day:String(day).padStart(2,'0'),limit}];
  try {
    const appearance = savedBrand(event.currentTarget);
    await updateDetails({customCards:next,...(appearance ? {cardBrands:{...cardBrands,[next.at(-1).id]:appearance}} : {})});
  } catch(failure) {
    error.textContent = failure.message || 'Não foi possível sincronizar.';
    return;
  }
  $('#addCardEditor').close();
  render();
});
function openCardLimit(card) {
  cardId = card.id;
  const value = limits[card.id] ?? card.limit;
  $('#limitTitle').textContent = 'Editar · '+card.name;
  const form = $('#cardLimitForm');
  form.elements.limit.value = Number.isSafeInteger(value) ? (value/100).toFixed(2).replace('.',',') : '';
  openBrandEditor(form,()=>card.name,cardBrands[card.id]);
  $('#limitError').textContent = '';
  $('#cardLimitEditor').showModal();
}
function openPurchase(card) {
  cardId = card.id;
  const form = $('#purchaseForm');
  form.reset();
  $('#purchaseTitle').textContent = 'Nova compra · '+card.name;
  form.elements.firstMonth.value = nextDueDate(card.day,today()).slice(0,7);
  $('#purchaseDue').textContent = 'Vence dia '+card.day+'. Escolha o mês da primeira fatura.';
  $('#purchaseError').textContent = '';
  $('#purchaseTotal').textContent = '';
  $('#purchaseEditor').showModal();
}
function nextDueDate(day,date) {
  const due = date.slice(0,7)+'-'+String(day).padStart(2,'0');
  return shifted(due,shifted(due,0)<date ? 1 : 0);
}
function createDebtRows({name,date,amounts,card,paid=false}) {
  const total = amounts.length;
  const seriesId = total>1 ? uniqueId() : null;
  return amounts.map((amount,i)=>({
    id:uniqueId(),type:'debt',name,amount,...(seriesId ? {seriesId} : {}),
    date:shifted(date,i),current:i+1,total,paid:paid && i===0,
    ...(card ? {cardId:card.id,cardName:card.name} : {})
  }));
}
function splitPurchaseAmount(amount,count) {
  const portion = Math.floor(amount/count);
  const remainder = amount % count;
  return Array.from({length:count},(_,index)=>portion+(index<remainder ? 1 : 0));
}
const chatAmountPattern = /(?:R\$\s*)?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[.,]\d{1,2}\b)?/gi;
function parseChatAmount(value) {
  const raw = value.replace(/^R\$\s*/i,'').trim();
  return parseCardAmount(raw.includes(',') ? raw : raw.replace(/\.(\d{1,2})$/,',$1'));
}
function chatDate(day,monthNumber,year,date) {
  if (!monthNumber) {
    if (day<1 || day>31) throw Error('Informe um dia entre 1 e 31.');
    return nextDueDate(day,date);
  }
  const monthKey = (year ?? date.slice(0,4))+'-'+monthNumber.padStart(2,'0');
  const iso = monthKey+'-'+String(day).padStart(2,'0');
  const parsed = new Date(iso+'T12:00:00Z');
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10)!==iso) throw Error('Confira a data do vencimento.');
  return iso;
}
function parseChatDebt(message,date,cards) {
  let text = message.trim().replace(/^(?:adicionar|adiciona|lançar|lança|lancar|lanca|registrar|registra|comprei|nova dívida)\s+/i,'');
  const explicitDate = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/.exec(text);
  const namedDay = /\bdia\s+(\d{1,2})\b/i.exec(text);
  const due = explicitDate ?? namedDay;
  const requested = due ? chatDate(Number(due[1]),due[2],due[3],date) : null;
  if (due) text = text.replace(due[0],' ');
  const paid = /\bj[áa]\s+(?:paguei|pag[oa])\b/i.test(text);
  const cash = /(?:^|\s)[àa]\s+vista\b/i.test(text);
  text = text.replace(/\bj[áa]\s+(?:paguei|pag[oa])\b|(?:^|\s)[àa]\s+vista\b/gi,' ');
  const installments = /\b(\d{1,3})\s*(?:x|vezes|parcelas?)\b(?:\s+de\b)?/i.exec(text);
  const count = installments ? Number(installments[1]) : 1;
  if (count<1 || count>120 || (cash && count>1)) throw Error('Confira se é à vista ou parcelado em até 120 vezes.');
  const perInstallment = /\bde\s*$/i.test(installments?.[0] ?? '') || /\b(?:por parcela|cada parcela|cada)\b/i.test(text);
  if (installments) text = text.replace(installments[0],' ');
  text = text.replace(/\b(?:por parcela|cada parcela|cada)\b/gi,' ').trim();
  const cardHint = Array.from(text.matchAll(/\s+(?:no|na|pelo|pela|com(?:\s+o)?|cart[ãa]o)\s+/gi)).at(-1);
  let card;
  if (cardHint) {
    const name = normalizeBrand(text.slice(cardHint.index+cardHint[0].length).replace(/^cart[ãa]o\s+/i,''));
    const exact = cards.filter(item=>normalizeBrand(item.name)===name);
    const brand = brandFor(name).brand;
    const matches = exact.length ? exact : cards.filter(item=>brand && brandFor(item.name).brand===brand);
    const before = text.slice(0,cardHint.index);
    if (matches.length===1 && /\d/.test(before)) {
      card = matches[0];
      text = before;
    } else if (/\d/.test(before) || /cart[ãa]o/i.test(text.slice(cardHint.index))) {
      throw Error(matches.length>1 ? 'Especifique o nome do cartão como ele aparece em Cartões.' : 'Não encontrei esse cartão. Confira o nome cadastrado em Cartões.');
    }
  }
  const prices = Array.from(text.matchAll(chatAmountPattern));
  const explicitPrices = prices.filter(item=>/^R\$|[.,]\d{1,2}$/i.test(item[0]));
  if (explicitPrices.length>1 || /[-−]\s*(?:R\$\s*)?\d/.test(text)) throw Error('Informe um único valor positivo.');
  const price = explicitPrices[0] ?? prices.at(-1);
  const amount = price && parseChatAmount(price[0]);
  if (!amount || !Number.isFinite(amount)) throw Error('Informe um valor, como R$ 120,00.');
  const name = (text.slice(0,price.index)+' '+text.slice(price.index+price[0].length))
    .replace(/(?:\b(?:de|em|por|total|valor|parcelado)\s*)+$/i,'').replace(/\s+/g,' ').trim()
    .replace(/[:;,–-]+$/,'').trim();
  if (!name || name.length>120) throw Error('Informe o nome da dívida, como “Internet R$ 89,90”.');
  if (paid && (count>1 || card)) throw Error('Para dar baixa em parcelas, use “Marcar [nome] como paga” depois do lançamento.');
  if (card && due && Number(due[1])!==Number(card.day)) throw Error(card.name+' vence dia '+card.day+'. Informe o dia do cartão para escolher a primeira fatura.');
  if (!perInstallment && amount<count) throw Error('O valor total precisa cobrir pelo menos um centavo por parcela.');
  const billing = card ? (requested ?? nextDueDate(card.day,date)).slice(0,7)+'-'+card.day : (requested ?? date);
  const amounts = perInstallment ? Array(count).fill(amount) : splitPurchaseAmount(amount,count);
  return {name,date:billing,amounts,card,paid};
}
function chatDebtCommand(message) {
  const text = message.trim();
  const command = /^(quais(?:\s+s[aã]o)?|listar?|ver|mostrar?|buscar?|procurar?|excluir?|apagar?|remover?|editar?|alterar?|mudar?|trocar?|marcar?|pagar?|reabrir?|reabre)(?:\s+|$)/i.exec(text);
  if (!command) return null;
  const verb = normalizeBrand(command[1]);
  const action = /^(exclui|apaga|remove)/.test(verb) ? 'delete'
    : /^(paga|marca|reabr)/.test(verb) ? 'payment'
    : /^(edit|alter|mud|troc)/.test(verb) ? 'edit' : 'search';
  let query = text.slice(command[0].length).replace(/^(?:a\s+|as\s+)?d[íi]vidas?(?:\s+(?:de|da|do))?(?:\s+|$)/i,'');
  if (action==='delete') query = query.replace(/\s+(?:e\s+)?(?:as\s+)?(?:parcelas?\s+)?(?:futuras|pr[oó]ximas)\s*$/i,'');
  const day = /\bdia\s+(\d{1,2})\b/i.exec(query);
  if (day) query = query.replace(day[0],' ');
  const scope = /\b(?:em aberto|n[ãa]o pagas?)\b/i.test(query) ? 'open' : /\bpagas?\b/i.test(query) ? 'paid' : '';
  const paid = !/^reabr/.test(verb) && !/\b(?:n[ãa]o\s+pag[ao]|em\s+aberto)\b/i.test(query);
  let change = null;
  if (action==='edit') {
    const match = /^(?:o\s+)?(nome|valor)(?:\s+d[aeo])?\s+(.+?)\s+para\s+(.+)$/i.exec(query);
    if (match) {
      query = match[2];
      const value = match[3].trim();
      if (normalizeBrand(match[1])==='nome') {
        if (value.length>120) throw Error('O novo nome pode ter até 120 caracteres.');
        change = {name:value};
      } else {
        const amount = parseChatAmount(value);
        if (!Number.isFinite(amount) || amount<=0) throw Error('Informe um novo valor positivo, como R$ 120,00.');
        change = {amount};
      }
    }
  }
  query = query.replace(/\s+(?:como\s+)?(?:n[ãa]o\s+)?pag[ao]s?\s*$/i,'')
    .replace(/(?:^|\s)(?:em aberto|n[ãa]o pagas?|pagas?)\s*$/i,'').trim().replace(/^["“]|["”]$/g,'').trim();
  return {action,query,day:day && Number(day[1]),scope:action==='search' ? scope : '',paid,change};
}
function chatResults(command,rows,activeMonth) {
  const query = normalizeBrand(command.query);
  return rows.filter(row=>row.type==='debt' && (!query || normalizeBrand(row.name).includes(query))
    && (!command.day || Number(row.date.slice(-2))===command.day)
    && (!command.scope || row.paid===(command.scope==='paid'))
    && (query || row.date.startsWith(activeMonth+'-')))
    .sort((a,b)=>Number(b.date.startsWith(activeMonth))-Number(a.date.startsWith(activeMonth))
      || Number(a.paid)-Number(b.paid) || a.date.localeCompare(b.date));
}
let chatDraft = null;
let chatAction = null;
const debtChatForm = $('#debtChatForm');
function resetDebtChatPreview() {
  chatDraft = chatAction = null;
  $('#debtChatPreview').hidden = true;
  $('#saveDebtChat').hidden = true;
  $('#debtChatError').textContent = '';
}
function openDebtChat() {
  debtChatForm.reset();
  resetDebtChatPreview();
  $('#debtChat').showModal();
}
debtChatForm.addEventListener('input',resetDebtChatPreview);
debtChatForm.addEventListener('submit',event=>{
  event.preventDefault();
  resetDebtChatPreview();
  const preview = $('#debtChatPreview');
  const text = debtChatForm.elements.message.value;
  try {
    const command = chatDebtCommand(text);
    if (command) {
      if (!command.query && command.action!=='search') throw Error('Informe o nome da dívida que você quer alterar.');
      const matches = chatResults(command,data.rows,month);
      if (!matches.length) throw Error('Nenhuma dívida encontrada. Confira o nome ou o mês selecionado.');
      chatAction = command;
      const label = {search:'Abrir',edit:'Editar',delete:'Excluir',payment:command.paid?'Dar baixa':'Reabrir'}[command.action];
      preview.innerHTML = '<p>'+matches.length+' '+(matches.length===1?'dívida encontrada':'dívidas encontradas')+'</p>'
        +matches.slice(0,12).map(row=>'<button type="button" class="chat-match" data-chat-row="'+escape(row.id)+'"><strong>'
          +escape(row.name)+' · '+money(row.amount)+'</strong><small>'+label+' · '+row.date.split('-').reverse().join('/')
          +(row.total>1?' · '+row.current+'/'+row.total:'')+(row.paid?' · Paga':' · Em aberto')+'</small></button>').join('')
        +(matches.length>12 ? '<p class="note">Mostrando 12 resultados. Inclua mais detalhes para refinar a busca.</p>' : '');
    } else {
      const draft = parseChatDebt(text,today(),[...defaultCards,...customCards]);
      chatDraft = draft;
      const {name,date,amounts,card,paid} = draft;
      const range = Math.min(...amounts)===Math.max(...amounts) ? money(amounts[0])
        : money(Math.min(...amounts))+' a '+money(Math.max(...amounts));
      preview.innerHTML = '<strong>'+escape(name)+'</strong><p>'+amounts.length+'× de '+range+' · Total '+money(amounts.reduce((sum,amount)=>sum+amount,0))
        +'</p><small>'+escape(card?.name ?? 'Sem cartão')+' · '+(amounts.length>1?'Primeira parcela ':'Vencimento ')
        +shifted(date,0).split('-').reverse().join('/')+(paid?' · Paga':'')+'</small>';
      $('#saveDebtChat').hidden = false;
    }
    preview.hidden = false;
  } catch(error) { $('#debtChatError').textContent = error.message; }
});
$('#debtChatPreview').addEventListener('click',event=>{
  const id = event.target.closest('[data-chat-row]')?.dataset.chatRow;
  const row = data.rows.find(item=>item.id===id);
  if (!row || !chatAction) return;
  const {action,paid,change} = chatAction;
  $('#debtChat').close();
  openEditor(row,'debt');
  const fields = $('#entry').elements;
  if (change?.name) fields.name.value = change.name;
  if (change?.amount) fields.amount.value = (change.amount/100).toFixed(2).replace('.',',');
  if (action==='payment') fields.paid.checked = paid;
  if (action==='delete') $('#remove').click();
});
$('#saveDebtChat').addEventListener('click',async event=>{
  const button = event.currentTarget;
  if (!chatDraft || busy || button.disabled) return;
  const rows = createDebtRows(chatDraft);
  button.disabled = true;
  try {
    if (!await save([...data.rows,...rows])) {
      $('#debtChatError').textContent = $('#notice').textContent || 'Aguarde a sincronização e tente novamente.';
      return;
    }
    month = rows[0].date.slice(0,7);
    period = debtPeriod(rows[0].date);
    $('#debtChat').close();
    resetDebtChatPreview();
    location.hash = 'dividas';
    render();
    message(rows.length===1 ? 'Dívida lançada.' : rows.length+' parcelas lançadas.');
  } finally { button.disabled = false; }
});
$('#cardLimitForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const raw = form.elements.limit.value.trim();
  const amount = raw ? parseCardAmount(raw) : null;
  if ((raw && !Number.isFinite(amount)) || !cardFor(cardId)) {
    $('#limitError').textContent = 'Informe um limite válido, como 790,00.';
    return;
  }
  const next = {...limits,[cardId]:amount};
  const appearance = savedBrand(form);
  const nextBrands = {...cardBrands};
  if (appearance) nextBrands[cardId] = appearance;
  else delete nextBrands[cardId];
  const nextCards = raw ? customCards : customCards.map(card=>card.id===cardId ? {...card,limit:null} : card);
  try {
    await updateDetails({limits:next,cardBrands:nextBrands,customCards:nextCards});
  } catch(error) {
    $('#limitError').textContent = error.message || 'Não foi possível sincronizar.';
    return;
  }
  $('#cardLimitEditor').close();
  render();
});
$('#purchaseForm')?.addEventListener('input', event => {
  const fields = event.currentTarget.elements;
  const amount = parseChatAmount(fields.purchaseAmount.value);
  const total = Number(fields.parts.value);
  let preview = '';
  if (amount>0 && Number.isInteger(total) && total>=1 && total<=120) {
    if (amount<total) {
      preview = 'O total informado precisa cobrir pelo menos R$ 0,01 por parcela.';
    } else {
      const amounts = splitPurchaseAmount(amount,total);
      const groups = new Map();
      for (const value of amounts) groups.set(value,(groups.get(value) ?? 0)+1);
      preview = [...groups].map(([value,count])=>count+'× de '+money(value)).join(' + ')
        +' · Total '+money(amount);
    }
  }
  $('#purchaseTotal').textContent = preview;
});
$('#purchaseForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  const fields = event.currentTarget.elements;
  const name = fields.description.value.trim();
  const amount = parseChatAmount(fields.purchaseAmount.value);
  const total = Number(fields.parts.value);
  const first = fields.firstMonth.value;
  const card = cardFor(cardId);
  if (!card || !name || !Number.isInteger(total) || total < 1 || total > 120 ||
      !Number.isFinite(amount) || amount <= 0 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(first)) {
    $('#purchaseError').textContent = 'Confira a descrição, o valor total, as parcelas e o mês da primeira fatura.';
    return;
  }
  if (amount<total) {
    $('#purchaseError').textContent = 'O total informado precisa cobrir pelo menos R$ 0,01 por parcela.';
    return;
  }
  const rows = createDebtRows({name,date:first+'-'+card.day,amounts:splitPurchaseAmount(amount,total),card});
  const button = $('#savePurchase');
  if (button.disabled) return;
  button.disabled = true;
  try {
    if (!await save([...data.rows,...rows])) {
      $('#purchaseError').textContent = $('#notice').textContent || 'Aguarde a sincronização e tente novamente.';
      return;
    }
    month = first;
    period = debtPeriod(rows[0].date);
    $('#purchaseEditor').close();
    location.hash = 'dividas';
    render();
    message(total === 1 ? 'Compra lançada nas dívidas.' : total+' parcelas lançadas nas dívidas.');
  } finally {button.disabled = false;}
});
function renderBanks() {
  $('#month').textContent = 'Saldos bancários';
  const updated = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'});
  const accounts = banks.map(bank=>{
    const info = brandFor(bank.name,bank.appearance);
    return '<div class="row bank-row"><button class="row-text brand-heading" style="--bank-color:'+info.color+'" data-bank-id="'+escape(bank.id)+'">'
      +brandBadge(info)+'<span class="bank-name">'+escape(bank.name)+'<small>Atualizado em '+updated.format(new Date(bank.updatedAt))
      +'</small></span></button><b>'+money(bank.amount)+'</b></div>';
  }).join('') || empty('Nenhuma conta cadastrada.');
  const total = banks.reduce((value, bank) => value + bank.amount, 0);
  const history = [...transfers].reverse().sort((a,b)=>b.date.localeCompare(a.date)).map(movement=>{
    const outgoing = movement.kind==='pix' || movement.kind==='out';
    const type = movement.kind==='pix' ? 'Pix enviado' : 'Outra saída';
    const title = outgoing ? movement.description || type : movement.from+' → '+movement.to;
    const account = outgoing ? movement.from+' · '+(movement.description ? type+' · ' : '') : 'Transferência entre contas · ';
    return '<div class="row"><div class="row-text"><span>'+escape(title)+'</span><small>'+escape(account)
      +escape(movement.date.split('-').reverse().join('/'))+'</small></div>'
      +'<b class="'+(outgoing ? 'bank-debit' : '')+'">'+(outgoing ? '−' : '')+money(movement.amount)+'</b></div>';
  }).join('') || empty('Nenhuma movimentação registrada.');
  $('#view').innerHTML = '<section class="hero bank-total"><div class="hero-main"><p>Saldo total informado</p><strong>'+money(total)+'</strong></div></section>'
    +'<section class="section"><div class="section-head"><h2>Minhas contas</h2><button class="primary" data-bank-add>+ Nova conta</button></div><div class="panel">'+accounts+'</div><p class="note">Saldos manuais salvos neste aparelho. <a href="open-finance.html">Abrir Open Finance</a></p></section>'
    +'<section class="section"><h2>Movimentações</h2><div class="bank-movement-actions">'
    +(banks.length ? '<button class="primary" data-bank-out>+ Registrar saída</button>' : '')
    +(banks.length>=2 ? '<button class="card-secondary" data-bank-transfer>Transferir entre contas</button>' : '')
    +'</div><div class="panel">'+history+'</div></section>';
}
function openBankEditor(id) {
  const bank = banks.find(item => item.id === id);
  bankId = bank?.id ?? null;
  const form = $('#bankForm');
  form.elements.bankName.value = bank?.name ?? '';
  form.elements.bankAmount.value = bank ? (bank.amount/100).toFixed(2).replace('.',',') : '';
  openBrandEditor(form,()=>form.elements.bankName.value,bank?.appearance);
  $('#removeBank').hidden = !bank;
  $('#bankError').textContent = '';
  $('#bankEditor').showModal();
}
async function saveBanks(next) {
  try {
    await updateDetails({banks:next});
  } catch(error) {
    $('#bankError').textContent = error.message || 'Não foi possível sincronizar.';
    return;
  }
  $('#bankEditor').close();
}
function updateTransferBalances() {
  const fields = $('#bankTransferForm').elements;
  const [from,to] = [fields.from.value,fields.to.value].map(id=>banks.find(bank=>bank.id===id));
  $('#transferFromBalance').textContent = from ? 'Saldo: '+money(from.amount) : '';
  $('#transferToBalance').textContent = to ? 'Saldo: '+money(to.amount) : '';
  $('#useFullBankBalance').disabled = !from || from.amount<=0;
}
function openBankTransfer(outgoing = false) {
  const form = $('#bankTransferForm');
  form.reset();
  form.dataset.outgoing = String(outgoing);
  const options = banks.map(bank=>'<option value="'+escape(bank.id)+'">'+escape(bank.name)+'</option>').join('');
  form.elements.from.innerHTML = '<option value="">Selecione a origem</option>'+options;
  form.elements.to.innerHTML = '<option value="">Selecione o destino</option>'+options;
  if (banks.length===1) form.elements.from.value = banks[0].id;
  form.elements.to.required = !outgoing;
  form.elements.to.disabled = outgoing;
  $('#bankDestination').hidden = outgoing;
  $('#bankMovementKind').hidden = !outgoing;
  $('#bankMovementDescription').hidden = !outgoing;
  $('#bankMovementTitle').textContent = outgoing ? 'Nova saída bancária' : 'Transferência entre contas';
  $('#saveBankMovement').textContent = outgoing ? 'Registrar saída' : 'Registrar transferência';
  form.elements.date.value = today();
  form.elements.date.max = today();
  $('#bankTransferError').textContent = '';
  delete form.elements.amount.dataset.autoFilled;
  updateTransferBalances();
  $('#bankTransferEditor').showModal();
}
$('#bankTransferForm')?.addEventListener('change',event=>{
  const field = event.target;
  if (field.name==='from') {
    const amount = event.currentTarget.elements.amount;
    if (amount.dataset.autoFilled) {
      amount.value = '';
      delete amount.dataset.autoFilled;
    }
  }
  if (field.name==='from' || field.name==='to') updateTransferBalances();
});
$('#bankTransferForm')?.addEventListener('input',event=>{
  if (event.target.name==='amount') delete event.target.dataset.autoFilled;
});
$('#useFullBankBalance')?.addEventListener('click',()=>{
  const fields = $('#bankTransferForm').elements;
  const from = banks.find(bank=>bank.id===fields.from.value);
  if (!from || from.amount<=0) return;
  fields.amount.value = (from.amount/100).toFixed(2).replace('.',',');
  fields.amount.dataset.autoFilled = 'true';
});
$('#bankTransferForm')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const form = event.currentTarget;
  const fields = form.elements;
  const outgoing = form.dataset.outgoing==='true';
  const from = banks.find(bank=>bank.id===fields.from.value);
  const to = outgoing ? null : banks.find(bank=>bank.id===fields.to.value);
  const amount = parseCardAmount(fields.amount.value);
  const date = fields.date.value;
  const kind = fields.kind.value;
  const description = fields.description.value.trim();
  const error = $('#bankTransferError');
  if (!from || (!outgoing && (!to || from.id===to.id)) || !Number.isFinite(amount) || amount<=0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || date>today() ||
      (outgoing && (!['pix','out'].includes(kind) || description.length>120))) {
    error.textContent = outgoing ? 'Confira a conta, o tipo de saída, o valor e a data.'
      : 'Escolha duas contas diferentes, um valor positivo e a data da transferência.';
    return;
  }
  const updatedAt = new Date().toISOString();
  const next = banks.map(bank=>{
    if (bank.id===from.id) return {...bank,amount:bank.amount-amount,updatedAt};
    if (bank.id===to?.id) return {...bank,amount:bank.amount+amount,updatedAt};
    return bank;
  });
  // Keep movement records in the existing synced list so older clients preserve them.
  const record = {from:from.name,fromId:from.id,to:to?.name ?? (description || (kind==='pix' ? 'Pix enviado' : 'Outra saída')),amount,date,
    ...(outgoing ? {kind,description} : {})};
  $('#saveBankMovement').disabled = true;
  try {
    await updateDetails({banks:next,transfers:[...transfers,record]});
  } catch(failure) {
    error.textContent = failure.message || 'Não foi possível sincronizar.';
    updateTransferBalances();
    return;
  } finally {
    $('#saveBankMovement').disabled = false;
  }
  $('#bankTransferEditor').close();
  render();
  message(outgoing ? 'Saída registrada e descontada do saldo.' : 'Transferência registrada. Os dois saldos foram atualizados.');
});
$('#bankForm')?.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget;
  const name = form.elements.bankName.value.trim();
  const value = form.elements.bankAmount.value.trim();
  const formatted = /^-?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value);
  const amount = Math.round(Number(value.replace(/\./g,'').replace(',','.')) * 100);
  if (!name || !formatted || !Number.isSafeInteger(amount) || Math.abs(amount) > 100000000000) {
    $('#bankError').textContent = 'Informe o banco e um saldo válido, como 750,00 ou -50,00.';
    return;
  }
  const entry = {...banks.find(bank=>bank.id===bankId),id:bankId ?? uniqueId(),name,amount,updatedAt:new Date().toISOString(),appearance:savedBrand(form)};
  saveBanks(bankId ? banks.map(bank => bank.id === bankId ? entry : bank) : [...banks,entry]);
});
$('#removeBank')?.addEventListener('click', () => {
  if (bankId && confirm('Excluir o saldo desta conta?')) saveBanks(banks.filter(bank => bank.id !== bankId));
});
async function setData(next) {
  applySyncedData(next);
  try { localStorage.setItem(storage,JSON.stringify(next)); } catch {}
  render();
}
function setConnection(next) {
  localStorage.setItem(backup,JSON.stringify(next));
  connection = next;
}
function message(value) {
  $('#notice').textContent = value;
}
function endpointValid(endpoint) {
  return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint);
}
async function api(target, payload) {
  const controller = new AbortController();
  const timeout = setTimeout(()=>controller.abort(),28000);
  try {
    const response = await fetch(target.endpoint,{
    method:'POST', credentials:'omit',
    headers:{'Content-Type':'text/plain;charset=UTF-8'},
    body:JSON.stringify({...payload,key:target.key}),
    signal:controller.signal
    });
    if (!response.ok) throw new Error('O Apps Script não respondeu (HTTP '+response.status+').');
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}
async function readRemote(target, onRetry) {
  try {
    return await api(target,{action:'read'});
  } catch {
    onRetry?.();
    return await api(target,{action:'read'});
  }
}
async function save(rows,{incomeIds=[],includeExisting=false}={}) {
  if (busy) return false;
  busy = true;
  try {
    const changes = incomeIds.length ? incomeBankChanges(rows,incomeIds,includeExisting) : null;
    const rowsToSave = [...rows,...(changes ? detailsMetadata(changes) : metadata)];
    if (!connection) {
      await setData({rows:rowsToSave,revision:data.revision+1});
    } else {
      const result = await api(connection,{action:'save',revision:data.revision,rows:rowsToSave});
      if (result.conflict) {
        await setData(result.data);
        throw new Error('O outro celular atualizou as contas. Revise e salve sua alteração de novo.');
      }
      if (!result.ok) throw new Error(result.error || 'Não deu para salvar no Apps Script.');
      await setData(result.data);
    }
    message('');
    return true;
  } catch(error) {
    message(error.message);
    return false;
  } finally {
    busy = false;
  }
}
async function refresh() {
  if (!connection || busy) return;
  busy = true;
  try {
    const result = await readRemote(connection);
    if (!result.ok) throw new Error(result.error);
    syncState = 'Sincronizado';
    if (result.data.revision!==data.revision) await setData(result.data);
    else render();
    message('');
  } catch {
    syncState = 'Sem conexão';
    render();
    message('Sem conexão com o Apps Script. Exibindo a última cópia salva neste aparelho.');
  } finally {
    busy = false;
  }
}
function setIncomeFields(form,row) {
  form.elements.incomeType.innerHTML = '<option value="">Sem classificação</option>'
    +Object.entries(incomeTypes).map(([id,name])=>'<option value="'+id+'">'+name+'</option>').join('');
  form.elements.incomeType.value = Object.hasOwn(incomeTypes,row?.incomeType) ? row.incomeType : '';

  const accounts = banks.map(bank=>'<option value="'+escape(bank.id)+'">'+escape(bank.name)+'</option>');
  if (row?.destinationAccount && !banks.some(bank=>bank.id===row.destinationAccount)) {
    accounts.push('<option value="'+escape(row.destinationAccount)+'">'+escape(row.destinationName || 'Conta anterior')+'</option>');
  }
  form.elements.destinationAccount.innerHTML = '<option value="">Sem conta vinculada</option>'+accounts.join('');
  form.elements.destinationAccount.value = row?.destinationAccount || '';
  $('#incomeBankHint').hidden = accounts.length>0;
  $('#incomeCreditError').textContent = '';
  $('#creditExistingIncome').hidden = !row?.paid || !!creditFor(row.id)
    || !banks.some(bank=>bank.id===row.destinationAccount);
}
function openEditor(row, type) {
  const form = $('#entry');
  form.reset();
  edit = row;
  editRevision = data.revision;
  editingInstallments = row ? relatedInstallments(row,data.rows) : [];
  const openCount = editingInstallments.filter(item=>!item.paid).length;
  $('#installmentScope').hidden = !editingInstallments.length;
  form.elements.scope.value = openCount ? 'open' : 'single';
  form.elements.scope.querySelector('[value="open"]').disabled = !openCount;
  $('#installmentHint').textContent = 'A data e o status de pagamento mudam só nesta parcela.';
  $('#entryError').textContent = '';
  form.dataset.type = type;
  $('#editorTitle').textContent = row ? 'Editar lançamento' : type==='income' ? 'Novo ganho' : 'Nova dívida';
  $('#paidLabel').textContent = type==='income' ? 'Já recebi' : 'Já paguei';
  $('#installments').hidden = type==='income' || !!row;
  $('#incomeDetails').hidden = type!=='income';
  if (type==='income') setIncomeFields(form,row);
  $('#remove').hidden = !row;
  const defaultDay = type==='debt' && period!=='other' ? period : today().slice(-2);
  form.elements.date.value = row?.date || month+'-'+Math.min(Number(defaultDay),28).toString().padStart(2,'0');
  form.elements.name.value = row?.name || '';
  form.elements.amount.value = row ? (row.amount/100).toFixed(2).replace('.',',') : '';
  form.elements.paid.checked = !!row?.paid;
  $('#editor').showModal();
}
$('#creditExistingIncome')?.addEventListener('click',async ()=>{
  const row = data.rows.find(item=>item.id===edit?.id);
  if (!row?.paid || creditFor(row.id) || !banks.some(bank=>bank.id===row.destinationAccount)) return;
  if (!await save(data.rows,{incomeIds:[row.id],includeExisting:true})) {
    $('#incomeCreditError').textContent = $('#notice').textContent || 'Aguarde a sincronização e tente de novo.';
    return;
  }
  $('#editor').close();
  message('Valor somado ao saldo da conta.');
});
$('#entry').addEventListener('submit',async event=>{
  event.preventDefault();
  const form = event.currentTarget;
  const values = new FormData(form);
  if (edit && (editRevision!==data.revision || !data.rows.some(row=>row.id===edit.id))) {
    $('#entryError').textContent = 'Os lançamentos mudaram. Reabra a edição para salvar sua alteração.';
    return;
  }
  const raw = values.get('amount').trim().replace(/\s/g,'');
  const normalized = raw.includes(',') ? raw.replace(/\./g,'').replace(',','.') : raw;
  const amount = Math.round(Number(normalized)*100);
  const current = edit?.current ?? Number(values.get('current'));
  const total = edit?.total ?? Number(values.get('total'));
  if (!/^\d+(\.\d{1,2})?$/.test(normalized) || !Number.isSafeInteger(amount) || amount<=0 || current>total || !values.get('name').trim()) {
    alert('Confira a descrição, o valor e o número das parcelas.');
    return;
  }
  const row = {id:edit?.id || uniqueId(),type:form.dataset.type,name:values.get('name').trim(),amount,date:values.get('date'),current,total,paid:values.has('paid'),...(edit?.cardId ? {cardId:edit.cardId,cardName:edit.cardName} : {})};
  if (row.type==='income') {
    const incomeType = values.get('incomeType');
    if (Object.hasOwn(incomeTypes,incomeType)) row.incomeType = incomeType;
    const destinationId = values.get('destinationAccount');
    const selectedBank = banks.find(bank=>bank.id===destinationId);
    if (selectedBank) {
      row.destinationAccount = selectedBank.id;
      row.destinationName = selectedBank.name;
    } else if (destinationId && destinationId===edit?.destinationAccount) {
      row.destinationAccount = edit.destinationAccount;
      row.destinationName = edit.destinationName;
    }
  }
  const offsetCount = edit ? 1 : total-current+1;
  const seriesId = edit?.seriesId ?? (offsetCount>1 || editingInstallments.length ? row.id : null);
  const additions = Array.from({length:offsetCount},(_,offset)=>({...row,...(seriesId ? {seriesId} : {}),id:offset?uniqueId():row.id,date:shifted(row.date,offset),current:current+offset,paid:offset===0 && row.paid}));
  const relatedIds = new Set(editingInstallments.map(item=>item.id));
  const scope = values.get('scope');
  const next = edit ? data.rows.map(existing=>{
    if (existing.id===row.id) return {...existing,...additions[0],
      ...(!row.incomeType ? {incomeType:undefined} : {}),
      ...(!row.destinationAccount ? {destinationAccount:undefined,destinationName:undefined} : {})};
    if (!relatedIds.has(existing.id)) return existing;
    const apply = scope==='all' || (scope==='open' && !existing.paid);
    return {...existing,seriesId,
      ...(apply && row.name!==edit.name ? {name:row.name} : {}),
      ...(apply && row.amount!==edit.amount ? {amount:row.amount} : {})};
  }) : [...data.rows,...additions];
  if (await save(next,
    {incomeIds:row.type==='income' ? [row.id] : []})) {
    month = row.date.slice(0,7);
    if (row.type==='debt') period = debtPeriod(row.date);
    if (page==='inicio') location.hash = row.type==='debt' ? 'dividas' : 'ganhos';
    $('#editor').close();
    render();
  } else {
    $('#entryError').textContent = $('#notice').textContent || 'Aguarde a sincronização e tente de novo.';
  }
});
function relatedInstallments(row,rows) {
  if (row.type!=='debt' || row.total<=1) return [];
  const others = rows.filter(candidate=>candidate.type==='debt' && candidate.id!==row.id);
  if (row.seriesId) return others.filter(candidate=>candidate.seriesId===row.seriesId);
  const key = importedKey(row.id);
  if (key) return others.filter(candidate=>importedKey(candidate.id)===key && !candidate.seriesId);

  const earlier = others.filter(candidate=>!candidate.seriesId && !importedKey(candidate.id)
    && candidate.current<row.current && candidate.date<=row.date && candidate.total===row.total
    && candidate.cardId===row.cardId && candidate.name===row.name)
    .flatMap(candidate=>legacySuccessors(candidate,rows).some(item=>item.id===row.id) ? [candidate] : []);
  return [...earlier,...legacySuccessors(row,rows)];
}
const importedKey = id => /^print-(\d+)-\d+$/.exec(id)?.[1];
function nextInstallments(row,rows) {
  if (row.type!=='debt' || row.total<=row.current) return [];
  return relatedInstallments(row,rows).filter(candidate=>candidate.current>row.current
    && candidate.date>=row.date && !candidate.paid);
}
function legacySuccessors(row,rows) {
  // Older purchases were appended in order by one save. Stop at any gap or
  // ambiguity rather than matching another recurring purchase by name alone.
  const position = rows.findIndex(candidate=>candidate.id===row.id);
  const successors = [];
  for (let offset=1;position>=0 && row.current+offset<=row.total;offset++) {
    const expectedDate = shifted(row.date,offset);
    const matches = candidate => candidate && candidate.type===row.type && !candidate.seriesId
      && !importedKey(candidate.id) && candidate.name===row.name && candidate.total===row.total
      && candidate.cardId===row.cardId && candidate.current===row.current+offset
      && candidate.date.slice(0,7)===expectedDate.slice(0,7)
      && (candidate.date===expectedDate || candidate.date.slice(-2)===row.date.slice(-2))
      && Math.abs(candidate.amount-row.amount)<=(row.cardId?1:0);
    const candidate = rows[position+offset];
    if (!matches(candidate) || rows.filter(matches).length!==1) break;
    successors.push(candidate);
  }
  return successors;
}
let deletion = null;
$('#remove').onclick = () => {
  const item = data.rows.find(row=>row.id===edit?.id);
  if (!item) return;
  const next = nextInstallments(item,data.rows);
  deletion = {id:item.id,revision:data.revision,future:next.map(row=>row.id)};
  $('#deleteSingle').textContent = item.total>1 ? 'Somente esta parcela' : 'Excluir este lançamento';
  $('#deleteFuture').hidden = !next.length;
  $('#deleteDescription').textContent = next.length
    ? item.name+' · Parcela '+item.current+'/'+item.total+'. Tu pode incluir '+next.length+' seguinte(s) em aberto.'
    : 'Excluir “'+item.name+'”?';
  $('#deleteError').textContent = '';
  $('#deleteEditor').showModal();
};
async function deleteSelected(includeFuture) {
  if (!deletion || busy) return;
  const error = $('#deleteError');
  if (deletion.revision!==data.revision || !data.rows.some(row=>row.id===deletion.id)) {
    error.textContent = 'Os lançamentos mudaram. Feche e abra a exclusão de novo.';
    return;
  }
  const ids = new Set([deletion.id,...(includeFuture ? deletion.future : [])]);
  if (!await save(data.rows.filter(row=>!ids.has(row.id)),{incomeIds:[deletion.id]})) {
    error.textContent = $('#notice').textContent || 'Não consegui excluir. Tente novamente.';
    return;
  }
  deletion = null;
  $('#deleteEditor').close();
  $('#editor').close();
  message(ids.size>1 ? ids.size+' parcelas excluídas.' : 'Lançamento excluído.');
}
$('#deleteSingle')?.addEventListener('click',()=>void deleteSelected(false));
$('#deleteFuture')?.addEventListener('click',()=>void deleteSelected(true));
document.querySelectorAll('.close').forEach(button=>button.onclick=()=>button.closest('dialog').close());
$('#prev').onclick=()=>{month=shifted(month+'-01',-1).slice(0,7);render();};
$('#next').onclick=()=>{month=shifted(month+'-01',1).slice(0,7);render();};
document.querySelector('nav').onclick=event=>{
  const button = event.target.closest('[data-page]');
  if (button) location.hash=button.dataset.page;
};
$('#view').onclick=event=>{
  const button = event.target.closest('button');
  if (!button) return;
  if (button.hasAttribute('data-retry-sync')) { void refresh(); return; }
  if (button.dataset.openPage) { location.hash = button.dataset.openPage; return; }
  if (button.hasAttribute('data-bank-transfer')) { openBankTransfer(); return; }
  if (button.hasAttribute('data-bank-out')) { openBankTransfer(true); return; }
  if (button.hasAttribute('data-debt-chat')) { openDebtChat(); return; }
  if (button.hasAttribute('data-card-add')) { openAddCard(); return; }
  if (button.hasAttribute('data-refresh-cdi')) { void fetchCdiHistory(true); return; }
  if (button.dataset.investment || button.hasAttribute('data-investment-add')) {
    openInvestment(button.dataset.investment);
    return;
  }
  const {add,edit:editId,toggle,period:nextPeriod,bankId:accountId,cardLimit,cardPurchase}=button.dataset;
  if (cardLimit) { openCardLimit(cardFor(cardLimit)); return; }
  if (cardPurchase) { openPurchase(cardFor(cardPurchase)); return; }
  if (accountId || button.hasAttribute('data-bank-add')) {
    openBankEditor(accountId);
    return;
  }
  if (button.hasAttribute('data-connect')) $('#settings').click();
  if (add) openEditor(null,add);
  if (editId) {
    const row = data.rows.find(row=>row.id===editId);
    if (row) openEditor(row,row.type);
  }
  if (toggle) void save(data.rows.map(row=>row.id===toggle ? {...row,paid:!row.paid} : row),{incomeIds:[toggle]});
  if (nextPeriod) {period=nextPeriod;render();}
};
function updateConfig() {
  const form = $('#connection');
  form.elements.endpoint.value=connection?.endpoint || '';
  form.elements.key.value=connection?.key || '';
  $('#shareLink').hidden=$('#disconnect').hidden=!connection;
}
$('#settings').onclick=()=>{updateConfig();$('#config').showModal();};
const syncStatus = value => {$('#connectionStatus').textContent=value;};
async function connect(target, fromInvite = false) {
  if (busy) {
    syncStatus('Já estou buscando suas contas. Aguarde um instante.');
    return;
  }
  if (!endpointValid(target.endpoint) || !/^[a-zA-Z0-9_-]{24,128}$/.test(target.key)) {
    syncStatus('Confira o link ou a chave de acesso.');
    return;
  }
  busy=true;
  syncStatus('Buscando suas contas…');
  if ($('#useInvite')) $('#useInvite').textContent='Conectando…';
  try {
    let result=await readRemote(target,()=>syncStatus('O Apps Script demorou. Tentando mais uma vez…'));
    if (!result.ok) throw new Error(result.error);
    if (!fromInvite && !result.data.rows.some(row=>!metadataIds.has(row.id)) && data.rows.length && confirm('Enviar os lançamentos deste aparelho para a conta compartilhada?')) {
      result=await api(target,{action:'save',revision:result.data.revision,rows:[...data.rows,...result.data.rows.filter(row=>metadataIds.has(row.id))]});
      if (!result.ok) throw new Error(result.error || 'A conta mudou. Tente novamente.');
    } else if (data.rows.length && (!connection || target.endpoint!==connection.endpoint) &&
      !confirm('Carregar as contas compartilhadas neste aparelho?')) {
      syncStatus('Conexão cancelada.');
      return;
    }
    const months=[...new Set(result.data.rows.filter(row=>!metadataIds.has(row.id)).map(row=>row.date.slice(0,7)))].sort();
    if (!months.includes(month) && months.length) month=months.find(candidate=>candidate>=month) || months.at(-1);
    syncState='Sincronizado';
    setConnection({endpoint:target.endpoint,key:target.key});
    await setData(result.data);
    updateConfig();
    syncStatus('Contas sincronizadas.');
    message('');
    if (fromInvite) {
      history.replaceState(null,'','#inicio');
      if ($('#inviteInput')) $('#inviteInput').value='';
      else $('#inviteForm')?.reset();
      $('#config').close();
      render();
    }
  } catch(error) {
    const detail = error.name==='AbortError' ? 'O Apps Script demorou demais para responder.' :
      error.name==='TypeError' ? 'O navegador não conseguiu acessar o Apps Script.' :
      error.name==='SyntaxError' ? 'O Google devolveu uma página em vez dos dados.' :
      error.message || 'Falha ao carregar as contas.';
    syncStatus(detail);
  } finally {
    busy=false;
    if ($('#useInvite')) $('#useInvite').textContent='Usar link de acesso';
  }
}
function parseInvite(value) {
  try {
    const url=new URL(value.trim(),location.href);
    const fields=new URLSearchParams(url.hash.slice(1));
    const endpoint=fields.get('endpoint');
    const key=fields.get('key');
    return endpoint && key ? {endpoint,key} : null;
  } catch {return null;}
}
$('#connection').onsubmit=event=>{
  event.preventDefault();
  const fields=new FormData(event.currentTarget);
  void connect({endpoint:fields.get('endpoint').trim(),key:fields.get('key').trim()});
};
function useInvite(value) {
  const target=parseInvite(value);
  if (!target) return syncStatus('O link veio incompleto. No PC, copie pelo botão Copiar link de acesso.');
  void connect(target,true);
}
$('#useInvite')?.addEventListener('click',()=>{
  const input=$('#inviteInput');
  input.blur();
  useInvite(input.value);
});
$('#inviteInput')?.addEventListener('keydown',event=>{
  if (event.key!=='Enter') return;
  event.preventDefault();
  $('#useInvite').click();
});
$('#inviteForm')?.addEventListener('submit',event=>{
  event.preventDefault();
  useInvite(new FormData(event.currentTarget).get('invite'));
});
$('#shareLink').onclick=async ()=>{
  if (!connection) return;
  const url=new URL('./?v=4',location.href);
  url.hash=new URLSearchParams({endpoint:connection.endpoint,key:connection.key}).toString();
  try {await navigator.clipboard.writeText(url.href);syncStatus('Link compartilhado copiado. Ele abre os dados sincronizados.');}
  catch {prompt('Copie o link de acesso',url.href);}
};
$('#disconnect').onclick=()=>{
  if (busy) return;
  setConnection(null);syncState='Neste aparelho';render();updateConfig();syncStatus('Desconectado. A cópia neste aparelho foi mantida.');
};
function createBackupFile() {
  const snapshot = {format:'em-ordem-guilherme-backup',version:1,rows:data.rows,
    details:{banks,transfers,investments,limits,customCards,incomeCredits,cardBrands}};
  return new File([JSON.stringify(snapshot,null,2)],'em-ordem-backup-'+today()+'.json',{type:'application/json'});
}
function downloadBackup(file) {
  const url=URL.createObjectURL(file);
  const link=document.createElement('a');
  link.href=url;link.download=file.name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),10000);
}
$('#export').onclick=()=>downloadBackup(createBackupFile());
$('#emailBackup').onclick=async ()=>{
  const file=createBackupFile(), help=$('#emailBackupHelp');
  help.hidden=true;
  try {
    if (navigator.canShare?.({files:[file]})) {
      await navigator.share({files:[file],title:'Backup do Em Ordem'});
      return;
    }
  } catch(error) {
    if(error.name==='AbortError') return;
  }
  downloadBackup(file);
  help.hidden=false;
};
function validRows(rows) {
  return Array.isArray(rows) && rows.length<=10000 && new Set(rows.map(row=>row?.id)).size===rows.length &&
    rows.every(row=>row && /^[\w-]{1,100}$/.test(row.id) && ['debt','income'].includes(row.type) &&
      typeof row.name==='string' && row.name.trim() && row.name.length<=120 &&
      Number.isSafeInteger(row.amount) && row.amount>0 && /^\d{4}-\d{2}-\d{2}$/.test(row.date) &&
      Number.isInteger(row.current) && Number.isInteger(row.total) && row.current>=1 && row.current<=row.total && row.total<=120 && typeof row.paid==='boolean');
}
function validateBackupDetails(details) {
  const id = v=>typeof v==='string' && /^[\w-]{1,100}$/.test(v);
  const label = v=>typeof v==='string' && v.length<=120;
  const map = v=>v && Object.getPrototypeOf(v)===Object.prototype;
  const dated = v=>typeof v==='string' && Number.isFinite(Date.parse(v));
  const appearance = a=>a==null || (map(a) &&
    (!a.color || validBrandColor(a.color)) && (!a.logo || validBrandLogo(a.logo)));
  return map(details) &&
    Array.isArray(details.banks) && details.banks.every(b=>b && id(b.id)&&label(b.name)&&Number.isSafeInteger(b.amount)&&dated(b.updatedAt)&&appearance(b.appearance)) &&
    Array.isArray(details.transfers) && details.transfers.every(t=>t && label(t.from)&&label(t.to)&&dated(t.date)&&Number.isSafeInteger(t.amount)) &&
    Array.isArray(details.investments) && details.investments.every(validInvestment) &&
    Array.isArray(details.customCards) && details.customCards.every(c=>c && id(c.id)&&label(c.name)&&/^(0[1-9]|[12][0-9]|3[01])$/.test(c.day)&&(c.limit==null||Number.isSafeInteger(c.limit))) &&
    map(details.limits) && Object.values(details.limits).every(v=>v==null || Number.isSafeInteger(v)) &&
    map(details.cardBrands) && Object.values(details.cardBrands).every(appearance) &&
    map(details.incomeCredits) && Object.values(details.incomeCredits).every(c=>c && id(c.account)&&Number.isSafeInteger(c.amount));
}
async function importBackup(text) {
  if (text.length>5000000) throw Error('Arquivo grande demais.');
  const snapshot = JSON.parse(text);
  const incoming = snapshot.rows;
  if (snapshot.format==='em-ordem-guilherme-backup') {
    if (snapshot.version!==1 || !validRows(incoming) || incoming.some(row=>metadataIds.has(row.id)) ||
        !validateBackupDetails(snapshot.details)) throw Error('Backup completo inválido.');
    if ((data.rows.length || metadata.length) && !confirm('Restaurar este backup e substituir os dados deste aparelho?')) return false;
    if (busy || connection) throw Error('Não foi possível restaurar os dados neste momento.');
    const next = {rows:[...incoming,...detailsMetadata(snapshot.details)],revision:data.revision+1};
    localStorage.setItem(storage,JSON.stringify(next));
    applySyncedData(next);
    render();
    syncStatus('Backup completo restaurado.');
    return true;
  }
  if (!validRows(incoming)) throw new Error('Arquivo de dados inválido.');
  const ids = new Set(data.rows.map(row=>row.id));
  const additions = incoming.filter(row=>!metadataIds.has(row.id) && !ids.has(row.id));
  if (additions.length && !await save([...data.rows,...additions])) {
    syncStatus('Não foi possível salvar a importação.');
    return false;
  }
  if (additions.some(row=>row.date.startsWith('2026-12'))) {
    month='2026-12';
    render();
  }
  syncStatus(additions.length+' lançamentos importados.');
  return true;
}
$('#import').onchange=async event=>{
  try {
    const file=event.currentTarget.files[0];
    if (file) await importBackup(await file.text());
  } catch(error) {syncStatus(error.message);}
  finally {$('#import').value='';}
};
$('#pasteBackup')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  try {
    if (await importBackup(form.elements.backup.value)) form.reset();
  } catch(error) {syncStatus(error.message);}
});
const invite=null;
if (invite) {
  updateConfig();
  const input=$('#inviteInput') || $('#inviteForm')?.elements?.invite;
  if (input) input.value=location.href;
  $('#config').showModal();
  void connect(invite,true);
}
window.addEventListener('hashchange',render);
document.addEventListener('visibilitychange',()=>{
  if (document.hidden) return;
  void refresh();
  if (page==='investimentos') void fetchCdiHistory();
});
setInterval(()=>{if (!document.hidden && !document.querySelector('dialog[open]')) void refresh();},30000);
render();
void refresh();
if ('serviceWorker' in navigator) {
  const worker = navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(()=>null);
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden) return;
    void worker.then(registration=>registration?.update()).catch(()=>{});
  });
}
$('#reloadApp')?.addEventListener('click',()=>{
  const url = new URL(location.href);
  url.searchParams.set('recarregar',String(Date.now()));
  location.replace(url.href);
});
