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
