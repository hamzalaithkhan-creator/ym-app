/** Member placement is resolved from authenticated YM membership, not from a
 * browser-supplied region or a shared cache. Names are matched to Sheet labels
 * case-insensitively; explicit receipt SR attribution takes precedence.
 */
export type FundraisingViewer =
  | { state: 'guest' | 'unassigned' | 'unavailable' }
  | { state: 'region'; name: string; memberNN: string | null; roster: string[] }

export interface RegionalCredit {
  sr: string
  nn: string
  amount: number
}

export type PersonalRegion =
  | { state: 'guest' | 'unassigned' | 'unavailable'; name?: string }
  | { state: 'ready'; name: string; memberNN: string | null; total: number; rankings: { rank: number; name: string; amount: number }[] }

const key = (value: string) => value.trim().toLowerCase()

export function personalRegion(viewer: FundraisingViewer, credits: RegionalCredit[] | null): PersonalRegion {
  if (viewer.state !== 'region') return { state: viewer.state }
  if (!credits) return { state: 'unavailable', name: viewer.name }

  const entries = new Map<string, { name: string; cents: number }>()
  for (const name of [...viewer.roster, ...(viewer.memberNN ? [viewer.memberNN] : [])]) {
    if (key(name) && !entries.has(key(name))) entries.set(key(name), { name: name.trim(), cents: 0 })
  }
  for (const credit of credits) {
    if (key(credit.sr) !== key(viewer.name)) continue
    const nn = key(credit.nn)
    if (!nn) continue
    const entry = entries.get(nn) ?? { name: credit.nn.trim(), cents: 0 }
    entry.cents += Math.round(credit.amount * 100)
    entries.set(nn, entry)
  }
  const ranked = [...entries.values()].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name))
  return {
    state: 'ready', name: viewer.name, memberNN: viewer.memberNN,
    total: ranked.reduce((sum, nn) => sum + nn.cents, 0) / 100,
    rankings: ranked.map((nn, i) => ({ rank: i + 1, name: nn.name, amount: nn.cents / 100 })),
  }
}
