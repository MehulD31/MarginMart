import { describe, expect, it } from 'vitest'
import { exportRow, km, lastText, lostPerMonth, sortShops, tabsOf, type NbShop } from './notBuying'

const T = '2026-12-29'
const s = (o: Partial<NbShop>): NbShop => ({
  id: 'x', name: 'A', owner: null, phone: null, area: null, route: null, lat: null, lng: null, created: '2026-01-01', added_by: null,
  first: null, last: null, n: 0, v30: 0, usual: 0, top: [], visit: null, visits: 0, ...o,
})

describe('tabsOf', () => {
  it('never bought', () => expect(tabsOf(s({}), T)).toEqual(['never']))
  it('stopped after 30 days', () => {
    expect(tabsOf(s({ last: '2026-11-28', n: 3 }), T)).toEqual(['stopped'])
    expect(tabsOf(s({ last: '2026-11-29', n: 3 }), T)).toEqual([])
  })
  it('dropping when the last 30 days are under half the usual month', () => {
    expect(tabsOf(s({ last: '2026-12-20', usual: 10000, v30: 4000 }), T)).toEqual(['dropping'])
    expect(tabsOf(s({ last: '2026-12-20', usual: 10000, v30: 6000 }), T)).toEqual([])
  })
  it('new shop added in the last 30 days, also never', () => expect(tabsOf(s({ created: '2026-12-28' }), T)).toEqual(['never', 'new']))
  it('a bulk-imported shop from 7 Nov is not new', () => expect(tabsOf(s({ created: '2026-11-07' }), T)).toEqual(['never']))
  it('a shop added from the field stays new', () => expect(tabsOf(s({ created: '2026-11-07', added_by: 'Happy' }), T)).toEqual(['never', 'new']))
})

describe('sortShops', () => {
  const a = s({ id: 'a', name: 'A', lat: 21.2, lng: 81.3, last: '2026-12-01', usual: 500 })
  const b = s({ id: 'b', name: 'B', lat: 21.3, lng: 81.4, usual: 900 })
  const c = s({ id: 'c', name: 'C' })
  it('nearest first, no GPS last', () => expect(sortShops([c, b, a], 'near', T, { lat: 21.21, lng: 81.31 }).map((x) => x.id)).toEqual(['a', 'b', 'c']))
  it('biggest usual month first', () => expect(sortShops([a, b, c], 'value', T).map((x) => x.id)).toEqual(['b', 'a', 'c']))
  it('longest gap first, never bought on top', () => expect(sortShops([a, b], 'gap', T).map((x) => x.id)).toEqual(['b', 'a']))
})

it('km is about right', () => expect(km({ lat: 21.2, lng: 81.3 }, { lat: 21.3, lng: 81.3 })).toBeCloseTo(11.1, 0))
it('lastText', () => {
  expect(lastText(s({}), T)).toBe('Never bought')
  expect(lastText(s({ last: '2026-12-28' }), T)).toBe('Bought yesterday')
  expect(lastText(s({ last: '2026-12-19' }), T)).toBe('Last bought 10 days ago')
})
it('lostPerMonth counts stopped and dropping shops only', () => {
  expect(lostPerMonth([s({ last: '2026-10-01', usual: 1000 }), s({ last: '2026-12-20', usual: 1000, v30: 300 }), s({ usual: 0 })], T)).toBe(1700)
})

it('exportRow: whole rupees, list names, visit and map link', () => {
  const r = exportRow(s({ name: 'Ambey', last: '2026-11-07', n: 4, usual: 35333, v30: 0, top: ['Sting', 'Dew'], lat: 21.2, lng: 81.3, visits: 2,
    visit: { at: '2026-12-28T18:40:00Z', result: 'later', note: 'Come Monday', by: 'Happy' } }), T)
  expect(r).toMatchObject({ shop: 'Ambey', list: 'Stopped', days: 52, bills: 4, usual: 353, top: 'Sting, Dew', visitAt: '2026-12-29', visitResult: 'Come later', visitBy: 'Happy', visits: 2 })
  expect(r.map).toContain('21.2,81.3')
  expect(exportRow(s({}), T)).toMatchObject({ list: 'Never ordered', last: '', days: '', map: '' })
})
