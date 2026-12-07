function configurar() {
  const p=PropertiesService.getScriptProperties();
  let key=p.getProperty('GUILHERME_KEY');
  if (!key) {key=(Utilities.getUuid()+Utilities.getUuid()).replace(/-/g,'');p.setProperty('GUILHERME_KEY',key);}
  console.log('Chave do acesso: '+key);
}
function doGet(){return json_({app:'Em Ordem',ok:true});}
function json_(x){return ContentService.createTextOutput(JSON.stringify(x)).setMimeType(ContentService.MimeType.JSON);}
function doPost(e){
  try{
    const raw=e.postData.contents;
    if(raw.length>8000) throw Error('Pedido muito grande.');
    const q=JSON.parse(raw), p=PropertiesService.getScriptProperties();
    const key=p.getProperty('GUILHERME_KEY');
    if(!key || key!==q.key) throw Error('Link de acesso inválido.');
    if(q.path==='debts')return json_(debts_(p,q.input));
    if(q.path==='banks')return json_(banks_(p,q.input));
    throw Error('Operação inválida.');
  }catch(error){return json_({error:error.message||'Operação indisponível.'});}
}
function debts_(p,input){
  const lock=LockService.getScriptLock();
  lock.waitLock(8000);
  try{
    if(input){
      const {id,name,amount,due,paid,action}=input;
      if(!uuid_(id))throw Error('Registro inválido.');
      if(action==='remove')p.deleteProperty('DEBT_'+id);
      else {
        if(action!=='save'||typeof name!=='string'||!name.trim()||name.length>120||!Number.isSafeInteger(amount)||amount<=0||amount>99999999999||
           typeof paid!=='boolean'||!/^20\d\d-\d\d-\d\d$/.test(due)||!Number.isFinite(Date.parse(due))||!new Date(due).toISOString().startsWith(due))throw Error('Confira a dívida.');
        p.setProperty('DEBT_'+id,JSON.stringify({id,name:name.trim(),amount,due,paid}));
      }
      return {ok:true};
    }
    return Object.entries(p.getProperties()).filter(([k])=>k.startsWith('DEBT_')).map(([,v])=>JSON.parse(v)).sort((a,b)=>a.due.localeCompare(b.due));
  }finally{lock.releaseLock();}
}
function uuid_(x){return typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);}
function pluggy_(path,method,key,data){
  const res=UrlFetchApp.fetch('https://api.pluggy.ai'+path,{method,followRedirects:false,muteHttpExceptions:true,
    headers:key?{'X-API-KEY':key}:{},...(data?{contentType:'application/json',payload:JSON.stringify(data)}:{})});
  const status=res.getResponseCode();
  if(status<200||status>=300)throw Error(status===409||status===429?'Atualização limitada. Tente mais tarde.':'A Pluggy não concluiu a operação.');
  return res.getContentText()?JSON.parse(res.getContentText()):{};
}
function banks_(p,input){
  const clientId=p.getProperty('PLUGGY_CLIENT_ID'),clientSecret=p.getProperty('PLUGGY_CLIENT_SECRET');
  const ready=!!(clientId&&clientSecret), rows=Object.entries(p.getProperties()).filter(([k])=>k.startsWith('BANK_')).map(([,v])=>JSON.parse(v));
  if(!input&&(!ready||!rows.length))return {ready,items:[]};
  if(!ready)throw Error('Open Finance aguardando configuração da Pluggy.');
  const key=pluggy_('/auth','post',null,{clientId,clientSecret}).apiKey;
  if(!key)throw Error('A Pluggy não autorizou a integração.');
  const ref=Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,p.getProperty('GUILHERME_KEY'))).replace(/=+$/,'');
  const get=(path)=>pluggy_(path,'get',key);
  const item=(id)=>{
    const x=get('/items/'+id);
    if(x.id!==id||x.clientUserId!==ref||x.connector?.isOpenFinance!==true||x.connector.isSandbox)throw Error('Conexão inválida.');
    return x;
  };
  const accounts=(id)=>get('/accounts?itemId='+id).results.filter(x=>x.type==='BANK'&&(!x.itemId||x.itemId===id)).map(({id,name,balance,currencyCode})=>({id,name,balance,currencyCode}));
  if(!input)return {ready,items:rows.map(row=>{try{const x=item(row.id);return {...row,status:x.status,synced:x.lastUpdatedAt,accounts:accounts(row.id)};}catch{return {...row,status:'UNAVAILABLE',accounts:[]};}})};
  const {action,itemId,accountId}=input;
  const token=(id)=>pluggy_('/connect_token','post',key,{...(id?{itemId:id}:{}),options:{clientUserId:ref,avoidDuplicates:true}});
  if(action==='connect'){
    const connectorIds=get('/connectors?countries=BR&isOpenFinance=true').results.filter(x=>x.isOpenFinance===true&&!x.isSandbox).map(x=>x.id);
    if(!connectorIds.length)throw Error('Nenhum conector regulado disponível.');
    return {...token(),connectorIds};
  }
  if(!uuid_(itemId))throw Error('Conexão inválida.');
  if(action==='attach'){
    const x=item(itemId);
    p.setProperty('BANK_'+itemId,JSON.stringify({id:itemId,name:x.connector.name}));
    return {ok:true};
  }
  if(!rows.some(x=>x.id===itemId))throw Error('Conexão inválida.');
  item(itemId);
  if(action==='renew')return token(itemId);
  if(action==='refresh'){pluggy_('/items/'+itemId,'patch',key,{});return {ok:true};}
  if(action==='disconnect'){pluggy_('/items/'+itemId,'delete',key);p.deleteProperty('BANK_'+itemId);return {ok:true};}
  if(action==='transactions'&&uuid_(accountId)&&accounts(itemId).some(x=>x.id===accountId))
    return get('/transactions?accountId='+accountId+'&pageSize=25').results.map(({id,description,amount,date,currencyCode})=>({id,description,amount,date,currencyCode}));
  throw Error('Operação indisponível.');
}
