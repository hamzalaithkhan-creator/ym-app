import { createHash } from 'node:crypto'

import type { FundraisingConfig } from './config'

type Action = 'fundraising' | 'dareConfig' | 'dareBoard' | 'submitDare'
interface Operation {
  method: 'GET' | 'POST'
  action: Action
  ttl: number
}
const OPERATIONS: Record<string, Operation> = {
  summary: { method: 'GET', action: 'fundraising', ttl: 5_000 },
  'dares/config': { method: 'GET', action: 'dareConfig', ttl: 10_000 },
  dares: { method: 'GET', action: 'dareBoard', ttl: 10_000 },
  'dares/submit': { method: 'POST', action: 'submitDare', ttl: 0 },
}
type RecordData = Record<string, unknown>
interface DarePayload {
  target: string
  dare: string
  amount: number
  requestKey: string
}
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
async function readJson(message: Request | Response, limit: number): Promise<unknown> {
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

function parseDare(value: unknown): DarePayload | null {
  if (!isRecord(value) || !isString(value.target) || !isString(value.dare) ||
      !isNumber(value.amount) || !isString(value.requestKey)) return null
  const target = value.target.trim()
  const dare = value.dare.trim()
  if (!target || target.length > 100 || !dare || dare.length > 300 ||
      value.amount <= 0 || value.amount > 10_000_000 || !/^[a-f0-9]{32}$/i.test(value.requestKey)) return null
  return { target, dare, amount: value.amount, requestKey: value.requestKey }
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
function httpsUrl(value: unknown): string {
  if (!isString(value)) return ''
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

/** The Apps Script adapter already allowlists fields; repeat the boundary here
 * so a broader legacy response cannot disclose a raw transaction or admin data.
 */
function publicData(action: Action, data: unknown, submissions: boolean): RecordData {
  if (!isRecord(data)) throw new Error('Invalid upstream data')
  if (action === 'fundraising') {
    if (!isNumber(data.total)) throw new Error('Invalid fundraising total')
    return {
      ...scalars(data, ['title', 'total', 'goal', 'progress', 'mode', 'count', 'unassignedNN', 'unassignedSR', 'updatedAt']),
      channels: rows(data.channels, ['name', 'amount', 'goal', 'progress']),
      nn: rows(data.nn, ['rank', 'name', 'amount']),
      subregions: rows(data.subregions, ['rank', 'name', 'amount']),
      ...(Array.isArray(data.recentDonations) ? { recentDonations: rows(data.recentDonations, ['id', 'amount', 'nn', 'sr']).slice(-60) } : {}),
    }
  }
  const dareConfig = (value: unknown) => {
    if (!isRecord(value) || !isNumber(value.amount)) throw new Error('Invalid dare config')
    return { amount: value.amount, enabled: submissions && value.enabled === true }
  }
  if (action === 'dareConfig') return dareConfig(data)
  if (action === 'dareBoard') {
    return {
      config: dareConfig(data.config),
      updatedAt: isString(data.updatedAt) ? data.updatedAt : '',
      items: rows(data.items, ['id', 'date', 'dare', 'target', 'amountLabel', 'status', 'paymentVerified', 'completed', 'videoUrl'])
        .map(item => ({ ...item, videoUrl: item.completed === true ? httpsUrl(item.videoUrl) : '' })),
    }
  }
  if (!isString(data.id) || !isNumber(data.amount) || !httpsUrl(data.paymentUrl)) throw new Error('Invalid dare receipt')
  return { id: data.id, amount: data.amount, paymentUrl: httpsUrl(data.paymentUrl) }
}

class UpstreamRejection extends Error {}
const SAFE_DARE_ERRORS = /^(Invalid submission\.|Dare donations are not open yet\.|The donation amount changed\.|The challenge queue is busy\.|Many challenges are being submitted\.|Submission already exists\.|Your earlier request used a different donation amount\.|Dare must be between|Challenged person \/ team must be between|Enter a dare and the person or team)/

async function requestUpstream(operation: Operation, payload: DarePayload | null, config: FundraisingConfig, fetcher: typeof fetch): Promise<RecordData> {
  const signal = AbortSignal.timeout(20_000)
  let response = await fetcher(config.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ token: config.secret, action: operation.action, payload }),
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
  if (!isRecord(result)) throw new Error('Invalid response')
  if (result.ok !== true) {
    if (operation.action === 'submitDare' && isString(result.message) && SAFE_DARE_ERRORS.test(result.message)) {
      throw new UpstreamRejection(result.message.slice(0, 300))
    }
    throw new Error('Upstream authentication or configuration failed')
  }
  return publicData(operation.action, result.data, config.submissionsEnabled)
}

/** Cache only read results within this server instance, and coalesce simultaneous polls. */
async function load(operation: Operation, payload: DarePayload | null, config: FundraisingConfig, fetcher: typeof fetch): Promise<RecordData> {
  if (!operation.ttl) return requestUpstream(operation, payload, config, fetcher)
  const key = createHash('sha256').update(JSON.stringify([operation.action, config.url, config.secret, config.submissionsEnabled])).digest('hex')
  const hit = cache.get(key)
  if (hit && hit.expires > Date.now()) return hit.data
  const pending = inFlight.get(key)
  if (pending) return pending
  const promise = requestUpstream(operation, payload, config, fetcher).then(data => {
    cache.set(key, { data, expires: Date.now() + operation.ttl })
    return data
  }).finally(() => inFlight.delete(key))
  inFlight.set(key, promise)
  return promise
}

export async function handleFundraisingApi(request: Request, parts: string[], config: FundraisingConfig, fetcher: typeof fetch = fetch): Promise<Response> {
  const key = parts.join('/')
  const operation = Object.hasOwn(OPERATIONS, key) ? OPERATIONS[key] : undefined
  if (!operation) return error('Not found.', 404)
  if (operation.method !== request.method) return error('Method not allowed.', 405)
  if (config.demo) return error('Demo preview: no live API requests or writes.', 503)
  if (operation.method === 'POST' && !config.submissionsEnabled) return error('Dare submissions are not enabled yet.', 403)
  const origin = request.headers.get('origin')
  if (origin && origin !== new URL(request.url).origin) return error('Origin not allowed.', 403)
  if (!validEndpoint(config.url) || config.secret.length < 32) return error('Fundraising API is not configured yet. Contact the organizer.', 503)

  let payload: DarePayload | null = null
  if (operation.method === 'POST') {
    if (!origin) return error('A same-site request is required.', 403)
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return error('Expected JSON.', 415)
    try { payload = parseDare(await readJson(request, 4096)) } catch { /* invalid body */ }
    if (!payload) return error('Enter a valid dare and target.', 400)
  }
  try {
    const data = await load(operation, payload, config, fetcher)
    return json({ ok: true, data })
  } catch (cause) {
    if (cause instanceof UpstreamRejection) return error(cause.message, 400)
    return error('Unable to reach the fundraising API. Check the Apps Script deployment and secret.', 502)
  }
}
