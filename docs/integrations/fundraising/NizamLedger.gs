/**
 * Same-project import preparation. Add to the EXISTING fundraising project.
 * No new Apps Script project and no changes to the original donation reader.
 *
 * Run configureNizamLedger_ only in the editor, after reviewing the workbook.
 * It creates empty mapping/audit tabs and a separate server bridge secret;
 * it DOES NOT enable imports or modify the Donations sheet.
 *
 * The server must verify Nizam's original signature and normalize each
 * donation/refund line before POSTing. This is NOT a Nizam signature verifier.
 * Keep YM_NIZAM_IMPORT_ENABLED unset/false until vendor contract, mapping and
 * cutover have been verified. Do not backfill manually credited donations.
 */
const YM_NIZAM_MAP_HEADER_ = ['Nizam campaign ID','NN'];
const YM_NIZAM_EVENT_HEADER_ = ['Event ID','Transaction ID','Order line ID','Operation ID','Campaign ID','Type','Amount (USD cents)','Currency','Occurred at (UTC)','Recorded at (UTC)'];
const YM_NIZAM_DONATION_HEADER_ = ['Date','Payment Method','Amount','NN','Subregion','Source / Transaction ID','Notes'];

function configureNizamLedger_() {
  const p = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.openById(p.getProperty('YM_GAME_SPREADSHEET_ID'));
  ymNizamHeader_(ss.getSheetByName('Donations'),YM_NIZAM_DONATION_HEADER_);
  ymNizamHeader_(ss.getSheetByName('Settings'),null);
  if (!p.getProperty('YM_NIZAM_INBOX_SECRET')) p.setProperty('YM_NIZAM_INBOX_SECRET',Utilities.getUuid().replace(/-/g,'')+Utilities.getUuid().replace(/-/g,''));
  [['Nizam Campaign Map',YM_NIZAM_MAP_HEADER_],['Nizam Event Ledger',YM_NIZAM_EVENT_HEADER_]].forEach(([name,headers])=>{
    const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sheet.getLastRow() === 0) {sheet.getRange(1,1,1,headers.length).setValues([headers]);sheet.setFrozenRows(1);}
    ymNizamHeader_(sheet,headers);
  });
}
function ymNizamHeader_(sheet,headers) {
  if (!sheet || (headers && JSON.stringify(sheet.getRange(1,1,1,headers.length).getValues()[0]) !== JSON.stringify(headers))) throw new Error('Unexpected sheet or headers.');
  return sheet;
}
function ymNizamRows_(sheet,width) {
  const n=sheet.getLastRow()-1;
  return n>0?sheet.getRange(2,1,n,width).getValues():[];
}
function ymNizamLine_(value) {
  const id=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(v);
  const iso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
  if (!value||![value.eventId,value.transactionId,value.lineId,value.operationId,value.campaignId].every(id)||
    !['transaction.succeeded','transaction.refunded'].includes(value.type)||value.currency!=='USD'||
    !Number.isSafeInteger(value.amountCents)||value.amountCents<=0||!iso(value.occurredAt))throw new Error('Invalid canonical line.');
  return [value.eventId,value.transactionId,value.lineId,value.operationId,value.campaignId,value.type,value.amountCents,value.currency,value.occurredAt];
}
function ymNizamMapping_(campaignRows, settingsRows) {
  const clean=v=>String(v==null?'':v).trim(),key=v=>clean(v).toLowerCase();
  const names=new Map(),srs=new Map(),ambiguous=new Set();
  settingsRows.forEach(r=>{if(clean(r[2]))srs.set(key(r[2]),clean(r[2]));});
  settingsRows.forEach(r=>{
    const nn=key(r[0]),sr=srs.get(key(r[1]));
    if(!nn||!sr)return;
    if(names.has(nn)&&key(names.get(nn).sr)!==key(sr))ambiguous.add(nn);
    else names.set(nn,{nn:clean(r[0]),sr:sr});
  });
  const map=new Map();
  campaignRows.forEach(r=>{
    const campaign=clean(r[0]),nn=key(r[1]);
    if(!campaign&&!nn)return;
    if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(campaign)||!names.has(nn)||ambiguous.has(nn)||map.has(campaign))throw new Error('Incomplete or conflicting campaign map.');
    const namesForCampaign=names.get(nn);
    // No formula-like text may be written by a sheet import.
    if([namesForCampaign.nn,namesForCampaign.sr].some(v=>/^[=+\-@]/.test(v)))throw new Error('Invalid geography label.');
    map.set(campaign,namesForCampaign);
  });
  return map;
}
/** Pure deterministic reconciliation. Operation identity is stable even when a
 * vendor retry has a different event ID. A refund is a separate positive
 * principal-only delta, linked to the original order line.
 * Existing incomplete or ambiguous histories fail closed; never clamp an
 * over-refund to zero or infer principal from a gross refund.
 */
function ymNizamPlan_(existing,incoming,mapping,cutover) {
  if(!Number.isFinite(cutover))throw new Error('Cutover required.');
  const groups=new Map(),ops=new Map(),affected=new Set(),newRows=[];
  function accept(row,isNew) {
    const [eventId,transactionId,lineId,operationId,campaign,type,amount,currency,time]=row;
    ymNizamLine_({eventId,transactionId,lineId,operationId,campaignId:campaign,type,amountCents:amount,currency,occurredAt:time});
    if(eventId.startsWith('de_test_'))throw new Error('Test events cannot enter live ledger.');
    if(Date.parse(time)<cutover)throw new Error('Pre-cutover receipt requires review.');
    const lineKey=JSON.stringify([transactionId,lineId]),opKey=JSON.stringify([transactionId,lineId,type,operationId]);
    if(isNew)affected.add(lineKey);
    if(ops.has(opKey)){
      if(JSON.stringify(ops.get(opKey).slice(1,9))!==JSON.stringify(row.slice(1,9)))throw new Error('Conflicting operation retry.');
      if(!isNew)throw new Error('Duplicate stored operation.');
      return;
    }
    ops.set(opKey,row);
    if(!groups.has(lineKey))groups.set(lineKey,{transactionId,lineId,campaign,settled:null,refund:0});
    const g=groups.get(lineKey);
    if(g.campaign!==campaign)throw new Error('Campaign changed for order line.');
    if(type==='transaction.succeeded'){
      if(g.settled)throw new Error('Multiple distinct settlement operations for one line.');
      g.settled={amount:amount,time:time};
    }else {
      g.refund+=amount;
      if(!Number.isSafeInteger(g.refund))throw new Error('Refund total invalid.');
    }
    if(isNew)newRows.push(row);
  }
  existing.forEach(row=>accept(row.slice(0,9),false));
  incoming.forEach(row=>accept(row,true));
  const receipts=[];
  for(const [lineKey,g] of groups){
    if(g.settled&&g.refund>g.settled.amount)throw new Error('Refund exceeds credited principal.');
    if(!affected.has(lineKey))continue;
    if(!mapping.has(g.campaign))throw new Error('Campaign not mapped.');
    const geo=mapping.get(g.campaign);
    if(g.settled)receipts.push({lineKey,amountCents:g.settled.amount-g.refund,occurredAt:g.settled.time,nn:geo.nn,sr:geo.sr});
    // Refund-first delivery: retain it in the audit until its settlement arrives.
  }
  return {newRows,receipts};
}
function ymNizamIngestLines_(request) {
  const out=(ok,data,message)=>ContentService.createTextOutput(JSON.stringify(ok?{ok:true,data:data}:{ok:false,message:message})).setMimeType(ContentService.MimeType.JSON);
  try {
    const p=PropertiesService.getScriptProperties(),secret=p.getProperty('YM_NIZAM_INBOX_SECRET');
    if(p.getProperty('YM_NIZAM_IMPORT_ENABLED')!=='true'||!secret||secret.length<32||typeof request.token!=='string'||!ymApiSecretMatch_(request.token,secret))return out(false,null,'Nizam import disabled or unauthorized.');
    const rawLines=request.lines;
    if(!Array.isArray(rawLines)||rawLines.length<1||rawLines.length>50)throw new Error('Invalid batch.');
    const cutoverText=p.getProperty('YM_NIZAM_CUTOVER_ISO')||'';
    const cutover=Date.parse(cutoverText);
    if(!Number.isFinite(cutover)||new Date(cutover).toISOString()!==cutoverText)throw new Error('Cutover required.');
    const incoming=rawLines.map(ymNizamLine_);
    const lock=LockService.getScriptLock();lock.waitLock(10000);
    try {
      const ss=SpreadsheetApp.openById(p.getProperty('YM_GAME_SPREADSHEET_ID'));
      const ledger=ymNizamHeader_(ss.getSheetByName('Donations'),YM_NIZAM_DONATION_HEADER_);
      const audit=ymNizamHeader_(ss.getSheetByName('Nizam Event Ledger'),YM_NIZAM_EVENT_HEADER_);
      const map=ymNizamMapping_(ymNizamRows_(ymNizamHeader_(ss.getSheetByName('Nizam Campaign Map'),YM_NIZAM_MAP_HEADER_),2),ymNizamHeader_(ss.getSheetByName('Settings'),null).getRange('A18:C517').getDisplayValues());
      const settings=ss.getSheetByName('Settings');
      const method=p.getProperty('YM_NIZAM_PAYMENT_METHOD')||'Other';
      if(/^[=+\-@]/.test(method)||!settings.getRange('A7:A14').getDisplayValues().flat().includes(method))throw new Error('Configure a recognized payment method.');
      const plan=ymNizamPlan_(ymNizamRows_(audit,10),incoming,map,cutover);
      const existing=ymNizamRows_(ledger,7),ids=new Map();
      existing.forEach((row,index)=>{
        const id=String(row[5]||'');
        if(!id.startsWith('nizam:'))return;
        if(ids.has(id))throw new Error('Duplicate ledger source ID.');
        ids.set(id,index+2);
      });
      const changes=plan.receipts.map(r=>({
        ...r,source:'nizam:'+Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,r.lineKey)).replace(/=+$/,'')
      }));
      // Journal first. A retry always recomputes the absolute line amount from
      // the audit, even if the prior execution stopped after writing the journal.
      if(plan.newRows.length){
        const row=audit.getLastRow()+1;
        ymNizamCapacity_(audit,row+plan.newRows.length-1);
        audit.getRange(row,1,plan.newRows.length,6).setNumberFormat('@');
        audit.getRange(row,7,plan.newRows.length,1).setNumberFormat('0');
        audit.getRange(row,8,plan.newRows.length,3).setNumberFormat('@');
        audit.getRange(row,1,plan.newRows.length,10).setValues(plan.newRows.map(r=>[...r,new Date().toISOString()]));
        SpreadsheetApp.flush();
      }
      for(const change of changes){
        if(ids.has(change.source)){
          // Only an import-owned amount is updated. Do not replace manual NN/SR
          // classifications, receipt dates or notes.
          ledger.getRange(ids.get(change.source),3).setValue(change.amountCents/100);
        }else{
          const row=ledger.getLastRow()+1;
          ymNizamCapacity_(ledger,row);
          ledger.getRange(row,6).setNumberFormat('@');
          ledger.getRange(row,1,1,7).setValues([[new Date(change.occurredAt),method,change.amountCents/100,change.nn,change.sr,change.source,'Verified Nizam line']]);
        }
      }
      SpreadsheetApp.flush();
      return out(true,{status:plan.newRows.length?'staged':'duplicate'});
    } finally {lock.releaseLock();}
  }catch(error){return out(false,null,'Nizam import could not be reconciled; administrator review required.');}
}
function ymNizamCapacity_(sheet,lastRow) {
  const max=sheet.getMaxRows();
  if(lastRow>max)sheet.insertRowsAfter(max,lastRow-max);
}
