// @vitest-environment node
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const source = readFileSync('docs/integrations/fundraising/PublicDashboardApi.gs', 'utf8')
const secret = 'mock-only-secret-for-adapter-test'
function adapter() {
  const read = vi.fn(() => ({
    total: 150, goal: 1000, channels: [{ name: 'Zelle', amount: 150, email: 'private' }],
    nn: [{ name: 'Shelter Rock', rank: 1, amount: 150 }],
    subregions: [{ name: 'New York East', rank: 1, amount: 150 }],
    recentDonations: [{ id: 'anon', amount: 150, nn: 'Shelter Rock', sr: 'New York East', donor: 'private' }],
    transactions: ['private'],
  }))
  const runtime = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => secret }) },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (value: string) => ({ setMimeType: () => value }),
    },
    getLiveFundraisingData: read,
  }
  const invoke = runInNewContext(source + '\n doPost;', runtime) as (e: { postData: { contents: string } }) => string
  return {
    read,
    call: (token: string, action: string) => JSON.parse(invoke({ postData: { contents: JSON.stringify({ token, action }) } })),
  }
}

describe('Apps Script read-only adapter', () => {
  it('rejects unauthenticated or unknown requests before reading anything', () => {
    const { call, read } = adapter()
    expect(call('incorrect', 'fundraising').ok).toBe(false)
    expect(call(secret, 'recordDonation').ok).toBe(false)
    expect(call(secret, 'submitDare').ok).toBe(false)
    expect(read).not.toHaveBeenCalled()
  })

  it('reuses the organizer’s existing read function and preserves NN/SR events', () => {
    const { call, read } = adapter()
    const result = call(secret, 'fundraising')
    expect(result.ok).toBe(true)
    expect(result.data.total).toBe(150)
    expect(result.data.recentDonations).toEqual([{ id: 'anon', amount: 150, nn: 'Shelter Rock', sr: 'New York East' }])
    expect(JSON.stringify(result)).not.toContain('private')
    expect(read).toHaveBeenCalledOnce()
  })
})

const now = Date.parse('2026-12-30T12:00:00Z')
const cutoff = now - 86_400_000
const mapping = [['NN Alpha', 'Houston', 'Houston'], ['Shelter Rock', 'New York East', 'New York East'], ['NN Charlie', 'Chicago', 'Chicago']]
const row = (time: Date | string, amount: number, nn: string, sr = '') => [time, 'Zelle', amount, nn, sr]

function recapBuilder() {
  return runInNewContext(source + '\n ymApiBuildRecap_;', { Date }) as (
    end: number, goal: number, rows: unknown[][], assignments: string[][],
  ) => {
    start: string; end: string; raised: number; count: number; goal: number
    currentTotal: number; previousTotal: number | null; undatedCount: number
    unassignedNN: number; unassignedSR: number
    nn: { rank: number; previousRank: number | null; name: string; raised: number; total: number }[]
    subregions: { rank: number; previousRank: number | null; name: string; raised: number; total: number }[]
    nnOmitted: number; srOmitted: number
  }
}

describe('daily recap calculation', () => {
  it('uses the full timestamped ledger, integer cents, current names and precise 24-hour boundaries', () => {
    const build = recapBuilder()
    const rows = [
      row(new Date(cutoff), 200, 'NN Alpha'),
      row(new Date(cutoff - 1), 100, 'Shelter Rock'),
      row(new Date(cutoff - 1), 150, 'NN Charlie'),
      row(new Date(cutoff + 1), 100.25, ' shelter rock '),
      row(new Date(now), 0.01, 'Shelter Rock'),
      ...Array.from({ length: 80 }, () => row(new Date(now - 1000), 0.01, 'NN Alpha')),
      row(new Date(now), 0, 'Ignored'),
    ]
    const result = build(now, 1000, rows, mapping)
    expect(result.start).toBe(new Date(cutoff).toISOString())
    expect(result.end).toBe(new Date(now).toISOString())
    expect(result.previousTotal).toBe(450)
    expect(result.raised).toBe(101.06)
    expect(result.currentTotal).toBe(551.06)
    expect(result.count).toBe(82)
    expect(result.nn[1]).toMatchObject({ name: 'Shelter Rock', rank: 2, previousRank: 3, raised: 100.26 })
    expect(result.nn[2]).toMatchObject({ name: 'NN Charlie', rank: 3, previousRank: 2 })
    expect(result.subregions[1]).toMatchObject({ name: 'New York East', rank: 2, previousRank: 3, raised: 100.26 })
  })

  it('handles new groups, explicit SR overrides, conflicting mappings and unassigned receipts', () => {
    const build = recapBuilder()
    const result = build(now, 1000, [
      row(new Date(cutoff), 100, 'NN Alpha'),
      row(new Date(now), 25, 'Shelter Rock', 'Chicago'),
      row(new Date(now), 20, 'Conflicting'),
      row(new Date(now), 15, ''),
    ], [...mapping, ['Conflicting', 'Houston', ''], ['Conflicting', 'Chicago', '']])
    expect(result.raised).toBe(60)
    expect(result.unassignedNN).toBe(15)
    expect(result.unassignedSR).toBe(35)
    expect(result.nn.find(item => item.name === 'Shelter Rock')?.previousRank).toBeNull()
    expect(result.subregions.find(item => item.name === 'Chicago')?.raised).toBe(25)
    expect(result.subregions.some(item => item.name === 'New York East')).toBe(false)
  })

  it('refuses to fabricate a prior ranking when timestamps are missing, ambiguous or in the future', () => {
    const build = recapBuilder()
    const result = build(now, 1000, [
      row('', 200, 'NN Alpha'),
      row('12/30/2026', 17, 'NN Alpha'),
      row(new Date(now + 1), 45, 'Shelter Rock'),
      row('2026-12-30T11:00:00Z', 23, 'NN Charlie'),
    ], mapping)
    expect(result.undatedCount).toBe(3)
    expect(result.currentTotal).toBe(285)
    expect(result.raised).toBe(23)
    expect(result.previousTotal).toBeNull()
    expect(result.nn.every(item => item.previousRank === null)).toBe(true)
  })

  it('keeps changed groups outside the top five and handles an empty ledger', () => {
    const build = recapBuilder()
    expect(build(now, 0, [], []).nn).toEqual([])
    const rows = Array.from({ length: 8 }, (_, i) => row(new Date(cutoff), 100 - 10 * i, 'Group ' + i))
    rows.push(row(new Date(now), 1, 'Group 7'))
    const result = build(now, 1000, rows, [])
    expect(result.nn.find(item => item.name === 'Group 7')).toMatchObject({ rank: 8, raised: 1 })
  })
})

describe('daily recap adapter action', () => {
  it('reads the existing settings and ledger only after authenticating a recap request', () => {
    class Clock extends Date {
      static now() { return now }
    }
    const spreadsheet = {
      getSheetByName(name: string) {
        if (name === 'Settings') return {
          getRange(range: string) {
            return range === 'B2' ? { getValue: () => 1000 } : { getDisplayValues: () => mapping }
          },
        }
        if (name === 'Donations') return {
          getLastRow: () => 2,
          getRange: (_start: number, column: number) => ({ getValues: () => {
            const receipt = row('2026-12-30T11:00:00Z', 150, 'Shelter Rock')
            return [column === 3 ? receipt.slice(2) : receipt]
          } }),
        }
        return null
      },
    }
    const openById = vi.fn(() => spreadsheet)
    const readSummary = vi.fn(() => ({ total: 150, channels: [], nn: [], subregions: [] }))
    const runtime = {
      Date: Clock,
      PropertiesService: { getScriptProperties: () => ({ getProperty: (key: string) => key === 'YM_PUBLIC_API_SECRET' ? secret : 'test-sheet-id' }) },
      ContentService: {
        MimeType: { JSON: 'json' },
        createTextOutput: (value: string) => ({ setMimeType: () => value }),
      },
      SpreadsheetApp: { openById },
      getLiveFundraisingData: readSummary,
    }
    const invoke = runInNewContext(source + '\n doPost;', runtime) as (e: { postData: { contents: string } }) => string
    const call = (token: string, action: string) => JSON.parse(invoke({ postData: { contents: JSON.stringify({ token, action }) } }))
    expect(call('incorrect', 'dailyRecap').ok).toBe(false)
    expect(call(secret, 'recordDonation').ok).toBe(false)
    expect(openById).not.toHaveBeenCalled()
    const summary = call(secret, 'fundraising')
    expect(summary.ok).toBe(true)
    expect(summary.data.regionalStandings).toContainEqual({ sr: 'New York East', nn: 'Shelter Rock', amount: 150 })
    expect(openById).toHaveBeenCalledOnce()
    const recap = call(secret, 'dailyRecap')
    expect(recap.ok).toBe(true)
    expect(recap.data.raised).toBe(150)
    expect(recap.data.subregions[0].name).toBe('New York East')
    expect(openById).toHaveBeenCalledTimes(2)
    expect(openById).toHaveBeenCalledWith('test-sheet-id')
    expect(readSummary).toHaveBeenCalledOnce()
  })
})

describe('regional ledger standings', () => {
  const build = runInNewContext(source + '\n ymApiBuildRegionalStandings_;', { Date }) as (
    rows: unknown[][], mapping: string[][],
  ) => { sr: string; nn: string; amount: number }[]

  it('includes the whole roster and ledger, resolves mapping and explicit SR, and ignores unclassified receipts', () => {
    const assignments = [
      ...Array.from({ length: 8 }, (_, i) => ['NN ' + i, 'New York East', 'New York East']),
      ['Another NN', 'Houston', 'Houston'],
      ['Conflict', 'New York East', ''],
      ['Conflict', 'Houston', ''],
    ]
    const receipts = [
      ...Array.from({ length: 80 }, () => [0.01, ' nn 0 ', '']),
      [100, 'NN 6', ''], [20, 'NN 6', 'Houston'],
      [2000, 'Another NN', ''], [15, 'Conflict', ''], [25, 'Conflict', 'Houston'],
      [100, '', 'New York East'], [100, 'Not classified', ''], [-4, 'NN 0', ''], [true, 'NN 0', ''],
    ]
    const data = build(receipts, assignments)
    expect(data.filter(x => x.sr === 'New York East')).toHaveLength(8)
    expect(data).toContainEqual({ sr: 'New York East', nn: 'NN 0', amount: .8 })
    expect(data).toContainEqual({ sr: 'New York East', nn: 'NN 6', amount: 100 })
    expect(data).toContainEqual({ sr: 'Houston', nn: 'NN 6', amount: 20 })
    expect(data).toContainEqual({ sr: 'New York East', nn: 'NN 7', amount: 0 })
    expect(data).toContainEqual({ sr: 'Houston', nn: 'Conflict', amount: 25 })
    expect(data.some(x => x.nn === 'Conflict' && x.sr === 'New York East')).toBe(false)
    expect(data.some(x => x.nn === 'Not classified' || !x.nn)).toBe(false)
  })
})
