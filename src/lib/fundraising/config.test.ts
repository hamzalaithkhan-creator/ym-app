import { describe, expect, it } from 'vitest'

import { isFundraisingDemo, isOpenFundraisingPath, fundraisingConfig } from './config'

describe('fundraising access settings', () => {
  it('keeps public access, demo and writes disabled by default', () => {
    expect(isOpenFundraisingPath('/fundraising/', {})).toBe(false)
    expect(fundraisingConfig({})).toEqual({ demo: false, submissionsEnabled: false, url: '', secret: '' })
  })

  it('opens only the exact campaign paths, never the rest of YM', () => {
    const env = { YM_FUNDRAISING_PUBLIC: 'true' }
    for (const route of ['/fundraising/', '/fundraising/dares/', '/api/fundraising/summary/', '/api/fundraising/dares/', '/api/fundraising/dares/config/', '/api/fundraising/dares/submit/']) {
      expect(isOpenFundraisingPath(route, env)).toBe(true)
    }
    for (const route of ['/finance/', '/people/', '/api/users/', '/fundraising/admin/', '/api/fundraising/raw/', '/fundraising-fake/']) {
      expect(isOpenFundraisingPath(route, env)).toBe(false)
    }
  })

  it('cannot activate production demo', () => {
    expect(isFundraisingDemo({ NODE_ENV: 'development', YM_FUNDRAISING_DEMO: 'true' })).toBe(true)
    expect(isFundraisingDemo({ NODE_ENV: 'production', YM_FUNDRAISING_DEMO: 'true' })).toBe(false)
  })
})
