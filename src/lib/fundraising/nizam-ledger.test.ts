// @vitest-environment node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

import { handleNizamWebhook, nizamConfig } from './nizam'
import type { NizamLine, NizamVerifier } from './nizam'

const source = readFileSync('docs/integrations/fundraising/NizamLedger.gs','utf8')
const api = readFileSync('docs/integrations/fundraising/PublicDashboardApi.gs','utf8')
const secret = 'mock-only-nizam-ingest-credential-at-least-32'
const time = '2026-12-31T07:30:00.000Z'
const cutover = '2026-12-31T07:00:00.000Z'
const settlement: NizamLine = {
  eventId:'evt-success', transactionId:'ord-1', lineId:'line-a', operationId:'settle-a',
  campaignId:'campaign-a', type:'transaction.succeeded', amountCents:15000, currency:'USD', occurredAt:time,
}
const secondLine: NizamLine = {...settlement,lineId:'line-b',operationId:'settle-b',campaignId:'campaign-b',amountCents:2500}
const refund = (id:string, amountCents:number): NizamLine => ({
  ...settlement,eventId:'evt-'+id,operationId:id,type:'transaction.refunded',amountCents,
})
const row=(line:NizamLine)=>[line.eventId,line.transactionId,line.lineId,line.operationId,line.campaignId,line.type,line.amountCents,line.currency,line.occurredAt]
const settingsRows=[['Shelter Rock','New York East','New York East'],['Jamaica','New York East','']]
const campaignRows=[['campaign-a','Shelter Rock'],['campaign-b','Jamaica']]
type Plan = {newRows: unknown[][];receipts:{lineKey:string;amountCents:number;nn:string;sr:string}[]}
const sandbox=runInNewContext(source+'\n({plan:ymNizamPlan_,mapping:ymNizamMapping_})',{}) as {
  plan:(existing:unknown[][],incoming:unknown[][],mapping:Map<string,unknown>,cutover:number)=>Plan;
  mapping:(campaigns:unknown[][],settings:unknown[][])=>Map<string,unknown>;
}
const map=()=>sandbox.mapping(campaignRows,settingsRows)
const plan=(existing:NizamLine[],incoming:NizamLine[])=>sandbox.plan(existing.map(row),incoming.map(row),map(),Date.parse(cutover))

describe('same-project canonical Nizam ledger plan',()=>{
  it('credits each order line once, and classifies by exact campaign and current SR',()=>{
    const result=plan([],[settlement,secondLine,{...settlement,eventId:'evt-retry'}])
    expect(result.newRows).toHaveLength(2)
    expect(result.receipts).toMatchObject([
      {amountCents:15000,nn:'Shelter Rock',sr:'New York East'},
      {amountCents:2500,nn:'Jamaica',sr:'New York East'},
    ])
  })
  it('holds refunds that arrive first, deducts only distinct principal refund operations, and permits full refund',()=>{
    expect(plan([],[refund('refund-1',3000)]).receipts).toEqual([])
    const result=plan([refund('refund-1',3000)],[settlement,refund('refund-2',2000)])
    expect(result.receipts[0].amountCents).toBe(10000)
    expect(plan([settlement,refund('refund-1',3000)],[refund('refund-1',3000),refund('refund-2',12000)]).receipts[0].amountCents).toBe(0)
  })
  it('fails closed on pre-cutover/test data, conflicting retry, excess refunds, unknown and ambiguous mappings',()=>{
    expect(()=>plan([],[{...settlement,eventId:'de_test_123'}])).toThrow()
    expect(()=>plan([],[{...settlement,occurredAt:'2026-12-30T12:00:00.000Z'}])).toThrow()
    expect(()=>plan([settlement],[{...settlement,amountCents:400}])).toThrow()
    expect(()=>plan([settlement],[refund('too-much',15001)])).toThrow()
    expect(()=>plan([],[{...settlement,campaignId:'unknown'}])).toThrow()
    expect(()=>sandbox.mapping(campaignRows,[...settingsRows,['Shelter Rock','Houston','Houston']])).toThrow()
  })
})

describe('authenticated line-batch transport',()=>{
  const cfg=nizamConfig({
    YM_NIZAM_WEBHOOK_ENABLED:'true',YM_NIZAM_SAME_PROJECT:'true',YM_NIZAM_INBOX_URL:'https://script.google.com/macros/s/fixture/exec',
    YM_NIZAM_INBOX_SECRET:secret,YM_NIZAM_CAMPAIGN_IDS:'["campaign-a","campaign-b"]',
  })
  const request=()=>new Request('https://example.test/api/fundraising/nizam/webhook/',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})
  const verifier=(event:unknown):NizamVerifier=>async()=>({status:'verified',event})
  it('forwards all authorized lines without donor data and without making an unverified request usable',async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValue(Response.json({ok:true,data:{status:'staged'}}))
    expect((await handleNizamWebhook(request(),cfg,null,fetcher)).status).toBe(503)
    expect((await handleNizamWebhook(request(),cfg,verifier(settlement),fetcher)).status).toBe(400)
    const res=await handleNizamWebhook(request(),cfg,verifier([{...settlement,email:'do not forward'},secondLine]),fetcher)
    expect(res.status).toBe(200)
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({token:secret,action:'ingestNizamLines',lines:[settlement,secondLine]})
    expect(fetcher).toHaveBeenCalledOnce()
  })
  it('validates signed test events without posting to a live ledger',async()=>{
    const fetcher=vi.fn<typeof fetch>()
    const res=await handleNizamWebhook(request(),cfg,verifier([{...settlement,eventId:'de_test_example'}]),fetcher)
    expect(res.status).toBe(200)
    expect(fetcher).not.toHaveBeenCalled()
  })
})

function mockWorkbook() {
  const sheets = new Map<string,unknown[][]>([
    ['Donations',[['Date','Payment Method','Amount','NN','Subregion','Source / Transaction ID','Notes'],['2026-12-30','Cash',25,'Manual NN','Manual SR','manual-ref','manual note']]],
    ['Nizam Campaign Map',[['Nizam campaign ID','NN'],...campaignRows]],
    ['Nizam Event Ledger',[['Event ID','Transaction ID','Order line ID','Operation ID','Campaign ID','Type','Amount (USD cents)','Currency','Occurred at (UTC)','Recorded at (UTC)']]],
    ['Settings',[]],
  ])
  const properties=new Map([['YM_GAME_SPREADSHEET_ID','mock-existing-sheet'],['YM_NIZAM_INBOX_SECRET',secret],['YM_NIZAM_IMPORT_ENABLED','true'],['YM_NIZAM_CUTOVER_ISO',cutover],['YM_PUBLIC_API_SECRET','read-only-test-secret-at-least-32']])
  let failOneLedgerWrite=false
  const sheet=(name:string)=>{
    const rows=sheets.get(name)
    if(!rows)return null
    return {
      getLastRow:()=>rows.length,getMaxRows:()=>1000,
      getRange:(rowIndex:number|string,col?:number,height=1,width=1)=>{
        if(rowIndex==='A18:C517')return {getDisplayValues:()=>settingsRows}
        if(rowIndex==='A7:A14')return {getDisplayValues:()=>[['Other']]}
        const r=Number(rowIndex)-1,c=(col||1)-1
        return {
          getValues:()=>rows.slice(r,r+height).map(line=>line.slice(c,c+width)),
          setNumberFormat:()=>{},
          setValues:(values:unknown[][])=>{
            if(name==='Donations'&&failOneLedgerWrite){failOneLedgerWrite=false;throw new Error('Simulated interrupted write')}
            values.forEach((value,i)=>{if(!rows[r+i])rows[r+i]=[];value.forEach((cell,j)=>{rows[r+i][c+j]=cell})})
          },
          setValue:(value:unknown)=>{rows[r][c]=value},
        }
      },
    }
  }
  const run=runInNewContext(source+'\n'+api+'\ndoPost;',{
    PropertiesService:{getScriptProperties:()=>({getProperty:(name:string)=>properties.get(name)||null})},
    LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},
    SpreadsheetApp:{openById:()=>({getSheetByName:sheet}),flush(){}},
    ContentService:{MimeType:{JSON:'json'},createTextOutput:(value:string)=>({setMimeType:()=>value})},
    Utilities:{DigestAlgorithm:{SHA_256:'sha256'},computeDigest:(_algorithm:string,value:string)=>createHash('sha256').update(value).digest(),base64EncodeWebSafe:(bytes:Buffer)=>bytes.toString('base64url')},
  }) as (event:unknown)=>string
  return {
    rows:sheets.get('Donations')!,audit:sheets.get('Nizam Event Ledger')!,properties,
    interrupt:()=>{failOneLedgerWrite=true},
    send:(lines:NizamLine[],token=secret)=>JSON.parse(run({postData:{contents:JSON.stringify({token,action:'ingestNizamLines',lines})}})),
  }
}

describe('same-project authenticated journal and donation projection',()=>{
  it('recovers an interrupted projection by replaying absolute balances; preserves manual rows and labels',()=>{
    const wb=mockWorkbook()
    wb.interrupt()
    expect(wb.send([settlement,secondLine]).ok).toBe(false)
    expect(wb.audit).toHaveLength(3)
    expect(wb.rows).toHaveLength(2)
    expect(wb.send([settlement,secondLine]).ok).toBe(true)
    expect(wb.rows).toHaveLength(4)
    expect(wb.rows[1]).toEqual(['2026-12-30','Cash',25,'Manual NN','Manual SR','manual-ref','manual note'])
    expect(wb.rows[2].slice(1,5)).toEqual(['Other',150,'Shelter Rock','New York East'])
    wb.rows[2][3]='Manually classified'
    expect(wb.send([refund('refund-1',3000)]).ok).toBe(true)
    expect(wb.rows[2].slice(1,5)).toEqual(['Other',120,'Manually classified','New York East'])
    expect(wb.send([refund('refund-1',3000)]).ok).toBe(true)
    expect(wb.rows[2][2]).toBe(120)
    expect(wb.audit).toHaveLength(4)
  })
  it('rejects the read credential, disabled imports, test IDs and bad campaign IDs with no writes',()=>{
    const wb=mockWorkbook()
    expect(wb.send([settlement],'read-only-test-secret-at-least-32').ok).toBe(false)
    expect(wb.send([{...settlement,eventId:'de_test_fixture'}]).ok).toBe(false)
    expect(wb.send([{...settlement,campaignId:'unknown'}]).ok).toBe(false)
    wb.properties.set('YM_NIZAM_IMPORT_ENABLED','false')
    expect(wb.send([settlement]).ok).toBe(false)
    expect(wb.rows).toHaveLength(2)
    expect(wb.audit).toHaveLength(1)
  })
})
