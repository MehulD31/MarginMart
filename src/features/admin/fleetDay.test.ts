import { describe, expect, it } from 'vitest'
import { metres, movingMin, placeOf, realRange, routeCoverage, stopsInTrip, summary, timeline, type Trip, type Waypoint } from './fleetDay'

const godown = { lat: 21.23235, lng: 81.40525 }
const shops = [{ id: 's1', name: 'Sharma Kirana', lat: 21.2306, lng: 81.4339 }, { id: 's2', name: 'Gupta Store', lat: 21.2200, lng: 81.3900 }]
const wp = (min: number, lat: number, lng: number): Waypoint => [new Date(Date.parse('2026-12-07T08:00:00Z') + min * 60000).toISOString(), lat, lng, 0]
const trip = (id: string, start: string, end: string, o: Partial<Trip> = {}): Trip => ({ id, start_at: start, end_at: end, ended: true,
  start: { lat: 21.2224, lng: 81.3861, addr: 'Light Industrial Area' }, end: { lat: 21.2324, lng: 81.4053, addr: 'Hathkhoj' },
  km: 6, soc_start: 69, soc_end: 64, idle_min: 0, halt_min: 0, overspeed_min: 0, waypoints: [], ...o })

describe('fleet day', () => {
  it('measures metres', () => { expect(Math.round(metres(21.2306, 81.4339, 21.2306, 81.4349))).toBeGreaterThan(95) })
  it('matches the godown first, then the nearest shop, else other', () => {
    expect(placeOf(21.23241, 81.405289, shops, godown).kind).toBe('godown')
    const p = placeOf(21.23065, 81.43395, shops, godown, new Set(['s1']))
    expect(p).toMatchObject({ kind: 'shop', name: 'Sharma Kirana', billed: true })
    expect(placeOf(21.30, 81.50, shops, godown).kind).toBe('other')
  })
  it('a shop billed today wins over a nearer neighbour with no bill (11 Dec: Pratisha Bar vs Loknath Sweets)', () => {
    const near = [{ id: 'a', name: 'Loknath Sweets', lat: 21.2306, lng: 81.4339 }, { id: 'b', name: 'Pratisha Bar', lat: 21.23065, lng: 81.43395 }]
    expect(placeOf(21.2306, 81.4339, near, godown, new Set(['b']))).toMatchObject({ name: 'Pratisha Bar', billed: true })
    expect(placeOf(21.2306, 81.4339, near, godown)).toMatchObject({ name: 'Loknath Sweets', billed: false })   // no bill: nearest as before
    // a billed shop far away (60 m) does not steal the stop from the shop the truck stood at
    const far = [{ id: 'a', name: 'Loknath Sweets', lat: 21.2306, lng: 81.4339 }, { id: 'c', name: 'Far Shop', lat: 21.23114, lng: 81.4339 }]
    expect(placeOf(21.2306, 81.4339, far, godown, new Set(['c']))).toMatchObject({ name: 'Loknath Sweets' })
  })
  it('finds a 5-minute stop inside a trip, not a moving stretch', () => {
    const w = [wp(0, 21.2200, 81.3800), wp(1, 21.2250, 81.3850), wp(2, 21.2306, 81.4339), wp(3, 21.23062, 81.43392), wp(5, 21.23061, 81.4339), wp(7, 21.2306, 81.43391), wp(8, 21.2400, 81.4500)]
    const s = stopsInTrip(w)
    expect(s).toHaveLength(1)
    expect(Math.round(s[0].min)).toBe(5)
  })
  it('builds the day: trip, stop inside it, parked at godown, next trip', () => {
    const t1 = trip('a', '2026-12-07T08:00:00Z', '2026-12-07T08:54:00Z', { waypoints: [wp(10, 21.2306, 81.4339), wp(12, 21.23061, 81.43391), wp(16, 21.2306, 81.4339)] })
    const t2 = trip('b', '2026-12-07T09:30:00Z', '2026-12-07T11:40:00Z', { km: 20.72, soc_start: 64, soc_end: 47, overspeed_min: 5 })
    const ev = timeline({ trips: [t2, t1], plan: { id: 'p', route: 'V1', status: 'out', driver: null, loaded: 55, sold: 40, returned: 0, bills: 3, sales_paise: 2600000, bill_shops: ['s1'] } }, shops, godown)
    expect(ev.map((e) => e.kind === 'trip' ? `trip${e.n}` : e.parked ? `parked:${e.place.kind}` : `stop:${e.place.kind}`))
      .toEqual(['trip1', 'stop:shop', 'parked:godown', 'trip2'])
    const s = summary({ trips: [t1, t2], plan: { id: 'p', route: 'V1', status: 'out', driver: null, loaded: 55, sold: 40, returned: 0, bills: 3, sales_paise: 2600000, bill_shops: ['s1'] }, route: [[0, 0, '', 42], [0, 0, '', 58]] }, ev)
    expect(s).toMatchObject({ km: 26.72, trips: 2, socUsed: 22, shopStops: 1, billedVisited: 1, overspeedMin: 5, maxKmh: 58 })
    expect(Math.round(s.driveMin)).toBe(178)        // 54 + 130 trip minutes, less the 6-minute shop stop inside trip 1
    expect(s).toMatchObject({ awayStops: 1, billsMissing: 0 })
    expect(Math.round(s.stopMin)).toBe(42)          // 6 min at the shop + 36 min parked
    expect(Math.round(s.salesPerKm! / 100)).toBe(973)
  })
  it('a billed shop passed within 80 m for under 3 minutes is a quick stop; an unbilled one is not', () => {
    // one GPS point 40 m from Gupta Store (s2), nothing else near it
    const t1 = trip('a', '2026-12-07T08:00:00Z', '2026-12-07T08:30:00Z', { waypoints: [wp(0, 21.2100, 81.3700), wp(10, 21.22036, 81.3900), wp(20, 21.2500, 81.4200)] })
    const plan = { id: 'p', route: 'V1', status: 'out', driver: null, loaded: 1, sold: 1, returned: 0, bills: 1, sales_paise: 1000, bill_shops: ['s2'] }
    const quick = timeline({ trips: [t1], plan }, shops, godown).filter((e) => e.kind === 'stop' && e.place.shopId === 's2')
    expect(quick).toHaveLength(1)
    expect(quick[0]).toMatchObject({ quick: true, min: 0, place: { kind: 'shop', name: 'Gupta Store', billed: true } })
    expect(timeline({ trips: [t1], plan: null }, shops, godown).some((e) => e.kind === 'stop' && e.place.shopId === 's2')).toBe(false)
  })
  it('route coverage: visited, missed and shops from other routes', () => {
    const rs = [{ ...shops[0], route_id: 'r1' }, { ...shops[1], route_id: 'r1' }, { id: 's3', name: 'Other', lat: 21.30, lng: 81.30, route_id: 'r2' }]
    const t1 = trip('a', '2026-12-07T08:00:00Z', '2026-12-07T08:54:00Z', { waypoints: [wp(10, 21.2306, 81.4339), wp(14, 21.23061, 81.43391)] })
    const ev = timeline({ trips: [t1], plan: null }, rs, godown)
    const c = routeCoverage(ev, rs, ['r1'])
    expect(c.total).toBe(2)
    expect(c.visited.map((s) => s.id)).toEqual(['s1'])
    expect(c.missed.map((s) => s.id)).toEqual(['s2'])
    expect(routeCoverage(ev, rs, ['r2']).offRoute).toBe(1)
  })
  it('8 Dec: stops inside a trip are not driving, and few bills for many stops are flagged', () => {
    // one long trip with three 10-minute shop stops: 90 min on the clock, 60 min moving
    const w = [wp(0, 21.20, 81.30), wp(10, 21.2306, 81.4339), wp(20, 21.23061, 81.43391), wp(30, 21.25, 81.45), wp(40, 21.25001, 81.45001),
      wp(50, 21.27, 81.47), wp(60, 21.27001, 81.47001), wp(90, 21.23235, 81.40525)]
    const t1 = trip('a', '2026-12-07T08:00:00Z', '2026-12-07T09:30:00Z', { waypoints: w })
    expect(Math.round(movingMin(t1))).toBe(60)
    const plan = { id: 'p', route: 'V1', status: 'out', driver: null, loaded: 132, sold: 1, returned: 0, bills: 1, sales_paise: 52000, bill_shops: ['s1'] }
    const ev = timeline({ trips: [t1], plan }, shops, godown)
    const s = summary({ trips: [t1], plan, route: [] }, ev)
    expect(Math.round(s.driveMin)).toBe(60)
    expect(s).toMatchObject({ awayStops: 3, billsMissing: 2, billedVisited: 1 })
  })
  it("ignores Euler's 6553.5 km range", () => { expect(realRange(6553.5)).toBeNull(); expect(realRange(150)).toBe(150) })
  it('merges stops in a row at the godown into one', () => {
    const t1 = trip('a', '2026-12-07T08:00:00Z', '2026-12-07T08:20:00Z', { waypoints: [
      wp(0, 21.23235, 81.40525), wp(7, 21.23236, 81.40526), wp(9, 21.2400, 81.4200), wp(11, 21.23235, 81.40525), wp(19, 21.23236, 81.40524)] })
    const t2 = trip('b', '2026-12-07T09:30:00Z', '2026-12-07T10:00:00Z')
    const ev = timeline({ trips: [t1, t2], plan: null }, shops, godown)
    expect(ev.map((e) => e.kind === 'trip' ? `trip${e.n}` : `stop:${e.place.kind}`)).toEqual(['trip1', 'stop:godown', 'trip2'])
    const g = ev[1] as Extract<typeof ev[number], { kind: 'stop' }>
    expect(g.parked).toBe(true)
    expect(Math.round(g.min)).toBe(7 + 8 + 70)     // engine-on 7 + 8 min, then parked 08:20 -> 09:30
  })
})
