/** Only the campaign display and its four known endpoints can be opened publicly.
 * No other YM routes or Supabase member records are included.
 */
const OPEN_PATHS = new Set([
  '/fundraising',
  '/fundraising/dares',
  '/api/fundraising/summary',
  '/api/fundraising/dares/config',
  '/api/fundraising/dares',
  '/api/fundraising/dares/submit',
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
  submissionsEnabled: boolean
  url: string
  secret: string
}

export function fundraisingConfig(env: NodeJS.ProcessEnv = process.env): FundraisingConfig {
  return {
    demo: isFundraisingDemo(env),
    submissionsEnabled: env.YM_FUNDRAISING_ENABLE_DARE_SUBMISSIONS === 'true',
    url: env.YM_APPS_SCRIPT_URL ?? '',
    secret: env.YM_PUBLIC_API_SECRET ?? '',
  }
}
