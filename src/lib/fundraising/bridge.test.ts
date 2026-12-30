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
  submissionsEnabled: false,
  ...overrides,
})
const get = (path = 'summary') => new Request(app + '/api/fundraising/' + path + '/')
const payload = { target: 'Sample NN', dare: 'Team cheer', amount: 150, requestKey: 'a'.repeat(32) }
const post = (body: unknown = payload, origin = app) => new Request(app + '/api/fundraising/dares/submit/', {
  method: 'POST',
  headers: { origin, 'content-type': 'application/json' },
  body: JSON.stringify(body),
})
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
    expect((await handleFundraisingApi(get(), ['summary'], config({ demo: true }), fetcher)).status).toBe(503)
    expect((await handleFundraisingApi(get(), ['summary'], config({ secret: '' }), fetcher)).status).toBe(503)
    expect((await handleFundraisingApi(get(), ['summary'], config({ url: 'https://example.test/exec' }), fetcher)).status).toBe(503)
    expect((await handleFundraisingApi(post(), ['dares', 'submit'], config(), fetcher)).status).toBe(403)
    expect((await handleFundraisingApi(get(), ['constructor'], config(), fetcher)).status).toBe(404)
    expect((await handleFundraisingApi(get(), ['dares', 'submit'], config(), fetcher)).status).toBe(405)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('filters private transaction fields and caches simultaneous polls', async () => {
    const cfg = config()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => upstream(sample))
    const [a, b] = await Promise.all([
      handleFundraisingApi(get(), ['summary'], cfg, fetcher),
      handleFundraisingApi(get(), ['summary'], cfg, fetcher),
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
    await handleFundraisingApi(get(), ['summary'], cfg, fetcher)
    expect(fetcher).toHaveBeenCalledOnce()
  })

  it('does not forward authentication secrets on Google redirects', async () => {
    const cfg = config()
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://script.googleusercontent.com/macros/echo?test=1' } }))
      .mockResolvedValueOnce(upstream(sample))
    expect((await handleFundraisingApi(get(), ['summary'], cfg, fetcher)).status).toBe(200)
    const first = fetcher.mock.calls[0][1]
    expect(JSON.parse(String(first?.body))).toEqual({ token: cfg.secret, action: 'fundraising', payload: null })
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
    expect((await handleFundraisingApi(get(), ['summary'], config(), fetcher)).status).toBe(502)
    expect(fetcher).toHaveBeenCalledOnce()
    const failure = await handleFundraisingApi(get(), ['summary'], config(),
      vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: false, message: 'Private sheet ID' })))
    expect(failure.status).toBe(502)
    expect(await failure.text()).not.toContain('Private sheet ID')
    expect((await handleFundraisingApi(get(), ['summary'], config(), vi.fn<typeof fetch>().mockResolvedValue(upstream({ total: 'invalid' })))).status).toBe(502)
  })

  it('keeps dare config read-only and exposes only completed HTTPS videos', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(upstream({
      config: { amount: 150, enabled: true, paymentUrl: 'https://private.test' },
      items: [
        { id: 'pending', completed: false, videoUrl: 'https://video.test/pending' },
        { id: 'done', completed: true, videoUrl: 'https://video.test/done' },
        { id: 'unsafe', completed: true, videoUrl: 'javascript:alert(1)' },
      ],
      updatedAt: '2026-12-30T12:00:00Z',
    }))
    const response = await handleFundraisingApi(get('dares'), ['dares'], config(), fetcher)
    const data = (await response.json()).data
    expect(data.config).toEqual({ amount: 150, enabled: false })
    expect(data.items.map((item: { videoUrl: string }) => item.videoUrl)).toEqual(['', 'https://video.test/done', ''])
  })

  it('validates dare submissions and forwards only approved fields', async () => {
    const cfg = config({ submissionsEnabled: true })
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(upstream({ id: 'pending', amount: 150, paymentUrl: 'https://pay.test/donate', donor: 'Private name' }))
    expect((await handleFundraisingApi(post(payload, 'https://evil.test'), ['dares', 'submit'], cfg, fetcher)).status).toBe(403)
    expect((await handleFundraisingApi(post({ ...payload, amount: -1 }), ['dares', 'submit'], cfg, fetcher)).status).toBe(400)
    expect(fetcher).not.toHaveBeenCalled()
    const response = await handleFundraisingApi(post({ ...payload, admin: true }), ['dares', 'submit'], cfg, fetcher)
    expect(response.status).toBe(200)
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).payload).toEqual(payload)
    expect((await response.json()).data).toEqual({ id: 'pending', amount: 150, paymentUrl: 'https://pay.test/donate' })
  })
})
