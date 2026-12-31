/**
 * TEMPORARY schema-only Nizam webhook probe. Standalone Apps Script project.
 * No spreadsheet, Drive, Gmail, or live dashboard access. No donor values,
 * transaction IDs, amounts, raw body, or signing secrets are saved or returned.
 * Run setupNizamProbe from the editor. Deploy as a separate web app, execute as
 * owner, available to Anyone. Add ?key=<YM_NIZAM_PROBE_KEY> to the /exec URL in
 * Nizam only. Key is a temporary URL credential, NOT signature verification.
 * Expires in 24h or after five unique deliveries. Disable/remove after testing.
 */
const YM_PROBE_TYPES_ = ['transaction.succeeded', 'transaction.refunded'];
const YM_PROBE_FIELDS_ = new Set(('event type event_type eventType id event_id eventId data object payload transaction transaction_id transactionId campaign campaign_id campaignId fundraiser fundraiser_id fundraiserId payment payment_id paymentId amount amount_cents amountCents gross_amount net_amount total total_amount currency status created_at createdAt occurred_at occurredAt updated_at updatedAt refunded_at refundedAt refund refund_id refundId refund_amount refundAmount payment_method paymentMethod method timestamp version api_version donation donation_id donationId organization organization_id resource resource_id resource_type attributes relationships fundraiser_page campaign_page fee fees fee_amount amount_refunded refunded_amount gross net success settled_at reference livemode metadata customer donor contact billing card bank address email name phone').split(' '));
const YM_PROBE_PRIVATE_ = new Set(('metadata customer donor contact billing card bank address email name phone').split(' '));
function setupNizamProbe() {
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
function stopNizamProbe() {
  PropertiesService.getScriptProperties().deleteProperty('YM_NIZAM_PROBE_KEY');
}
function doGet() { return ymProbeResponse_('probe-only'); }
function ymProbeResponse_(status) {
  return ContentService.createTextOutput(JSON.stringify({status:status})).setMimeType(ContentService.MimeType.JSON);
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
  return [...paths].sort().join('\n').slice(0,5500);
}
function doPost(e) {
  try {
    const p=PropertiesService.getScriptProperties();
    const key=p.getProperty('YM_NIZAM_PROBE_KEY');
    const expires=Number(p.getProperty('YM_NIZAM_PROBE_EXPIRES'));
    const keys=e&&e.parameters&&e.parameters.key;
    if (!key || !Number.isFinite(expires) || Date.now()>=expires || !keys || keys.length!==1 || !ymProbeEqual_(keys[0],key)) return ymProbeResponse_('inactive');
    const body=e&&e.postData&&e.postData.contents;
    if (typeof body!=='string'||body.length>131072) return ymProbeResponse_('invalid');
    const raw=JSON.parse(body);
    if (!raw || typeof raw!=='object') return ymProbeResponse_('invalid');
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
