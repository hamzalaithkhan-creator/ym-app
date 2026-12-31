/**
 * Temporary, schema-only Nizam probe for the EXISTING YM fundraising project.
 * Keep all existing files; add this file as NizamWebhook.gs.
 * At the start of the existing doPost(e) in PublicDashboardApi.gs add:
 *   if (ymProbeRoute_(e)) return ymNizamProbeDoPost_(e);
 *
 * Run setupNizamProbe_ from the editor to create the temporary key and start
 * a 24-hour test window. Only the probe's own properties are changed.
 * Deploy a NEW web app deployment from this SAME project, not a new project
 * or a new version of the live dashboard deployment. Nizam's URL is that
 * deployment's /exec?nizamProbe=1&key=<YM_NIZAM_PROBE_KEY> (keep key private).
 * No signature verification or financial credit is performed. No sheet
 * access, raw payload, donor data, amount or reference values are saved.
 * All new callable functions end in '_' to prevent google.script.run access.
 * Remove the temporary webhook and revoke its key with stopNizamProbe_.
 */
const YM_PROBE_TYPES_ = ['transaction.succeeded', 'transaction.refunded'];
const YM_PROBE_FIELDS_ = new Set(('event type event_type eventType id event_id eventId data object payload transaction transaction_id transactionId campaign campaign_id campaignId fundraiser fundraiser_id fundraiserId payment payment_id paymentId amount amount_cents amountCents gross_amount net_amount total total_amount currency status created_at createdAt occurred_at occurredAt updated_at updatedAt refunded_at refundedAt refund refund_id refundId refund_amount refundAmount payment_method paymentMethod method timestamp version api_version donation donation_id donationId organization organization_id resource resource_id resource_type lines amounts settled refunds net_total grand_total covered_fee processing_fee platform_fee exchange_rate code attributes relationships fundraiser_page campaign_page fee fees fee_amount amount_refunded refunded_amount gross net success settled_at reference livemode metadata customer donor contact billing card bank address email name phone').split(' '));
const YM_PROBE_PRIVATE_ = new Set(('metadata customer donor contact billing card bank address email name phone').split(' '));
function setupNizamProbe_() {
  const props = PropertiesService.getScriptProperties();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    // Only rotate this probe's settings; no other project properties are removed.
    for (let i = 1; i <= 5; i++) props.deleteProperty('YM_NIZAM_PROBE_DELIVERY_' + i);
    props.setProperties({
      YM_NIZAM_PROBE_KEY: Utilities.getUuid().replace(/-/g,'') + Utilities.getUuid().replace(/-/g,''),
      YM_NIZAM_PROBE_EXPIRES: String(Date.now() + 86400000),
      YM_NIZAM_PROBE_COUNT: '0'
    });
  } finally { lock.releaseLock(); }
}
function stopNizamProbe_() {
  const lock=LockService.getScriptLock(); lock.waitLock(10000);
  try { PropertiesService.getScriptProperties().deleteProperty('YM_NIZAM_PROBE_KEY'); }
  finally { lock.releaseLock(); }
}
function ymProbeRoute_(e) {
  if (!e) return false;
  if (e.pathInfo === 'nizam-probe') return true;
  const route=e.parameters&&e.parameters.nizamProbe;
  return (!e.pathInfo || e.pathInfo === '') && Array.isArray(route) && route.length===1 && route[0]==='1';
}
function ymProbeResponse_(status) {
  // Nizam does not follow ContentService redirects. A static HTML acknowledgment
  // is enough for the diagnostic delivery; only the private counter proves capture.
  const allowed=['received','duplicate','inactive','invalid','full','ignored'];
  return HtmlService.createHtmlOutput('<p>'+ (allowed.includes(status)?status:'invalid') +'</p>');
}
function ymProbeEqual_(a,b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d=0; for (let i=0;i<a.length;i++) d |= a.charCodeAt(i)^b.charCodeAt(i); return d===0;
}
function ymProbeShape_(value) {
  // Only recognized structural labels; unrecognized keys are counted, never
  // copied, because some webhook dictionaries use personal data as keys.
  const paths = new Set(); let budget=100;
  function visit(v,path,depth) {
    if (budget-- <= 0 || depth > 6) return;
    const t = v===null?'null':Array.isArray(v)?'array':typeof v;
    paths.add(path+':'+t);
    if (t==='array') { v.slice(0,2).forEach(x=>visit(x,path+'[]',depth+1)); return; }
    if (t!=='object') return;
    let unknown=0;
    for (const k of Object.keys(v).slice(0,250)) {
      if (!YM_PROBE_FIELDS_.has(k)) {unknown++;continue;}
      if (YM_PROBE_PRIVATE_.has(k)) {paths.add(path+'.'+k+':redacted');continue;}
      visit(v[k],path+'.'+k,depth+1);
    }
    if (unknown) paths.add(path+'.[other-fields]:'+unknown);
  }
  visit(value,'$',0);
  return [...paths].sort().join('\n').slice(0,4800);
}
function ymNizamProbeDoPost_(e) {
  if (!ymProbeRoute_(e)) return ymProbeResponse_('inactive');
  try {
    const p=PropertiesService.getScriptProperties();
    const key=p.getProperty('YM_NIZAM_PROBE_KEY');
    const expires=Number(p.getProperty('YM_NIZAM_PROBE_EXPIRES'));
    const keys=e&&e.parameters&&e.parameters.key;
    if (!key || !/^[a-f0-9]{64}$/.test(key) || !Number.isFinite(expires) || Date.now()>=expires || expires-Date.now()>86400000 || !keys || keys.length!==1 || !ymProbeEqual_(keys[0],key)) return ymProbeResponse_('inactive');
    const body=e&&e.postData&&e.postData.contents;
    if (typeof body!=='string'||body.length>131072) return ymProbeResponse_('invalid');
    const raw=JSON.parse(body);
    if (!raw || typeof raw!=='object') return ymProbeResponse_('invalid');
    // Nizam confirmed vendor-generated tests use de_test_ IDs. Never inspect
    // a real transaction in this temporary signature-unverified diagnostic.
    if (typeof raw.id!=='string'||!raw.id.startsWith('de_test_')) return ymProbeResponse_('ignored');
    const shape=ymProbeShape_(raw);
    const eventType=[raw.type,raw.event,raw.event_type,raw.eventType].find(v=>YM_PROBE_TYPES_.includes(v))||'unrecognized';
    const digest=Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body,key));
    const lock=LockService.getScriptLock(); lock.waitLock(10000);
    try {
      // Check again under the lock in case the owner stopped or rotated the key.
      if (!ymProbeEqual_(key,p.getProperty('YM_NIZAM_PROBE_KEY')) || Date.now()>=Number(p.getProperty('YM_NIZAM_PROBE_EXPIRES'))) return ymProbeResponse_('inactive');
      const count=Number(p.getProperty('YM_NIZAM_PROBE_COUNT')||'0');
      if (!Number.isInteger(count)||count<0||count>5) return ymProbeResponse_('inactive');
      for(let i=1;i<=count;i++) {
        const prior=JSON.parse(p.getProperty('YM_NIZAM_PROBE_DELIVERY_'+i)||'null');
        if(prior&&prior.digest===digest) return ymProbeResponse_('duplicate');
      }
      if(count>=5)return ymProbeResponse_('full');
      p.setProperties({['YM_NIZAM_PROBE_DELIVERY_'+(count+1)]:JSON.stringify({receivedAt:new Date().toISOString(),digest,eventType,shape}),YM_NIZAM_PROBE_COUNT:String(count+1)});
      return ymProbeResponse_('received');
    } finally {lock.releaseLock();}
  } catch(error) {return ymProbeResponse_('invalid');}
}
