/**
 * ISOLATED staging project only. Do not add this to the existing dashboard's
 * Apps Script project. Never write or credit the live Donations ledger here.
 *
 * Create a separate test spreadsheet; open Extensions > Apps Script and add
 * this file. Run configureNizamInbox from the editor. Set YM_NIZAM_INBOX_SECRET
 * (>=32 random characters) and YM_NIZAM_INBOX_CAMPAIGNS (JSON array of exact
 * allowed campaign IDs) in Script Properties. Then deploy as a web app.
 */
const YM_NIZAM_INBOX_HEADER_ = ['Event ID', 'Transaction ID', 'Campaign ID', 'Event type',
  'Amount (USD cents)', 'Currency', 'Occurred at (UTC)', 'Staged at (UTC)'];

function configureNizamInbox() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss || ss.getSheetByName('Donations') || ss.getSheetByName('Settings')) {
    throw new Error('Use a separate, isolated Nizam test spreadsheet, not the live fundraising workbook.');
  }
  let sheet = ss.getSheetByName('Nizam Inbox');
  if (!sheet) sheet = ss.insertSheet('Nizam Inbox');
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1,1,1,YM_NIZAM_INBOX_HEADER_.length).setValues([YM_NIZAM_INBOX_HEADER_]);
    sheet.setFrozenRows(1);
  }
  ymNizamInboxCheck_(sheet);
  PropertiesService.getScriptProperties().setProperty('YM_NIZAM_INBOX_SPREADSHEET_ID', ss.getId());
  ss.toast('Test inbox configured. Set its secret and exact campaign allowlist.', 'Nizam', 8);
}

function ymNizamInboxCheck_(sheet) {
  if (!sheet || JSON.stringify(sheet.getRange(1,1,1,YM_NIZAM_INBOX_HEADER_.length).getValues()[0])
      !== JSON.stringify(YM_NIZAM_INBOX_HEADER_)) throw new Error('Unexpected inbox headers.');
}

function ymNizamInboxMatch_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

function ymNizamInboxEvent_(e) {
  const id = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(v);
  if (!e || !id(e.eventId) || !id(e.transactionId) || !id(e.campaignId) ||
      !['transaction.succeeded','transaction.refunded'].includes(e.type) ||
      !Number.isSafeInteger(e.amountCents) || e.amountCents <= 0 || e.currency !== 'USD' ||
      typeof e.occurredAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(e.occurredAt) ||
      !Number.isFinite(Date.parse(e.occurredAt)) ||
      new Date(e.occurredAt).toISOString() !== e.occurredAt) throw new Error('Invalid canonical event.');
  return [e.eventId,e.transactionId,e.campaignId,e.type,e.amountCents,e.currency,e.occurredAt];
}

function doPost(e) {
  const out = (ok, data, message) => ContentService.createTextOutput(
    JSON.stringify(ok ? {ok:true,data:data} : {ok:false,message:message})
  ).setMimeType(ContentService.MimeType.JSON);
  try {
    const body = e && e.postData && e.postData.contents;
    if (typeof body !== 'string' || body.length > 8192) return out(false,null,'Invalid request.');
    const request = JSON.parse(body), props = PropertiesService.getScriptProperties();
    const secret = props.getProperty('YM_NIZAM_INBOX_SECRET');
    if (!secret || secret.length < 32 || !ymNizamInboxMatch_(request.token,secret)) {
      return out(false,null,'Access denied.');
    }
    if (request.action !== 'stageNizamEvent') return out(false,null,'Unknown operation.');
    const columns = ymNizamInboxEvent_(request.event);
    const allowed = JSON.parse(props.getProperty('YM_NIZAM_INBOX_CAMPAIGNS') || '[]');
    if (!Array.isArray(allowed) || allowed.length > 500 || !allowed.includes(columns[2])) {
      return out(false,null,'Campaign not allowed.');
    }
    const id = props.getProperty('YM_NIZAM_INBOX_SPREADSHEET_ID');
    if (!id) throw new Error('Inbox not configured.');
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const ss = SpreadsheetApp.openById(id);
      if (ss.getSheetByName('Donations') || ss.getSheetByName('Settings')) throw new Error('Live workbook prohibited.');
      const sheet = ss.getSheetByName('Nizam Inbox');
      ymNizamInboxCheck_(sheet);
      const last = sheet.getLastRow();
      const matches = last > 1 ? sheet.getRange(2,1,last-1,1).createTextFinder(columns[0])
        .matchCase(true).matchEntireCell(true).useRegularExpression(false).findAll() : [];
      if (matches.length > 1) throw new Error('Conflicting duplicate event IDs.');
      if (matches.length === 1) {
        const existing = sheet.getRange(matches[0].getRow(),1,1,columns.length).getValues()[0];
        // A retry must contain the same canonical event. Never silently overwrite.
        if (JSON.stringify(existing) !== JSON.stringify(columns)) throw new Error('Conflicting retry.');
        return out(true,{status:'duplicate'});
      }
      const row = last + 1;
      // Preserve identifiers and ISO times literally (no auto-formatting).
      sheet.getRange(row,1,1,4).setNumberFormat('@');
      sheet.getRange(row,5,1,1).setNumberFormat('0');
      sheet.getRange(row,6,1,3).setNumberFormat('@');
      sheet.getRange(row,1,1,8).setValues([[...columns,new Date().toISOString()]]);
      SpreadsheetApp.flush();
      return out(true,{status:'staged'});
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    // Never echo an event or record donor data in logs / responses.
    return out(false,null,'Inbox could not stage the event.');
  }
}
