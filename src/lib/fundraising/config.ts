/** Only the campaign display and its two read-only API endpoints can be opened publicly.
 * No other YM routes or Supabase member records are included.
 */
const OPEN_PATHS = new Set([
  '/fundraising',
  '/api/fundraising/summary',
  '/api/fundraising/recap',
])

export function isFundraisingDemo(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'development' && env.YM_FUNDRAISING_DEMO === 'true'
}

export function isFundraisingOpen(env: NodeJS.ProcessEnv = process.env): boolean {
  return isFundraisingDemo(env) || env.YM_FUNDRAISING_PUBLIC === 'true'
}

export function isOpenFundraisingPath(pathname: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return isFundraisingOpen(env) && OPEN_PATHS.has(pathname.replace(/\/$/, ''))
}

export interface FundraisingConfig {
  demo: boolean
  enabled: boolean
}

export function fundraisingConfig(env: NodeJS.ProcessEnv = process.env): FundraisingConfig {
  return {
    demo: isFundraisingDemo(env),
    enabled: env.YM_FUNDRAISING_ENABLED === 'true' && Boolean(env.NEXT_PUBLIC_SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY),
  }
}

/** Exact machine-to-machine POST routes have independent server-side gates. */
export function isNizamWebhookRequest(pathname: string, method: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (method !== 'POST' || env.YM_FUNDRAISING_DEMO === 'true') return false
  const path = pathname.replace(/\/$/, '')
  return (path === '/api/fundraising/nizam/webhook' && env.YM_NIZAM_WEBHOOK_ENABLED === 'true') ||
    (path === '/api/fundraising/nizam/probe' && env.YM_NIZAM_PROBE_ENABLED === 'true')
}
