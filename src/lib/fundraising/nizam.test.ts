// @vitest-environment node
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

import { isNizamWebhookRequest } from './config'
import { handleNizamWebhook, nizamConfig } from './nizam'
import type { NizamEvent, NizamVerifier } from './nizam'

const event: NizamEvent = {
  eventId: 'evt-fixture-1',
  transactionId: 'txn-fixture-1',
  campaignId: 'campaign-test',
  type: 'transaction.succeeded',
  amountCents: 15000,
  currency: 'USD',
  occurredAt: '2026-12-30T12:00:00.000Z',
}
const secret = 'mock-only-inbox-test-secret-at-least-32'
const config = nizamConfig({
  YM_NIZAM_WEBHOOK_ENABLED: 'true',
  YM_NIZAM_INBOX_URL: 'https://script.google.com/macros/s/fixture/exec',
  YM_NIZAM_INBOX_SECRET: secret,
  YM_NIZAM_CAMPAIGN_IDS: '["campaign-test"]',
})
const request = (body = '{"synthetic":true}') => new Request('https://example.test/api/fundraising/nizam/webhook/', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
})
const verified = (value: unknown): NizamVerifier => async () => ({ status: 'verified', event: value })

describe('Nizam staging receiver boundary', () => {
  it('cannot be enabled without a verified vendor adapter or allowlisted campaigns', async () => {
    const fetcher = vi.fn()
    expect((await handleNizamWebhook(request(), config, null, fetcher)).status).toBe(503)
    expect((await handleNizamWebhook(request(), { ...config, campaignIds: new Set() }, verified(event), fetcher)).status).toBe(503)
    expect(nizamConfig({ YM_NIZAM_WEBHOOK_ENABLED: 'true', YM_FUNDRAISING_DEMO: 'true' }).enabled).toBe(false)
    expect(nizamConfig({ YM_NIZAM_CAMPAIGN_IDS: 'invalid' }).campaignIds.size).toBe(0)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('only exempts the exact enabled machine-to-machine POST route, never the dashboard or other routes', () => {
    const env = { YM_NIZAM_WEBHOOK_ENABLED: 'true' }
    expect(isNizamWebhookRequest('/api/fundraising/nizam/webhook/', 'POST', env)).toBe(true)
    expect(isNizamWebhookRequest('/api/fundraising/nizam/webhook/', 'GET', env)).toBe(false)
    expect(isNizamWebhookRequest('/api/fundraising/nizam/webhook/', 'POST', {})).toBe(false)
    expect(isNizamWebhookRequest('/api/fundraising/nizam/webhook/other/', 'POST', env)).toBe(false)
    expect(isNizamWebhookRequest('/finance/', 'POST', env)).toBe(false)
  })

  it('rejects invalid signatures, malformed events, oversized bodies, and unrelated campaigns before forwarding', async () => {
    const fetcher = vi.fn()
    const invalid: NizamVerifier = async () => ({ status: 'invalid-signature' })
    expect((await handleNizamWebhook(request(), config, invalid, fetcher)).status).toBe(401)
    expect((await handleNizamWebhook(request(), config, verified({ ...event, amountCents: -100 }), fetcher)).status).toBe(400)
    expect((await handleNizamWebhook(request(), config, verified({ ...event, eventId: '=formula()' }), fetcher)).status).toBe(400)
    expect((await handleNizamWebhook(request('a'.repeat(128 * 1024 + 1)), config, verified(event), fetcher)).status).toBe(413)
    expect((await handleNizamWebhook(request(), config, verified({ ...event, campaignId: 'unrelated-program' }), fetcher)).status).toBe(200)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('passes exact raw bytes to the verifier, forwards canonical fields only, and never sends secret on redirect', async () => {
    const raw = '{ "fixture": true, "unrelated": "private" }'
    // This is an injected mock verifier, NOT a Nizam signing implementation.
    const verifier = vi.fn<NizamVerifier>(async (bytes: Uint8Array) => {
      expect(new TextDecoder().decode(bytes)).toBe(raw)
      return { status: 'verified', event: { ...event, donorEmail: 'never-forward', paymentReference: 'never-forward' } }
    })
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://script.googleusercontent.com/macros/echo?fixture=1' } }))
      .mockResolvedValueOnce(Response.json({ ok: true, data: { status: 'staged' } }))
    expect((await handleNizamWebhook(request(raw), config, verifier, fetcher)).status).toBe(200)
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({ token: secret, action: 'stageNizamEvent', event })
    expect(fetcher.mock.calls[1][1]).toMatchObject({ method: 'GET' })
    expect(fetcher.mock.calls[1][1]?.body).toBeUndefined()
    expect(JSON.stringify(fetcher.mock.calls[1])).not.toContain(secret)
  })

  it('acknowledges staged retries but returns 502 on failed or unexpected upstream redirect', async () => {
    const duplicate = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, data: { status: 'duplicate' } }))
    expect(await (await handleNizamWebhook(request(), config, verified(event), duplicate)).json()).toEqual({ ok: true, message: 'Already staged.' })
    const unsafe = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://unexpected.test/' } }))
    expect((await handleNizamWebhook(request(), config, verified(event), unsafe)).status).toBe(502)
    expect(unsafe).toHaveBeenCalledOnce()
    const unavailable = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: false }))
    expect((await handleNizamWebhook(request(), config, verified(event), unavailable)).status).toBe(502)
  })
})

const script = readFileSync('docs/integrations/fundraising/NizamInbox.gs', 'utf8')
function sheetRuntime(liveWorkbook = false) {
  const data: unknown[][] = [['Event ID', 'Transaction ID', 'Campaign ID', 'Event type', 'Amount (USD cents)', 'Currency', 'Occurred at (UTC)', 'Staged at (UTC)']]
  const getRange = (row: number, col: number, height: number, width: number) => ({
    getValues: () => data.slice(row - 1, row - 1 + height).map(r => r.slice(col - 1, col - 1 + width)),
    setNumberFormat: vi.fn(),
    setValues: (values: unknown[][]) => { data[row - 1] = values[0].slice() },
    createTextFinder: (text: string) => {
      const finder = {
        matchCase: () => finder, matchEntireCell: () => finder, useRegularExpression: () => finder,
        findAll: () => data.map((r, i) => ({ r, i })).filter(({ r, i }) => i > 0 && r[col - 1] === text)
          .map(({ i }) => ({ getRow: () => i + 1 })),
      }
      return finder
    },
  })
  const sheet = { getLastRow: () => data.length, getRange }
  const getSheetByName = vi.fn((name: string) => name === 'Nizam Inbox' || (liveWorkbook && name === 'Donations') ? sheet : null)
  const openById = vi.fn(() => ({ getSheetByName }))
  const releaseLock = vi.fn(), waitLock = vi.fn()
  const props = new Map([
    ['YM_NIZAM_INBOX_SECRET', secret], ['YM_NIZAM_INBOX_SPREADSHEET_ID', 'test-workbook'],
    ['YM_NIZAM_INBOX_CAMPAIGNS', '["campaign-test"]'],
  ])
  const runtime = {
    SpreadsheetApp: { openById, flush: vi.fn() },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key: string) => props.get(key) }) },
    LockService: { getScriptLock: () => ({ waitLock, releaseLock }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (value: string) => ({ setMimeType: () => value }) },
  }
  const invoke = runInNewContext(script + '\n doPost;', runtime) as (e: { postData: { contents: string } }) => string
  return {
    data, openById, releaseLock, waitLock,
    call: (value: unknown, token = secret) =>
      JSON.parse(invoke({ postData: { contents: JSON.stringify({ token, action: 'stageNizamEvent', event: value }) } })),
  }
}

describe('isolated Apps Script Nizam inbox', () => {
  it('stages an authenticated allowed event once, retaining an exact duplicate without crediting the ledger', () => {
    const inbox = sheetRuntime()
    expect(inbox.call({ ...event, donorName: 'not stored' })).toEqual({ ok: true, data: { status: 'staged' } })
    expect(inbox.call(event)).toEqual({ ok: true, data: { status: 'duplicate' } })
    expect(inbox.data).toHaveLength(2)
    expect(inbox.data[1].slice(0, 7)).toEqual([event.eventId, event.transactionId, event.campaignId, event.type, event.amountCents, event.currency, event.occurredAt])
    expect(JSON.stringify(inbox.data)).not.toContain('not stored')
    expect(inbox.waitLock).toHaveBeenCalledTimes(2)
    expect(inbox.releaseLock).toHaveBeenCalledTimes(2)
    expect(inbox.call({ ...event, amountCents: 500 }).ok).toBe(false)
    expect(inbox.data).toHaveLength(2)
  })

  it('stores refund events separately for later reconciliation, not as donations', () => {
    const inbox = sheetRuntime()
    expect(inbox.call(event).ok).toBe(true)
    expect(inbox.call({ ...event, eventId: 'evt-refund', type: 'transaction.refunded', amountCents: 1000 }).ok).toBe(true)
    expect(inbox.data[2][3]).toBe('transaction.refunded')
    expect(inbox.data[2][4]).toBe(1000)
  })

  it('rejects unauthorized tokens, non-allowlisted campaigns, malformed IDs, and live workbooks', () => {
    const inbox = sheetRuntime()
    expect(inbox.call(event, 'wrong').ok).toBe(false)
    expect(inbox.call({ ...event, campaignId: 'another-campaign' }).ok).toBe(false)
    expect(inbox.call({ ...event, transactionId: '=malicious' }).ok).toBe(false)
    expect(inbox.openById).not.toHaveBeenCalled()
    const live = sheetRuntime(true)
    expect(live.call(event).ok).toBe(false)
    expect(live.data).toHaveLength(1)
    expect(live.releaseLock).toHaveBeenCalledOnce()
  })
})
