import { describe, expect, it } from 'vitest'
import { applyRoute, between, metres, routeGuess, visits, windowOf } from './scanRoute'

// a straight road going north; shops beside it (1e-4 degree latitude is about 11 m)
const P = (min: number, lat: number) => ({ at: `2026-12-21T12:${String(min).padStart(2, '0')}:00Z`, lat, lng: 81.3 })
const route = [P(0, 21.2), P(7, 21.201), P(14, 21.202), P(21, 21.203)]
const shops = [
  { id: 'a', name: 'Manpasand Paan', lat: 21.2001, lng: 81.3 },        // 11 m from the 12:00 point
  { id: 'b', name: 'Shri Jaya Bhojnalay', lat: 21.2021, lng: 81.3001 },// near 12:14
  { id: 'c', name: 'Jimy Daily Needs', lat: 21.2011, lng: 81.3 },      // near 12:07
  { id: 'far', name: 'Jimmy General Store', lat: 21.3, lng: 81.4 },    // the truck never went there
  { id: 'nogps', name: 'Dubey Paan', lat: null, lng: null },
]

describe('the truck route', () => {
  it('measures metres', () => expect(Math.round(metres(21.2, 81.3, 21.2001, 81.3))).toBe(11))
  it('lists the shops the truck stopped near, in the order it reached them', () => {
    expect(visits(route, shops).map((v) => v.shopId)).toEqual(['a', 'c', 'b'])
  })
  it('a parchi between two known ones: the stops between their times', () => {
    const v = visits(route, shops)
    expect(between(v, v[0].at, v[2].at, new Set()).map((x) => x.shopId)).toEqual(['c'])
    expect(between(v, v[0].at, v[2].at, new Set(['c']))).toEqual([])
  })
  it('a misread name picks the visited shop, not a look-alike the truck never went to', () => {
    const v = visits(route, shops)
    expect(routeGuess('jimi daily needs', v, shops)?.id).toBe('c')
    expect(routeGuess('zzzz', v, shops)).toBeNull()
  })
  const sl = (shopId: string | null, shop: string, o: Record<string, unknown> = {}) => ({ shopId, shop, shopRoman: shop, ...o })
  it('the stop window of a parchi runs from the shop before it to the shop after it, ends included', () => {
    const v = visits(route, shops)
    expect(windowOf([sl('a', 'x'), sl(null, 'y'), sl('b', 'z')], 1, v).map((x) => x.shopId)).toEqual(['a', 'c', 'b'])
  })
  it('the route pass links a clear unlinked parchi and leaves the rest', () => {
    const v = visits(route, shops)
    const r = applyRoute([sl('a', 'Manpasand'), sl(null, 'jimi daly needs'), sl(null, 'qqqq'), sl(null, 'Jimy daily needs', { manualShop: true })], v, shops)
    expect(r.map((x) => x.shopId)).toEqual(['a', 'c', null, null])
    expect(r[1]).toMatchObject({ routeHit: true, shopRoman: 'Jimy Daily Needs' })
  })
  it('an automatic link to a shop the truck never went near is replaced by a clear route guess; a manual pick never is', () => {
    const v = visits(route, shops)
    const r = applyRoute([sl('far', 'Jimmy General Store', { paper: 'jimy daily needs' }), sl('far', 'Jimmy General Store', { paper: 'jimy daily needs', manualShop: true })], v, shops)
    expect(r.map((x) => x.shopId)).toEqual(['c', 'far'])
  })
})
