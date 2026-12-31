// @vitest-environment node
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const probe = readFileSync('docs/integrations/fundraising/NizamWebhook.gs', 'utf8')
const adapter = readFileSync('docs/integrations/fundraising/PublicDashboardApi.gs', 'utf8')
const key = 'a'.repeat(64)

function setup() {
  const properties = new Map([
    ['YM_NIZAM_PROBE_KEY', key],
    ['YM_NIZAM_PROBE_COUNT', '0'],
    ['YM_NIZAM_PROBE_EXPIRES', String(Date.now() + 60_000)],
  ])
  const read = vi.fn(() => ({ total: 500, goal: 1000 }))
  const invoke = runInNewContext(probe + '\n' + adapter + '\n doPost;', {
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (name: string) => properties.get(name) ?? null,
        setProperties: (values: Record<string, string>) =>
          Object.entries(values).forEach(([name, value]) => properties.set(name, value)),
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    HtmlService: { createHtmlOutput: (value: string) => value },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (value: string) => ({ setMimeType: () => value }) },
    Utilities: {
      computeHmacSha256Signature: (value: string, secret: string) => createHmac('sha256', secret).update(value).digest(),
      base64EncodeWebSafe: (value: Buffer) => value.toString('base64url'),
    },
    getLiveFundraisingData: read,
  }) as (event: unknown) => string
  const payload = {
    id: 'de_test_example',
    type: 'transaction.succeeded',
    data: { object: { lines: [{ campaign: { id: 'private-campaign', name: 'private-name' }, amounts: { amount: 5000 }, donor: { email: 'private@example.test' } }] } },
  }
  const send = (body: unknown = payload, parameters: Record<string, string[]> = { nizamProbe: ['1'], key: [key] }) =>
    invoke({ parameters, postData: { contents: JSON.stringify(body) } })
  return { properties, payload, send, read }
}

describe('temporary Nizam schema probe', () => {
  it('captures synthetic schema only and acknowledges without a JSON redirect', () => {
    const { properties, send, payload, read } = setup()
    expect(send()).toBe('<p>received</p>')
    expect(properties.get('YM_NIZAM_PROBE_COUNT')).toBe('1')
    const value = properties.get('YM_NIZAM_PROBE_DELIVERY_1')!
    expect(JSON.parse(value)).toMatchObject({ eventType: 'transaction.succeeded' })
    expect(JSON.parse(value).shape).toContain('amount:number')
    expect(JSON.parse(value).shape).toContain('campaign')
    expect(value).not.toMatch(/private-campaign|private-name|private@example|5000|de_test_example/)
    expect(send()).toBe('<p>duplicate</p>')
    expect(send({ ...payload, id: 'de_test_refund', type: 'transaction.refunded' })).toBe('<p>received</p>')
    expect(properties.get('YM_NIZAM_PROBE_COUNT')).toBe('2')
    expect(read).not.toHaveBeenCalled()
  })

  it('ignores real events, invalid keys and expired diagnostic windows', () => {
    const { properties, send, payload, read } = setup()
    expect(send({ ...payload, id: 'de_actual' })).toBe('<p>ignored</p>')
    expect(send(payload, { nizamProbe: ['1'], key: ['wrong'] })).toBe('<p>inactive</p>')
    expect(send(payload, { nizamProbe: ['1'], key: [key, key] })).toBe('<p>inactive</p>')
    expect(JSON.parse(send(payload, { nizamProbe: ['1', '1'], key: [key] })).ok).toBe(false)
    properties.set('YM_NIZAM_PROBE_EXPIRES', '0')
    expect(send()).toBe('<p>inactive</p>')
    expect(properties.get('YM_NIZAM_PROBE_COUNT')).toBe('0')
    expect(read).not.toHaveBeenCalled()
  })
})
