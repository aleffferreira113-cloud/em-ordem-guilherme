'use strict';

const importPhotoReader = {
  worker: ['tesseract.js@6.0.1/dist/worker.min.js','sha384-Xz8ctHtZgH/eWwOqd6igOU/kepnilz4dowW84REE2KL9DtDbxEnd/xxYhzBhNCzd'],
  core: ['tesseract.js-core@6.0.0/tesseract-core-lstm.wasm.js','sha384-lWCMZAMtmOXuoKarpaWpLArXiQPvYZg+0fqxA+vFgnwbHhJaHuJpK/DrhhbEPgVA'],
  language: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/por@1.0.0/4.0.0_best_int'
};
let photoLibrary;
function loadPhotoLibrary() {
  if (!photoLibrary) photoLibrary = new Promise((resolve,reject)=>{
    const script = document.createElement('script');
    script.src = 'vendor/tesseract/tesseract.min.js?v=3';
    script.onload = resolve;
    script.onerror = ()=>{photoLibrary=null;script.remove();reject(Error('Não consegui carregar a leitura de imagens.'));};
    document.head.append(script);
  });
  return photoLibrary;
}

async function loadPhotoCode([path,integrity]) {
  for (const host of ['https://cdn.jsdelivr.net/npm/','https://unpkg.com/']) {
    try {
      const response = await fetch(host+path,{integrity,credentials:'omit',signal:AbortSignal.timeout(18000)});
      if (response.ok) return URL.createObjectURL(new Blob([await response.arrayBuffer()],{type:'application/javascript'}));
    } catch {}
  }
  throw Error('Não consegui baixar o leitor de imagens. Confira a conexão e tente de novo.');
}

async function openPhotoReader(status) {
  await loadPhotoLibrary();
  const results = await Promise.allSettled([loadPhotoCode(importPhotoReader.worker),loadPhotoCode(importPhotoReader.core)]);
  const urls = results.filter(item=>item.status==='fulfilled').map(item=>item.value);
  const startupError = results.find(item=>item.status==='rejected');
  let timer;
  try {
    if (startupError) throw startupError.reason;
    const [workerPath,core] = urls;
    return await new Promise((resolve,reject)=>{
      timer = setTimeout(()=>reject(Error('O leitor demorou para iniciar. Tente novamente.')),25000);
      Tesseract.createWorker('por',1,{
        workerPath,workerBlobURL:false,corePath:core+'#core.js',langPath:importPhotoReader.language,
        logger:progress=>{
          if (progress.status==='recognizing text') status('Lendo texto do print… '+Math.round(progress.progress*100)+'%');
        },
        errorHandler:()=>reject(Error('Não consegui iniciar o leitor de imagens.'))
      }).then(resolve,reject);
    });
  } finally {
    clearTimeout(timer);
    urls.forEach(url=>URL.revokeObjectURL(url));
  }
}

async function bankPrintImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (image.naturalWidth*image.naturalHeight>26000000) throw Error('O print é grande demais.');
    const canvas = document.createElement('canvas');
    const scale = Math.min(1,2400/Math.max(image.naturalWidth,image.naturalHeight));
    canvas.width = Math.max(1,Math.round(image.naturalWidth*scale));
    canvas.height = Math.max(1,Math.round(image.naturalHeight*scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    return canvas;
  } finally { URL.revokeObjectURL(url); }
}

function printAmounts(line) {
  return Array.from(line.matchAll(/(?<![\d.,])(?:[-−–]\s*)?(?:R\$\s*)?(?:[-−–]\s*)?(?:\d{1,3}(?:[. ]\d{3})+|\d+),\d{2}(?!\d)/gi),match=>{
    const raw = match[0].trim();
    const negative = /[-−–]/.test(raw);
    return {amount:parseCardAmount(raw.replace(/[-−–R$\s]/gi,''))*(negative?-1:1),raw,index:match.index};
  }).filter(item=>Number.isFinite(item.amount));
}

function printBalance(text) {
  const lines = text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  const matches = lines.flatMap((line,index)=>{
    const normalized = normalizeBrand(line);
    if (!/^(?:saldo\b|disponivel (?:na|em) conta\b|dinheiro disponivel\b)/.test(normalized) ||
        /\b(anterior|inicial|bloqueado|limite|investimento|investido|futuro|projetado|retido)\b/.test(normalized)) return [];
    const same = printAmounts(line);
    const next = printAmounts(lines[index+1] ?? '');
    const candidates = same.length ? same : next.filter(item=>item.raw.trim()===(lines[index+1] ?? '').trim());
    if (candidates.length!==1) return [];
    const priority = /\b(em conta|da conta|disponivel|atual)\b/.test(normalized) ? 2 : 1;
    return [{amount:candidates[0].amount,priority}];
  });
  if (!matches.length) return null;
  const priority = Math.max(...matches.map(item=>item.priority));
  const best = new Set(matches.filter(item=>item.priority===priority).map(item=>item.amount));
  return best.size===1 ? [...best][0] : null;
}

const printMonths = 'jan fev mar abr mai jun jul ago set out nov dez'.split(' ');
function printDate(line) {
  const numeric = /\b([\do]{1,2})[/.]([\do]{1,2})[/.](2[0o][\do]{2})\b/i.exec(line);
  const named = /\b([\do]{1,2})\s+(?:de\s+)?([a-zç]{3,9})\.?\s+(?:de\s+)?(2[0o][\do]{2})\b/i.exec(line);
  const parsed = numeric ?? named;
  if (!parsed) return null;
  const digits = value=>value.replace(/o/gi,'0');
  const number = numeric ? Number(digits(parsed[2])) : printMonths.indexOf(normalizeBrand(parsed[2]).slice(0,3))+1;
  const date = digits(parsed[3])+'-'+String(number).padStart(2,'0')+'-'+digits(parsed[1]).padStart(2,'0');
  return number && validPrintDate(date) ? {date,raw:parsed[0]} : null;
}
function validPrintDate(date) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date)) return false;
  const value = new Date(date+'T12:00:00Z');
  return !isNaN(value.getTime()) && value.toISOString().slice(0,10)===date;
}

function printOutflows(text) {
  const lines = text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  const rows = [];
  let date = '';
  let pending = [];
  let incomingSection = false;
  for (let line of lines) {
    const heading = printDate(line);
    if (heading) {
      date = heading.date;
      line = line.replace(heading.raw,'').trim();
      pending = [];
      incomingSection = false;
    }
    if (!line) continue;
    const normalized = normalizeBrand(line);
    if (/^(entradas|creditos|recebimentos)$/.test(normalized)) { incomingSection=true;pending=[];continue; }
    if (/^(saidas|debitos|pagamentos)$/.test(normalized)) { incomingSection=false;pending=[];continue; }
    if (/^(saldo|limite|rendimentos?|investimentos?)( |$)/.test(normalized)) { pending=[];continue; }
    const values = printAmounts(line);
    if (!values.length) {
      if (!/^\d{1,2}:\d{2}$/.test(line)) pending = [...pending.slice(-3),line];
      continue;
    }
    const before = values.length===1 ? line.slice(0,values[0].index).trim() : '';
    const context = [...pending,...(before ? [before] : [])];
    pending = [];
    if (values.length!==1 || incomingSection) continue;
    const label = normalizeBrand(context.join(' '));
    if (/\b(recebid[oa]|entrada|estorno|devoluca[oa]|agendad[oa]|agendamento|cancelad[oa]|limite|fatura|investimentos?)\b/.test(label)) continue;
    const outgoing = /\b(enviad[oa]|pagament[oa]|pag[oa]|debit[oa]|said[ao]|compra no debito|saque|tarifa)\b/.test(label);
    if (!outgoing && values[0].amount>=0) continue;
    const amount = Math.abs(values[0].amount);
    if (!amount) continue;
    const kind = /\bpix\b/.test(label) ? 'pix' : 'out';
    const description = context.filter(item=>!/^valor\b/i.test(item)).slice(-2).join(' · ').slice(0,120);
    rows.push({date,amount,kind,description:description || (kind==='pix' ? 'Pix enviado' : 'Saída do extrato')});
  }
  if (!rows.length && /comprovante/.test(normalizeBrand(text))) {
    const content = normalizeBrand(text);
    const amountAt = lines.findIndex(line=>/^valor(?:\s+(?:da transfer[êe]ncia|do pix))?\s*$/i.test(line));
    const amounts = printAmounts(lines[amountAt+1] ?? '');
    if (amountAt>=0 && amounts.length===1 && amounts[0].amount>0 &&
        /\borigem\b/.test(content) && /\bdestino\b/.test(content) &&
        /\bpix\b/.test(content) && !/\b(recebid[oa]|agendamento|agendad[oa]|estorno|cancelad[oa])\b/.test(content)) {
      const destination = lines.findIndex(line=>/^destino$/i.test(line));
      const name = destination<0 ? -1 : lines.findIndex((line,i)=>i>destination && i<destination+6 && /^nome$/i.test(line));
      rows.push({date,amount:amounts[0].amount,kind:'pix',description:name<0 ? 'Pix enviado' : lines[name+1]?.slice(0,120) || 'Pix enviado'});
    }
  }
  return rows;
}

function suggestPrintAccount(filename,text,accounts) {
  const filenameWords = ' '+normalizeBrand(filename.replace(/\.[^.]+$/,''))+' ';
  const heading = ' '+normalizeBrand(text.split(/\r?\n/).filter(line=>line.trim()).slice(0,6).join(' '))+' ';
  const lookup = words=>accounts.filter(bank=>{
    const bankName=normalizeBrand(bank.name);
    const brand=brandFor(bank.name,bank.appearance).brand;
    return [bankName,normalizeBrand(brand?.label ?? '')].some(name=>name.length>=3 && words.includes(' '+name+' '));
  });
  const named = lookup(filenameWords);
  const found = named.length ? named : lookup(heading);
  return found.length===1 ? found[0].id : accounts.length===1 ? accounts[0].id : '';
}
function previewPrintAmount(cents) {
  return Number.isFinite(cents) ? (cents/100).toFixed(2).replace('.',',') : '';
}
function previousPrintOutflow(record,account) {
  return transfers.some(item=>item.sourceKey===record.sourceKey ||
    (item.date===record.date && item.amount===record.amount &&
      (item.fromId ? item.fromId===account.id : normalizeBrand(item.from)===normalizeBrand(account.name))));
}

const bankImportForm = $('#bankImportForm');
let printBatch = [];
let printSession = 0;
const bankImportStatus = value=>{$('#bankImportStatus').textContent=value;};
const bankImportError = value=>{$('#bankImportError').textContent=value;};

function resetBankImport() {
  printSession++;
  printBatch = [];
  $('#bankImportPreview').replaceChildren();
  $('#saveBankImport').hidden = true;
  bankImportStatus('');
  bankImportError('');
}
$('#openBankImport').addEventListener('click',()=>{
  if (!banks.length) {
    $('#debtChatError').textContent = 'Cadastre uma conta em Bancos para importar os prints.';
    return;
  }
  $('#debtChat').close();
  bankImportForm.reset();
  resetBankImport();
  $('#bankImport').showModal();
});
$('#bankImport').addEventListener('close',resetBankImport);
bankImportForm.elements.files.addEventListener('change',resetBankImport);
bankImportForm.elements.mode.addEventListener('change',resetBankImport);

function renderBankImport(mode) {
  const options = '<option value="">Escolha a conta</option>'+banks.map(bank=>'<option value="'+escape(bank.id)+'">'+escape(bank.name)+'</option>').join('');
  $('#bankImportPreview').innerHTML = printBatch.map((file,index)=>{
    const amounts = mode==='balances'
      ? '<label class="check"><input type="checkbox" data-print-include-balance '
        +(file.balance!==null && !file.lowConfidence?'checked':'')+'> Atualizar este saldo</label>'
        +'<label>Saldo encontrado <input data-print-balance inputmode="text" maxlength="22" value="'+previewPrintAmount(file.balance)+'" placeholder="Saldo não identificado"></label>'
        +'<p class="note" data-print-current></p>'
      : '<label class="check"><input type="checkbox" data-print-debit checked> Descontar as saídas do saldo</label>'
        +file.outflows.map((row,i)=>'<fieldset data-print-row="'+i+'"><label class="check"><input type="checkbox" data-print-include '
          +(!file.lowConfidence?'checked':'')+'> Incluir '+(row.kind==='pix'?'Pix':'saída')+'</label>'
          +'<label>Descrição <input data-print-description maxlength="120" value="'+escape(row.description)+'"></label>'
          +'<div class="fields"><label>Valor em reais <input data-print-amount inputmode="decimal" value="'+previewPrintAmount(row.amount)+'"></label>'
          +'<label>Data <input data-print-date type="date" value="'+escape(row.date)+'" max="'+today()+'"></label></div>'
          +'<p class="note" data-print-duplicate hidden>Possível duplicata. Revise antes de incluir.</p></fieldset>').join('')
        +(!file.outflows.length?'<p class="note">Nenhuma saída identificada neste arquivo.</p>':'');
    return '<fieldset data-print-file="'+index+'"><legend>'+escape(file.name)+'</legend>'
      +'<label>Conta <select data-print-account>'+options+'</select></label>'
      +(file.lowConfidence ? '<p class="note">Alguns números podem ter sido lidos incorretamente. Confira com o print.</p>' : '')
      +amounts+'</fieldset>';
  }).join('');
  for (const block of $('#bankImportPreview').querySelectorAll('[data-print-file]')) {
    block.querySelector('[data-print-account]').value = printBatch[Number(block.dataset.printFile)].account;
  }
  flagPrintDuplicates();
  $('#saveBankImport').hidden = !printBatch.length || (mode==='outgoing' && !printBatch.some(file=>file.outflows.length));
}

function flagPrintDuplicates() {
  const seen = new Set();
  let foundNew = false;
  for (const block of $('#bankImportPreview').querySelectorAll('[data-print-file]')) {
    const file = printBatch[Number(block.dataset.printFile)];
    const account = banks.find(item=>item.id===block.querySelector('[data-print-account]').value);
    const current = block.querySelector('[data-print-current]');
    if (current) {
      const alreadyApplied=account?.lastBalancePrint===file.hash;
      const include=block.querySelector('[data-print-include-balance]');
      include.disabled=alreadyApplied;
      if (alreadyApplied) {foundNew ||= include.checked;include.checked=false;}
      current.textContent=alreadyApplied ? 'Este print já foi usado nesta conta.'
        : account ? 'Saldo registrado no Em Ordem '+money(account.amount) : '';
    }
    for (const element of block.querySelectorAll('[data-print-row]')) {
      const index = Number(element.dataset.printRow);
      const sourceKey = file.hash+'-'+index;
      const date = element.querySelector('[data-print-date]').value;
      const amount = parseCardAmount(element.querySelector('[data-print-amount]').value);
      const key = JSON.stringify([account?.id,date,amount]);
      const exact = transfers.some(item=>item.sourceKey===sourceKey);
      const duplicate = exact || (account && validPrintDate(date) && amount>0 &&
        (seen.has(key) || previousPrintOutflow({date,amount,sourceKey},account)));
      const include = element.querySelector('[data-print-include]');
      const warning = element.querySelector('[data-print-duplicate]');
      const known = element.dataset.duplicateKey===key;
      if (duplicate && (!known || exact)) {foundNew ||= include.checked;include.checked=false;}
      element.dataset.duplicateKey = duplicate ? key : '';
      warning.hidden = !duplicate;
      if (exact) warning.textContent = 'Este lançamento do mesmo arquivo já foi importado.';
      include.disabled = exact;
      if (account && validPrintDate(date) && amount>0) seen.add(key);
    }
  }
  return foundNew;
}
$('#bankImportPreview').addEventListener('input',flagPrintDuplicates);

$('#readBankImport').addEventListener('click',async event=>{
  const button = event.currentTarget;
  if (button.disabled) return;
  resetBankImport();
  const session = printSession;
  const mode = bankImportForm.elements.mode.value;
  const files = Array.from(bankImportForm.elements.files.files);
  if (!files.length || files.length>4 || files.some(file=>file.size>7000000 ||
      !(/\.(?:png|jpe?g|webp|txt)$/i.test(file.name)))) {
    bankImportError('Selecione de 1 a 4 arquivos PNG, JPG, WebP ou TXT de até 7 MB cada.');
    return;
  }
  button.disabled = true;
  const status = text=>{if (session===printSession) bankImportStatus(text);};
  const results = [];
  const errors = [];
  let reader;
  let readerFailure;
  try {
    for (const [i,file] of files.entries()) {
      if (session!==printSession) return;
      status('Lendo arquivo '+(i+1)+' de '+files.length+'…');
      try {
        let text;
        let lowConfidence = false;
        const digest = await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
        const hash = Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
        if (results.some(item=>item.hash===hash)) continue;
        if (/\.txt$/i.test(file.name)) text = await file.text();
        else {
          if (readerFailure) throw readerFailure;
          if (!reader) {
            try {reader = await openPhotoReader(status);}
            catch(error) {readerFailure=error;throw error;}
          }
          const result = await reader.recognize(await bankPrintImage(file));
          text = result.data.text;
          lowConfidence = result.data.confidence<65;
        }
        const outflows = mode==='outgoing' ? printOutflows(text) : [];
        if (outflows.length>50) throw Error('Divida o arquivo em extratos menores, com até 50 saídas.');
        results.push({hash,name:file.name,account:suggestPrintAccount(file.name,text,banks),
          balance:mode==='balances' ? printBalance(text) : null,outflows,lowConfidence});
      } catch(error) { errors.push(file.name+' · '+(error.message || 'Não consegui ler o arquivo.')); }
    }
    if (session!==printSession) return;
    printBatch = results;
    renderBankImport(mode);
    status(results.length ? 'Confira os dados abaixo antes de salvar.' : '');
    bankImportError(errors.join('\n'));
  } finally {
    if (reader) await reader.terminate();
    button.disabled = false;
  }
});

function bankPrintChanges(mode,blocks) {
  const balances = new Map();
  const debits = new Map();
  const records = [];
  for (const block of blocks) {
    const file = printBatch[Number(block.dataset.printFile)];
    const selected = block.querySelector('[data-print-account]').value;
    const account = banks.find(item=>item.id===selected);
    if (mode==='balances') {
      if (!block.querySelector('[data-print-include-balance]').checked) continue;
      const value=block.querySelector('[data-print-balance]').value.trim();
      const negative = /^-/.test(value);
      const balance = parseCardAmount(value.replace(/^-/,''));
      if (!account || !Number.isFinite(balance)) throw Error('Confira a conta e o saldo de '+file.name+'.');
      if (balances.has(account.id)) throw Error('Escolha apenas um saldo por conta no lote.');
      if (account.lastBalancePrint===file.hash) throw Error('Este print já foi usado em '+account.name+'.');
      balances.set(account.id,{amount:balance*(negative?-1:1),lastBalancePrint:file.hash});
      continue;
    }
    const chosen = [...block.querySelectorAll('[data-print-row]')].filter(row=>row.querySelector('[data-print-include]').checked);
    if (!chosen.length) continue;
    if (!account) throw Error('Escolha a conta de origem de '+file.name+'.');
    const deduct = block.querySelector('[data-print-debit]').checked;
    for (const row of chosen) {
      const index = Number(row.dataset.printRow);
      const amount = parseCardAmount(row.querySelector('[data-print-amount]').value);
      const date = row.querySelector('[data-print-date]').value;
      const description = row.querySelector('[data-print-description]').value.trim();
      const sourceKey = file.hash+'-'+index;
      if (!amount || !Number.isFinite(amount) || !validPrintDate(date) || date>today() || !description || description.length>120) {
        throw Error('Confira a data, a descrição e o valor das saídas selecionadas.');
      }
      if (transfers.some(item=>item.sourceKey===sourceKey) || records.some(item=>item.sourceKey===sourceKey)) {
        throw Error('Um lançamento desse arquivo já foi importado.');
      }
      records.push({from:account.name,fromId:account.id,to:description,description,date,amount,kind:file.outflows[index].kind,sourceKey});
      if (deduct) debits.set(account.id,(debits.get(account.id) ?? 0)+amount);
    }
  }
  if (!balances.size && !records.length) throw Error('Selecione pelo menos uma movimentação ou saldo para salvar.');
  const updatedAt = new Date().toISOString();
  const next = banks.map(bank=>{
    const balance = balances.get(bank.id);
    if (balance) return {...bank,...balance,updatedAt};
    return debits.has(bank.id) ? {...bank,amount:bank.amount-debits.get(bank.id),updatedAt} : bank;
  });
  return {banks:next,transfers:[...transfers,...records]};
}

bankImportForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const button = $('#saveBankImport');
  if (button.disabled || button.hidden) return;
  bankImportError('');
  if (flagPrintDuplicates()) {bankImportError('Encontrei possíveis duplicatas. Revise a seleção.');return;}
  const mode = bankImportForm.elements.mode.value;
  button.disabled=true;
  try {
    const updates = bankPrintChanges(mode,$('#bankImportPreview').querySelectorAll('[data-print-file]'));
    await updateDetails(updates);
    $('#bankImport').close();
    location.hash = 'bancos';
    render();
    message(mode==='balances' ? 'Saldos atualizados.' : 'Saídas importadas para o histórico.');
  } catch(error) {
    bankImportError(error.message || 'Não foi possível sincronizar.');
    flagPrintDuplicates();
  } finally { button.disabled=false; }
});
