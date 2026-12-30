// @vitest-environment node
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const source = readFileSync('docs/integrations/fundraising/PublicDashboardApi.gs', 'utf8')
const secret = 'mock-only-secret-for-adapter-test'
function adapter() {
  const read = vi.fn(() => ({
    total: 150, goal: 1000, channels: [{ name: 'Zelle', amount: 150, email: 'private' }],
    nn: [{ name: 'Shelter Rock', rank: 1, amount: 150 }],
    subregions: [{ name: 'New York East', rank: 1, amount: 150 }],
    recentDonations: [{ id: 'anon', amount: 150, nn: 'Shelter Rock', sr: 'New York East', donor: 'private' }],
    transactions: ['private'],
  }))
  const runtime = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => secret }) },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (value: string) => ({ setMimeType: () => value }),
    },
    getLiveFundraisingData: read,
  }
  const invoke = runInNewContext(source + '\n doPost;', runtime) as (e: { postData: { contents: string } }) => string
  return {
    read,
    call: (token: string, action: string) => JSON.parse(invoke({ postData: { contents: JSON.stringify({ token, action }) } })),
  }
}

describe('Apps Script read-only adapter', () => {
  it('rejects unauthenticated or unknown requests before reading anything', () => {
    const { call, read } = adapter()
    expect(call('incorrect', 'fundraising').ok).toBe(false)
    expect(call(secret, 'recordDonation').ok).toBe(false)
    expect(call(secret, 'submitDare').ok).toBe(false)
    expect(read).not.toHaveBeenCalled()
  })

  it('reuses the organizer’s existing read function and preserves NN/SR events', () => {
    const { call, read } = adapter()
    const result = call(secret, 'fundraising')
    expect(result.ok).toBe(true)
    expect(result.data.total).toBe(150)
    expect(result.data.recentDonations).toEqual([{ id: 'anon', amount: 150, nn: 'Shelter Rock', sr: 'New York East' }])
    expect(JSON.stringify(result)).not.toContain('private')
    expect(read).toHaveBeenCalledOnce()
  })
})
