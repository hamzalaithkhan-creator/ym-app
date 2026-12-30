import { createHash } from 'node:crypto'

import type { FundraisingConfig } from './config'

type RecordData = Record<string, unknown>
interface CacheEntry {
  expires: number
  data: RecordData
}
const cache = new Map<string, CacheEntry>()
const inFlight = new Map<string, Promise<RecordData>>()
const isRecord = (v: unknown): v is RecordData => Boolean(v && typeof v === 'object' && !Array.isArray(v))
const isString = (v: unknown): v is string => typeof v === 'string'
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const json = (data: RecordData, status = 200) => Response.json(data, {
  status,
  headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
})
const error = (message: string, status: number) => json({ ok: false, message }, status)

function validEndpoint(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.host === 'script.google.com' &&
      /^\/(?:macros\/s|a\/macros\/[^/]+\/s)\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname) &&
      !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}

/** Bound the complete stream, even without a Content-Length header. */
async function readJson(message: Response, limit: number): Promise<unknown> {
  if (Number(message.headers.get('content-length') || 0) > limit || !message.body) throw new Error('Size')
  const reader = message.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw new Error('Size')
    }
    text += decoder.decode(value, { stream: true })
  }
  return JSON.parse(text + decoder.decode())
}

function scalars(value: unknown, keys: string[]): RecordData {
  if (!isRecord(value)) throw new Error('Invalid upstream data')
  return Object.fromEntries(keys.filter(k =>
    value[k] === null || isString(value[k]) || isNumber(value[k]) || typeof value[k] === 'boolean'
  ).map(k => [k, value[k]]))
}
function rows(value: unknown, keys: string[]): RecordData[] {
  if (!Array.isArray(value)) throw new Error('Invalid upstream data')
  return value.filter(isRecord).map(row => scalars(row, keys))
}
/** The Apps Script adapter already allowlists fields; repeat the boundary here
 * so a broader legacy response cannot disclose a raw transaction or admin data.
 */
function publicData(data: unknown): RecordData {
  if (!isRecord(data) || !isNumber(data.total)) throw new Error('Invalid fundraising total')
  return {
    ...scalars(data, ['title', 'total', 'goal', 'progress', 'mode', 'count', 'unassignedNN', 'unassignedSR', 'updatedAt']),
    channels: rows(data.channels, ['name', 'amount', 'goal', 'progress']),
    nn: rows(data.nn, ['rank', 'name', 'amount']),
    subregions: rows(data.subregions, ['rank', 'name', 'amount']),
    ...(Array.isArray(data.recentDonations) ? { recentDonations: rows(data.recentDonations, ['id', 'amount', 'nn', 'sr']).slice(-60) } : {}),
  }
}

async function requestUpstream(config: FundraisingConfig, fetcher: typeof fetch): Promise<RecordData> {
  const signal = AbortSignal.timeout(20_000)
  let response = await fetcher(config.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ token: config.secret, action: 'fundraising' }),
    redirect: 'manual',
    cache: 'no-store',
    signal,
  })
  // Apps Script ContentService returns a one-time Googleusercontent GET URL.
  // Never forward the bridge secret to another host or follow a POST-preserving redirect.
  for (let i = 0; i < 3 && [301, 302, 303].includes(response.status); i++) {
    const location = response.headers.get('location')
    if (!location) throw new Error('Missing redirect')
    const next = new URL(location, response.url || config.url)
    if (next.protocol !== 'https:' || !['script.googleusercontent.com', 'script.google.com'].includes(next.host) || next.username || next.password) {
      throw new Error('Unexpected redirect')
    }
    await response.body?.cancel()
    response = await fetcher(next.href, { method: 'GET', redirect: 'manual', cache: 'no-store', signal })
  }
  if (!response.ok) throw new Error('Upstream unavailable')
  const result = await readJson(response, 2_000_000)
  if (!isRecord(result) || result.ok !== true) throw new Error('Upstream authentication or configuration failed')
  return publicData(result.data)
}

/** Cache only read results within this server instance, and coalesce simultaneous polls. */
async function load(config: FundraisingConfig, fetcher: typeof fetch): Promise<RecordData> {
  const key = createHash('sha256').update(JSON.stringify([config.url, config.secret])).digest('hex')
  const hit = cache.get(key)
  if (hit && hit.expires > Date.now()) return hit.data
  const pending = inFlight.get(key)
  if (pending) return pending
  const promise = requestUpstream(config, fetcher).then(data => {
    cache.set(key, { data, expires: Date.now() + 5_000 })
    return data
  }).finally(() => inFlight.delete(key))
  inFlight.set(key, promise)
  return promise
}

export async function handleFundraisingApi(request: Request, config: FundraisingConfig, fetcher: typeof fetch = fetch): Promise<Response> {
  if (request.method !== 'GET') return error('Method not allowed.', 405)
  if (config.demo) return error('Demo preview: no live API requests.', 503)
  const origin = request.headers.get('origin')
  if (origin && origin !== new URL(request.url).origin) return error('Origin not allowed.', 403)
  if (!validEndpoint(config.url) || config.secret.length < 32) return error('Fundraising API is not configured yet. Contact the organizer.', 503)
  try {
    const data = await load(config, fetcher)
    return json({ ok: true, data })
  } catch {
    return error('Unable to reach the fundraising API. Check the Apps Script deployment and secret.', 502)
  }
}
