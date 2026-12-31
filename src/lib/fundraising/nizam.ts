
/** Internal, normalized representation, NOT the Nizam wire schema. No donor
 * fields or raw webhook bodies are ever forwarded to the Google inbox. All
 * monetary values are integer USD cents, including positive refund amounts.
 */
export interface NizamEvent {
  eventId: string
  transactionId: string
  campaignId: string
  type: 'transaction.succeeded' | 'transaction.refunded'
  amountCents: number
  currency: 'USD'
  occurredAt: string
}

/** Same-project import requires provider-stable original and operation line IDs. */
export interface NizamLine extends NizamEvent {
  lineId: string
  operationId: string
}

export interface NizamConfig {
  enabled: boolean
  sameProject: boolean
  inboxUrl: string
  inboxSecret: string
  campaignIds: ReadonlySet<string>
}

type VerificationResult =
  | { status: 'verified'; event: unknown }
  | { status: 'ignored' }
  | { status: 'invalid-signature' }
  | { status: 'invalid-payload' }

/** Once Nizam supplies the contract, the adapter must authenticate the ORIGINAL
 * bytes using its documented signing scheme before decoding any payload.
 * "ignored" is allowed only for a successfully authenticated irrelevant event.
 */
export type NizamVerifier = (raw: Uint8Array, headers: Headers) => Promise<VerificationResult>

const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value)

export function nizamConfig(env: NodeJS.ProcessEnv = process.env): NizamConfig {
  let campaignIds = new Set<string>()
  try {
    const parsed: unknown = JSON.parse(env.YM_NIZAM_CAMPAIGN_IDS || '[]')
    if (Array.isArray(parsed) && parsed.length <= 500 && parsed.every(id)) campaignIds = new Set(parsed)
  } catch { /* Fail closed: no campaigns authorized. */ }
  return {
    enabled: env.YM_NIZAM_WEBHOOK_ENABLED === 'true' && env.YM_FUNDRAISING_DEMO !== 'true',
    sameProject: env.YM_NIZAM_SAME_PROJECT === 'true',
    inboxUrl: env.YM_NIZAM_INBOX_URL ?? '',
    inboxSecret: env.YM_NIZAM_INBOX_SECRET ?? '',
    campaignIds,
  }
}


function normalize(value: unknown): NizamEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const e = value as Record<string, unknown>
  if (!id(e.eventId) || !id(e.transactionId) || !id(e.campaignId) ||
      (e.type !== 'transaction.succeeded' && e.type !== 'transaction.refunded') ||
      typeof e.amountCents !== 'number' || !Number.isSafeInteger(e.amountCents) || e.amountCents <= 0 ||
      e.currency !== 'USD' || typeof e.occurredAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(e.occurredAt) ||
      !Number.isFinite(Date.parse(e.occurredAt)) || new Date(e.occurredAt).toISOString() !== e.occurredAt) return null
  return {
    eventId: e.eventId, transactionId: e.transactionId, campaignId: e.campaignId,
    type: e.type, amountCents: e.amountCents, currency: e.currency, occurredAt: e.occurredAt,
  }
}

function normalizeBatch(value: unknown): NizamLine[] | null {
  // No scalar fallback: same-project accounting needs exact line identities.
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) return null
  const lines: NizamLine[] = []
  for (const raw of value) {
    const event = normalize(raw)
    if (!event || !id(raw.lineId) || !id(raw.operationId)) return null
    lines.push({ ...event, lineId: raw.lineId, operationId: raw.operationId })
  }
  if (lines.some(e => e.eventId !== lines[0].eventId || e.type !== lines[0].type)) return null
  return lines
}

const respond = (status: number, message: string) => Response.json({ ok: status < 300, message }, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
})

function validInboxUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.host === 'script.google.com' &&
      /^\/(?:macros\/s|a\/macros\/[^/]+\/s)\/[A-Za-z0-9_-]+\/exec$/.test(url.pathname) &&
      !url.username && !url.password && !url.search && !url.hash
  } catch { return false }
}

const MAX_BODY = 128 * 1024

async function boundedBytes(message: Request | Response, limit: number): Promise<Uint8Array> {
  if (Number(message.headers.get('content-length') || 0) > limit || !message.body) throw new Error('Size')
  const reader = message.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) { await reader.cancel(); throw new Error('Size') }
    chunks.push(value)
  }
  const raw = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.byteLength }
  return raw
}

/** Send only the canonical allowlisted event to a SEPARATE, isolated Sheets
 * inbox. The read-only dashboard bridge and its credential stay unchanged.
 */
async function stageEvent(config: NizamConfig, event: NizamEvent | NizamLine[], fetcher: typeof fetch): Promise<'staged' | 'duplicate'> {
  const signal = AbortSignal.timeout(20_000)
  let response = await fetcher(config.inboxUrl, {
    method: 'POST', redirect: 'manual', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(Array.isArray(event)
      ? { token: config.inboxSecret, action: 'ingestNizamLines', lines: event }
      : { token: config.inboxSecret, action: 'stageNizamEvent', event }),
  })
  // ContentService redirects to a one-time Google URL. Never resend the secret.
  for (let i = 0; i < 3 && [301, 302, 303].includes(response.status); i++) {
    const location = response.headers.get('location')
    if (!location) throw new Error('Missing redirect')
    const next = new URL(location, response.url || config.inboxUrl)
    if (next.protocol !== 'https:' || next.host !== 'script.googleusercontent.com' || next.username || next.password) {
      throw new Error('Invalid redirect')
    }
    await response.body?.cancel()
    response = await fetcher(next.href, { method: 'GET', redirect: 'manual', cache: 'no-store', signal })
  }
  if (!response.ok) throw new Error('Inbox unavailable')
  const result = JSON.parse(new TextDecoder().decode(await boundedBytes(response, 8192)))
  if (result?.ok !== true || !['staged', 'duplicate'].includes(result?.data?.status)) throw new Error('Inbox rejected event')
  return result.data.status
}

/**
 * Safe-by-default webhook pipeline. The Nizam-specific verifier is deliberately
 * an explicit dependency: NEVER assume Stripe/Svix semantics or accept unsigned
 * data. With no vendor contract, the real route is disabled even if accidentally
 * enabled via environment.
 */
export async function handleNizamWebhook(
  request: Request,
  config: NizamConfig,
  verifier: NizamVerifier | null,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== 'POST') return respond(405, 'Method not allowed.')
  if (!config.enabled || !verifier || !validInboxUrl(config.inboxUrl) || config.inboxSecret.length < 32 ||
      config.campaignIds.size === 0) return respond(503, 'Nizam webhook receiver not configured.')
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return respond(415, 'Unsupported content type.')
  }
  let raw: Uint8Array
  try { raw = await boundedBytes(request, MAX_BODY) } catch { return respond(413, 'Request too large or unreadable.') }
  let checked: VerificationResult
  try { checked = await verifier(raw, request.headers) } catch { return respond(400, 'Invalid event.') }
  if (checked.status === 'invalid-signature') return respond(401, 'Invalid signature.')
  if (checked.status === 'invalid-payload') return respond(400, 'Invalid event.')
  if (checked.status === 'ignored') return respond(200, 'Ignored.')
  if (config.sameProject) {
    const batch = normalizeBatch(checked.event)
    if (!batch) return respond(400, 'Invalid line batch.')
    // A signed synthetic test must never write a real ledger row.
    if (batch[0].eventId.startsWith('de_test_')) return respond(200, 'Test event verified.')
    const allowed = batch.filter(line => config.campaignIds.has(line.campaignId))
    if (!allowed.length) return respond(200, 'Ignored.')
    try {
      const status = await stageEvent(config, allowed, fetcher)
      return respond(200, status === 'duplicate' ? 'Already staged.' : 'Staged.')
    } catch { return respond(502, 'Inbox temporarily unavailable.') }
  }
  const event = normalize(checked.event)
  if (!event) return respond(400, 'Invalid event.')
  // Other campaigns belong to other fundraising programs. Do not store them.
  if (!config.campaignIds.has(event.campaignId)) return respond(200, 'Ignored.')
  try {
    const status = await stageEvent(config, event, fetcher)
    return respond(200, status === 'duplicate' ? 'Already staged.' : 'Staged.')
  } catch {
    // Return a non-2xx response so a delivery retry can safely attempt again.
    return respond(502, 'Inbox temporarily unavailable.')
  }
}
