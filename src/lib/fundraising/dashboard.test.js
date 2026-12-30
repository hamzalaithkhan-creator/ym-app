// @vitest-environment node
import { readFileSync } from 'node:fs'
import { JSDOM, VirtualConsole } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'

const html = readFileSync('src/lib/fundraising/views/dashboard.html', 'utf8')
const documents = []
afterEach(() => documents.splice(0).forEach(dom => dom.window.close()))

async function openDemo() {
  const errors = []
  const console = new VirtualConsole()
  console.on('jsdomError', error => errors.push(error.message))
  const dom = new JSDOM(html.replace('__YM_FUNDRAISING_LIVE__', 'false'), {
    runScripts: 'dangerously',
    url: 'http://localhost:3000/fundraising/',
    pretendToBeVisual: true,
    virtualConsole: console,
    beforeParse(window) {
      window.matchMedia = () => ({ matches: true })
      window.fetch = () => { throw new Error('Demo must never contact a live API') }
      // jsdom does not implement native dialog methods in all versions.
      const proto = window.HTMLDialogElement.prototype
      if (!proto.showModal) proto.showModal = function () { this.setAttribute('open', '') }
      if (!proto.close) proto.close = function () {
        this.removeAttribute('open')
        this.dispatchEvent(new window.Event('close'))
      }
    },
  })
  documents.push(dom)
  await Promise.resolve()
  await new Promise(resolve => setImmediate(resolve))
  return { window: dom.window, $: id => dom.window.document.getElementById(id), errors }
}

describe('standalone fundraising region panel', () => {
  it('shows every local NN and highlights the member, then updates alongside the national scoreboard', async () => {
    const { $, errors } = await openDemo()
    expect($('dailyRecapDialog').open).toBe(true)
    expect($('recapRaised').textContent).toBe('+$2,350')
    $('recapContinue').click()
    expect($('regionTitle').textContent).toBe('New York East')
    expect($('regionRows').children).toHaveLength(8)
    expect($('regionRows').querySelector('.own .region-name').textContent).toBe('Shelter Rock')
    expect($('regionRows').lastElementChild.querySelector('.region-amount').textContent).toBe('$0')
    expect($('regionTotal').textContent).toBe('$10,200')
    $('demoBoost').click()
    expect($('total').textContent).toBe('$33,000.00')
    expect($('regionTotal').textContent).toBe('$10,700')
    expect($('regionRows').querySelector('.own .region-amount').textContent).toBe('$8,100')
    expect($('nnPodium').textContent).toContain('$8,100')
    expect($('srPodium').textContent).toContain('$10,700')
    expect($('donationGroups').textContent).toContain('Shelter Rock')
    expect($('donationGroups').textContent).toContain('New York East')
    expect(errors).toEqual([])
  })
  it('reorders rows, supports a member below fifth, and clears old rows for guest and unavailable states', async () => {
    const { window, $, errors } = await openDemo()
    $('recapContinue').click()
    const rows = Array.from({ length: 7 }, (_, i) => ({ rank: i + 1, name: 'Houston NN ' + (i + 1), amount: 1000 - i * 100 }))
    const region = { state: 'ready', name: 'Houston', memberNN: 'Houston NN 7', total: 4900, rankings: rows }
    window.renderPersonalRegion(region)
    expect($('regionTitle').textContent).toBe('Houston')
    expect($('regionRows').textContent).not.toContain('Shelter Rock')
    expect($('regionRows').querySelector('.own').dataset.rank).toBe('7')
    const next = [{ ...rows[6], rank: 1, amount: 2000 }, ...rows.slice(0, 6).map((item, i) => ({ ...item, rank: i + 2 }))]
    window.renderPersonalRegion({ ...region, total: 6500, rankings: next })
    expect($('regionRows').firstElementChild.classList.contains('own')).toBe(true)
    expect($('regionRows').firstElementChild.querySelector('.region-amount').textContent).toBe('$2,000')
    window.renderPersonalRegion({ state: 'guest' })
    expect($('regionRows').children).toHaveLength(0)
    expect($('regionResults').hidden).toBe(true)
    expect($('regionSignIn').hidden).toBe(false)
    window.renderPersonalRegion({ state: 'unavailable', name: 'Houston' })
    expect($('regionTitle').textContent).toBe('Houston')
    expect($('regionState').classList.contains('error')).toBe(true)
    expect($('regionSignIn').hidden).toBe(true)
    expect(errors).toEqual([])
  })
})
