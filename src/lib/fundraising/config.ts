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
  url: string
  secret: string
}

export function fundraisingConfig(env: NodeJS.ProcessEnv = process.env): FundraisingConfig {
  return {
    demo: isFundraisingDemo(env),
    url: env.YM_APPS_SCRIPT_URL ?? '',
    secret: env.YM_PUBLIC_API_SECRET ?? '',
  }
}

/** The exact machine-to-machine POST route has its own signature gate. */
export function isNizamWebhookRequest(pathname: string, method: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return method === 'POST' && pathname.replace(/\/$/, '') === '/api/fundraising/nizam/webhook' &&
    env.YM_NIZAM_WEBHOOK_ENABLED === 'true' && env.YM_FUNDRAISING_DEMO !== 'true'
}
