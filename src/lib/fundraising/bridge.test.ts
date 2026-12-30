// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import { handleFundraisingApi } from './bridge'
import type { FundraisingConfig } from './config'

const app = 'https://ym.example'
let sequence = 0
const config = (overrides: Partial<FundraisingConfig> = {}): FundraisingConfig => ({
  url: 'https://script.google.com/macros/s/test-deployment-' + ++sequence + '/exec',
  secret: 'test-only-secret-not-a-real-credential',
  demo: false,
  ...overrides,
})
const get = () => new Request(app + '/api/fundraising/summary/')
const sample = {
  total: 150, goal: 1000, channels: [{ name: 'Zelle', amount: 150, email: 'private@example.test' }],
  nn: [{ rank: 1, name: 'Sample NN', amount: 150, donor: 'Private name' }],
  subregions: [{ rank: 1, name: 'Sample SR', amount: 150 }],
  recentDonations: [{ id: 'anonymous-id', nn: 'Sample NN', sr: 'Sample SR', amount: 150, email: 'private@example.test' }],
  transactions: [{ donor: 'Private name' }],
}
const upstream = (data: unknown) => Response.json({ ok: true, data })

describe('fundraising API bridge', () => {
  it('does not call the upstream when disabled, unconfigured, or in demo', async () => {
    const fetcher = vi.fn<typeof fetch>()
    expect((await handleFundraisingApi(get(), config({ demo: true }), fetcher)).status).toBe(503)
    expect((await handleFundraisingApi(get(), config({ secret: '' }), fetcher)).status).toBe(503)
    expect((await handleFundraisingApi(get(), config({ url: 'https://example.test/exec' }), fetcher)).status).toBe(503)
    expect((await handleFundraisingApi(new Request(app + '/api/fundraising/summary/', { method: 'POST' }), config(), fetcher)).status).toBe(405)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('filters private transaction fields and caches simultaneous polls', async () => {
    const cfg = config()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => upstream(sample))
    const [a, b] = await Promise.all([
      handleFundraisingApi(get(), cfg, fetcher),
      handleFundraisingApi(get(), cfg, fetcher),
    ])
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(fetcher).toHaveBeenCalledOnce()
    const body = await a.json()
    expect(body.data.total).toBe(150)
    expect(body.data.recentDonations[0]).toEqual({ id: 'anonymous-id', nn: 'Sample NN', sr: 'Sample SR', amount: 150 })
    expect(JSON.stringify(body)).not.toContain('Private name')
    expect(JSON.stringify(body)).not.toContain('private@example.test')
    expect(body.data).not.toHaveProperty('transactions')
    expect(a.headers.get('cache-control')).toBe('no-store')
    await handleFundraisingApi(get(), cfg, fetcher)
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('does not forward authentication secrets on Google redirects', async () => {
    const cfg = config()
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://script.googleusercontent.com/macros/echo?test=1' } }))
      .mockResolvedValueOnce(upstream(sample))
    expect((await handleFundraisingApi(get(), cfg, fetcher)).status).toBe(200)
    const first = fetcher.mock.calls[0][1]
    expect(JSON.parse(String(first?.body))).toEqual({ token: cfg.secret, action: 'fundraising' })
    const [url, options] = fetcher.mock.calls[1]
    expect(url).toBe('https://script.googleusercontent.com/macros/echo?test=1')
    expect(options?.method).toBe('GET')
    expect(options?.body).toBeUndefined()
    expect(JSON.stringify(options)).not.toContain(cfg.secret)
  })

  it('rejects hostile redirects, malformed data and upstream error details', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, {
      status: 302, headers: { location: 'https://evil.test/steal' },
    }))
    expect((await handleFundraisingApi(get(), config(), fetcher)).status).toBe(502)
    expect(fetcher).toHaveBeenCalledOnce()
    const failure = await handleFundraisingApi(get(), config(),
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: false, message: 'Private sheet ID' })))
    expect(failure.status).toBe(502)
    expect(await failure.text()).not.toContain('Private sheet ID')
    expect((await handleFundraisingApi(get(), config(), vi.fn<typeof fetch>().mockResolvedValue(upstream({ total: 'invalid' })))).status).toBe(502)
  })

  it('rejects cross-origin requests without contacting Google', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const request = new Request(app + '/api/fundraising/summary/', { headers: { origin: 'https://evil.test' } })
    expect((await handleFundraisingApi(request, config(), fetcher)).status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('daily recap API boundary', () => {
  const start = '2026-12-29T12:00:00.000Z'
  const end = '2026-12-30T12:00:00.000Z'
  const data = {
    start, end, raised: 500, count: 2, goal: 1000, currentTotal: 800, previousTotal: 300,
    undatedCount: 0, unassignedNN: 0, unassignedSR: 0, nnOmitted: 0, srOmitted: 0,
    nn: [{ rank: 1, previousRank: 2, name: 'NN A', raised: 500, total: 600, privateNote: 'private' }],
    subregions: [{ rank: 1, previousRank: 1, name: 'SR A', raised: 500, total: 800 }],
    donor: 'private', receipts: ['private'],
  }
  const recapRequest = () => new Request(app + '/api/fundraising/recap/')
  it('keeps summary and recap caches separate and sends only the read action', async () => {
    const cfg = config()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
      const body = JSON.parse(String(options?.body))
      return upstream(body.action === 'dailyRecap' ? data : sample)
    })
    const summary = await handleFundraisingApi(get(), cfg, fetcher)
    expect((await summary.json()).data.total).toBe(150)
    const recap = await handleFundraisingApi(recapRequest(), cfg, fetcher, 'dailyRecap')
    expect(recap.status).toBe(200)
    const result = (await recap.json()).data
    expect(result.raised).toBe(500)
    expect(result.nn[0].previousRank).toBe(2)
    expect(JSON.stringify(result)).not.toContain('private')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body))).toEqual({ token: cfg.secret, action: 'dailyRecap' })
    await handleFundraisingApi(recapRequest(), cfg, fetcher, 'dailyRecap')
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('rejects malformed windows, ranks and write methods', async () => {
    for (const malformed of [{ ...data, start: end }, { ...data, nn: [{ ...data.nn[0], rank: 0 }] }, { ...data, raised: -1 }]) {
      const res = await handleFundraisingApi(recapRequest(), config(), vi.fn<typeof fetch>().mockResolvedValue(upstream(malformed)), 'dailyRecap')
      expect(res.status).toBe(502)
    }
    const blocked = vi.fn<typeof fetch>()
    const written = await handleFundraisingApi(new Request(app + '/api/fundraising/recap/', { method: 'POST' }), config(), blocked, 'dailyRecap')
    expect(written.status).toBe(405)
    expect(blocked).not.toHaveBeenCalled()
  })
})

describe('personalized regional standings', () => {
  const regionalSample = {
    ...sample,
    regionalStandings: [
      { sr: 'New York East', nn: 'Shelter Rock', amount: 150, private: 'do not disclose' },
      { sr: 'New York East', nn: 'NN Outside Top Five', amount: 25 },
      { sr: 'Houston', nn: 'Shelter Rock', amount: 50 },
      { sr: 'Houston', nn: 'Houston NN', amount: 200 },
    ],
  }
  it('shares national cache but derives each member’s own ranking and zero-credit roster after caching', async () => {
    const cfg = config()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => upstream(regionalSample))
    const [east, houston, publicView] = await Promise.all([
      handleFundraisingApi(get(), cfg, fetcher, 'fundraising', {
        state: 'region', name: 'New York East', memberNN: 'Shelter Rock', roster: ['Shelter Rock', 'Jamaica'],
      }),
      handleFundraisingApi(get(), cfg, fetcher, 'fundraising', {
        state: 'region', name: 'Houston', memberNN: 'Houston NN', roster: ['Houston NN'],
      }),
      handleFundraisingApi(get(), cfg, fetcher),
    ])
    expect(fetcher).toHaveBeenCalledOnce()
    const eastData = (await east.json()).data
    const houstonData = (await houston.json()).data
    const guestData = (await publicView.json()).data
    expect(eastData.personalRegion).toEqual({
      state: 'ready', name: 'New York East', memberNN: 'Shelter Rock', total: 175,
      rankings: [
        { rank: 1, name: 'Shelter Rock', amount: 150 },
        { rank: 2, name: 'NN Outside Top Five', amount: 25 },
        { rank: 3, name: 'Jamaica', amount: 0 },
      ],
    })
    expect(houstonData.personalRegion).toMatchObject({
      state: 'ready', name: 'Houston', memberNN: 'Houston NN', total: 250,
      rankings: [{ rank: 1, name: 'Houston NN', amount: 200 }, { rank: 2, name: 'Shelter Rock', amount: 50 }],
    })
    expect(guestData.personalRegion).toEqual({ state: 'guest' })
    for (const result of [eastData, houstonData, guestData]) {
      expect(result).not.toHaveProperty('regionalStandings')
      expect(result).not.toHaveProperty('channels')
      expect(result.nn).toEqual([{ rank: 1, name: 'Sample NN', amount: 150 }])
      expect(JSON.stringify(result)).not.toContain('do not disclose')
    }
  })

  it('does not fabricate zeros with old adapters or malformed standings', async () => {
    for (const data of [sample, { ...sample, regionalStandings: [{ sr: 'Houston', nn: 'Houston NN', amount: -1 }] }]) {
      const response = await handleFundraisingApi(get(), config(), vi.fn<typeof fetch>().mockResolvedValue(upstream(data)), 'fundraising', {
        state: 'region', name: 'Houston', memberNN: 'Houston NN', roster: ['Houston NN'],
      })
      expect(response.status).toBe(200)
      expect((await response.json()).data.personalRegion).toEqual({ state: 'unavailable', name: 'Houston' })
    }
  })
})
