import { createHash } from 'node:crypto'

import type { FundraisingConfig } from './config'
import { personalRegion } from './region'
import type { FundraisingViewer, RegionalCredit } from './region'

type RecordData = Record<string, unknown>
type FundraisingAction = 'fundraising' | 'dailyRecap'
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
/** Older adapters and an isolated regional read failure must not break the
 * national view. Malformed regional data is unavailable, never a zero balance.
 */
function regionalCredits(value: unknown): RegionalCredit[] | null {
  if (!Array.isArray(value) || value.length > 5000) return null
  const result: RegionalCredit[] = []
  for (const row of value) {
    if (!isRecord(row) || !isString(row.sr) || !row.sr.trim() || !isString(row.nn) ||
      !row.nn.trim() || !isNumber(row.amount) || row.amount < 0) return null
    result.push({ sr: row.sr, nn: row.nn, amount: row.amount })
  }
  return result
}

/** The Apps Script adapter already allowlists fields; repeat the boundary here
 * so a broader legacy response cannot disclose a raw transaction or admin data.
 */
function publicData(data: unknown): RecordData {
  if (!isRecord(data) || !isNumber(data.total)) throw new Error('Invalid fundraising total')
  return {
    ...scalars(data, ['title', 'total', 'goal', 'progress', 'mode', 'count', 'unassignedNN', 'unassignedSR', 'updatedAt']),
    regionalStandings: regionalCredits(data.regionalStandings),
    nn: rows(data.nn, ['rank', 'name', 'amount']),
    subregions: rows(data.subregions, ['rank', 'name', 'amount']),
    ...(Array.isArray(data.recentDonations) ? { recentDonations: rows(data.recentDonations, ['id', 'amount', 'nn', 'sr']).slice(-60) } : {}),
  }
}


/** Daily recap has its own strict data boundary and never returns raw receipts. */
function publicRecapData(data: unknown): RecordData {
  if (!isRecord(data)) throw new Error('Invalid recap')
  const nonnegative = (value: unknown): value is number => isNumber(value) && value >= 0
  const rank = (value: unknown): value is number => nonnegative(value) && Number.isInteger(value) && value > 0
  const whole = (value: unknown): value is number => nonnegative(value) && Number.isInteger(value)
  const totals = ['raised', 'goal', 'currentTotal', 'unassignedNN', 'unassignedSR'] as const
  const counts = ['count', 'undatedCount', 'nnOmitted', 'srOmitted'] as const
  if (!isString(data.start) || !isString(data.end) ||
      !Number.isFinite(Date.parse(data.start)) || !Number.isFinite(Date.parse(data.end)) ||
      Date.parse(data.end) - Date.parse(data.start) !== 86_400_000 ||
      totals.some(field => !nonnegative(data[field])) || counts.some(field => !whole(data[field])) ||
      (data.previousTotal !== null && !nonnegative(data.previousTotal))) {
    throw new Error('Invalid recap')
  }
  const rankRows = (value: unknown) => {
    if (!Array.isArray(value) || value.length > 500) throw new Error('Invalid recap rankings')
    return value.map(row => {
      if (!isRecord(row) || !rank(row.rank) || (row.previousRank !== null && !rank(row.previousRank)) ||
          !isString(row.name) || !nonnegative(row.raised) || !nonnegative(row.total)) {
        throw new Error('Invalid recap ranking')
      }
      return scalars(row, ['rank', 'previousRank', 'name', 'raised', 'total'])
    })
  }
  return {
    ...scalars(data, ['start', 'end', 'previousTotal', ...totals, ...counts]),
    nn: rankRows(data.nn),
    subregions: rankRows(data.subregions),
  }
}

async function requestUpstream(config: FundraisingConfig, fetcher: typeof fetch, action: FundraisingAction): Promise<RecordData> {
  const signal = AbortSignal.timeout(20_000)
  let response = await fetcher(config.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ token: config.secret, action }),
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
  return action === 'dailyRecap' ? publicRecapData(result.data) : publicData(result.data)
}

/** Cache only read results within this server instance, and coalesce simultaneous polls. */
async function load(config: FundraisingConfig, fetcher: typeof fetch, action: FundraisingAction): Promise<RecordData> {
  const key = createHash('sha256').update(JSON.stringify([config.url, config.secret, action])).digest('hex')
  const hit = cache.get(key)
  if (hit && hit.expires > Date.now()) return hit.data
  const pending = inFlight.get(key)
  if (pending) return pending
  const promise = requestUpstream(config, fetcher, action).then(data => {
    cache.set(key, { data, expires: Date.now() + (action === 'dailyRecap' ? 60_000 : 5_000) })
    return data
  }).finally(() => inFlight.delete(key))
  inFlight.set(key, promise)
  return promise
}

export async function handleFundraisingApi(request: Request, config: FundraisingConfig, fetcher: typeof fetch = fetch, action: FundraisingAction = 'fundraising', viewer: FundraisingViewer = { state: 'guest' }): Promise<Response> {
  if (request.method !== 'GET') return error('Method not allowed.', 405)
  if (config.demo) return error('Demo preview: no live API requests.', 503)
  const origin = request.headers.get('origin')
  if (origin && origin !== new URL(request.url).origin) return error('Origin not allowed.', 403)
  if (!validEndpoint(config.url) || config.secret.length < 32) return error('Fundraising API is not configured yet. Contact the organizer.', 503)
  try {
    const data = await load(config, fetcher, action)
    if (action === 'dailyRecap') return json({ ok: true, data })
    // The cached result is national, never personalized. Select only the
    // authorized member's SR *after* loading it; do not expose the full array.
    const { regionalStandings, ...national } = data
    return json({ ok: true, data: {
      ...national, personalRegion: personalRegion(viewer, regionalCredits(regionalStandings)),
    } })
  } catch {
    return error('Unable to reach the fundraising API. Check the Apps Script deployment and secret.', 502)
  }
}
