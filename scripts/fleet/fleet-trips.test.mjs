import { describe, expect, it } from 'vitest'
import { badFix, dayReportLines, istDay, parseAnalytics, parseRvd, parseTrip, parseWaypoints, stopAlerts } from './fleet.mjs'

// shapes copied from the real Euler reply for Vehicle 1 on 7 Dec 2026 (scripts/fleet/probe.mjs)
const trip = { trip_id: '388209986720763904', trip_ended: true, last_moved_at: 1796626873, imei: '866738083071272',
  start: { soc: 69, odo: 251.67, time: 1796623652, location: { latitude: 21.222401, longitude: 81.38607 }, address: '69FP+2CR, Light Industrial Area, Bhilai' },
  end: { soc: 64, odo: 257.83, time: 1796626873, location: { latitude: 21.23241, longitude: 81.405289 }, address: '6CJ3+JRW, Heavy Industrial Area Hathkhoj' },
  distance: { value: 6.16, unit: 'kms' } }
const analytics = { data: { distance: 20.72, event_analytics: [
  { duration_sec: '120', key: 1, verbose: 'Idle' }, { duration_sec: '0', key: 2, verbose: 'Halt' }, { duration_sec: '300', key: 3, verbose: 'Overspeed' }] } }

describe('fleet trips', () => {
  it('parses an ended Euler trip into a fleet_trip row', () => {
    const r = parseTrip(trip)
    expect(r).toMatchObject({ trip_id: '388209986720763904', imei: '866738083071272', day: '2026-12-07', km: 6.16, soc_start: 69, soc_end: 64,
      start_lat: 21.222401, end_lng: 81.405289, start_addr: '69FP+2CR, Light Industrial Area, Bhilai' })
    expect(r.start_at).toBe(new Date(1796623652000).toISOString())
    expect(r.end_at).toBe(new Date(1796626873000).toISOString())
  })
  it('skips a live (not ended) trip', () => {
    expect(parseTrip({ ...trip, trip_ended: false })).toBeNull()
    expect(parseTrip({ trip_id: '1', trip_ended: false, start: { time: 1 } })).toBeNull()
  })
  it('reads idle / halt / overspeed minutes', () => {
    expect(parseAnalytics(analytics)).toEqual({ idle_min: 2, halt_min: 0, overspeed_min: 5 })
    expect(parseAnalytics(null)).toEqual({ idle_min: null, halt_min: null, overspeed_min: null })
  })
  it('cleans route points', () => {
    expect(parseWaypoints({ data: [['2026-12-07T07:39:50.000Z', 21.23232, 81.40564], ['2026-12-07T07:40:50.000Z', '21.23', '81.40', true], ['x', 0, 0], [null, 1, 2]] }))
      .toEqual([['2026-12-07T07:39:50.000Z', 21.23232, 81.40564, 0], ['2026-12-07T07:40:50.000Z', 21.23, 81.4, 1]])
  })
  it('keeps the new live readings', () => {
    const r = parseRvd({ data: { battery: { soc: 33, ttfc: 230 }, distance: { live: 14.39, today: 41.27 }, temperature: { battery: 30, motor: 62 }, status: { route: 'En Route' }, imei: '1' } })
    expect(r).toMatchObject({ batt_temp: 30, motor_temp: 62, ttfc_min: 230, route_status: 'En Route', live_km: 14.39 })
  })
  it('end-of-day overspeed comes from Euler minutes, not the waypoint flag', () => {
    const t1 = { ...parseTrip(trip), overspeed_min: 0 }
    expect(dayReportLines({ name: 'V', trips: [t1] })[1]).not.toContain('overspeed')
  })
  it('long stop away from shops and godown alerts once, near a shop or the godown does not', () => {
    const godown = { lat: 21.23235, lng: 81.40525 }, shops = [{ lat: 21.2306, lng: 81.4339 }]
    const noon = new Date('2026-12-07T06:30:00Z')                       // 12:00 IST
    const row = (lat, lng) => ({ imei: '1', reg_no: 'CG07DJ1091', lat, lng, seen_at: noon.toISOString() })
    const at35 = new Date(noon.getTime() + 35 * 60000)
    // nowhere: alert after 35 min
    let r = stopAlerts(null, row(21.2500, 81.3500), { shops, godown, label: 'Vehicle 1', now: noon })
    expect(r.alerts).toEqual([])
    r = stopAlerts(r.still, { ...row(21.25001, 81.35001), seen_at: at35.toISOString() }, { shops, godown, label: 'Vehicle 1', now: at35 })
    expect(r.alerts.map((a) => a.job)).toEqual(['fleet-long-stop'])
    expect(r.alerts[0].text).toContain('Vehicle 1 35 minute')
    // at a shop or the godown: no alert
    for (const p of [[21.23062, 81.43391], [21.23236, 81.40526]]) {
      const a = stopAlerts(null, row(...p), { shops, godown, now: noon })
      expect(stopAlerts(a.still, row(...p), { shops, godown, now: at35 }).alerts).toEqual([])
    }
    // night: nothing from here (night moves are alertsFor's job)
    const night = new Date('2026-12-07T17:30:00Z')
    expect(stopAlerts({ lat: 21.25, lng: 81.35, since: '2026-12-07T16:00:00Z' }, row(21.25, 81.35), { shops, godown, now: night }).alerts).toEqual([])
  })
  it('far from the godown alerts once a day', () => {
    const godown = { lat: 21.23235, lng: 81.40525 }
    const r = stopAlerts(null, { imei: '1', reg_no: 'X', lat: 21.25, lng: 81.70, seen_at: '2026-12-07T06:30:00Z' }, { godown, now: new Date('2026-12-07T06:30:00Z') })
    expect(r.alerts.map((a) => [a.job, a.key])).toEqual([['fleet-far', '1:2026-12-07']])
    expect(r.alerts[0].text).toContain('31 km door')
  })
  it('13 Dec: a whole-number coordinate is a GPS glitch, no "42 km door" alert', () => {
    expect(badFix(21.223539, 81)).toBe(true)
    expect(badFix(21.2235, 81.3919)).toBe(false)
    expect(parseRvd({ data: { imei: '1', location: { coordinate: { latitude: 21.223539352417, longitude: 81 } } } })).toMatchObject({ lat: null, lng: null })
    const godown = { lat: 21.23235, lng: 81.40525 }, noon = new Date('2026-12-13T09:07:00Z')
    expect(stopAlerts(null, { imei: '1', reg_no: 'X', lat: 21.223539, lng: 81, seen_at: noon.toISOString() }, { godown, now: noon }).alerts).toEqual([])
  })
  it('13 Dec: no "khadi hai" alert at a known stop (Vehicle 3 parks there daily)', () => {
    const godown = { lat: 21.23235, lng: 81.40525 }, places = [{ name: 'Regular stop', lat: 21.2237, lng: 81.392 }]
    const t0 = new Date('2026-12-13T04:00:00Z'), t1 = new Date('2026-12-13T04:45:00Z')
    const r0 = stopAlerts(null, { imei: '1', reg_no: 'X', lat: 21.22354, lng: 81.39248, seen_at: t0.toISOString() }, { godown, places, now: t0 })
    const r1 = stopAlerts(r0.still, { imei: '1', reg_no: 'X', lat: 21.22355, lng: 81.39247, seen_at: t1.toISOString() }, { godown, places, now: t1 })
    expect(r1.alerts).toEqual([])
    // the same stop without the known place still alerts
    const r2 = stopAlerts(r0.still, { imei: '1', reg_no: 'X', lat: 21.22355, lng: 81.39247, seen_at: t1.toISOString() }, { godown, now: t1 })
    expect(r2.alerts.map((a) => a.job)).toEqual(['fleet-long-stop'])
  })
  it("drops Euler's 6553.5 km 'no reading' range", () => {
    expect(parseRvd({ data: { distance: { range: 6553.5 }, imei: '1' } }).range_km).toBeNull()
    expect(parseRvd({ data: { distance: { range: 117.8 }, imei: '1' } }).range_km).toBe(117.8)
  })
  it('IST day of a late-evening UTC time', () => { expect(istDay('2026-12-07T19:00:00Z')).toBe('2026-12-08') })
  it('end-of-day lines: km, time, battery, sales per km', () => {
    const t1 = parseTrip(trip), t2 = { ...t1, km: 20.72, soc_start: 64, soc_end: 47, start_at: '2026-12-07T07:38:14Z', end_at: '2026-12-07T09:46:54Z', overspeed_min: 5 }
    const lines = dayReportLines({ name: 'Vehicle 1', trips: [t1, t2], plan: { sales_paise: 2688000, sold: 55, bills: 12 } })
    expect(lines[0]).toContain('Vehicle 1')
    expect(lines[0]).toContain('26.9 km')
    expect(lines[0]).toContain('2 trip')
    expect(lines[1]).toContain('battery 22% kharch')
    expect(lines[1]).toContain('overspeed 5 min')
    expect(lines[2]).toContain('₹26,880')
    expect(lines[2]).toContain('₹1,000 per km')   // 26,880 ÷ 26.88 km
    expect(dayReportLines({ name: 'Vehicle 3', trips: [] })[0]).toContain('nahi chali')
  })
  it('8 Dec: moving time leaves out shop stops, and flags parchis not entered yet', () => {
    const at = (m) => new Date(Date.parse('2026-12-08T06:00:00Z') + m * 60000).toISOString()
    const w = [[at(0), 21.20, 81.30, 0], [at(10), 21.23, 81.43, 0], [at(25), 21.23001, 81.43001, 0], [at(35), 21.25, 81.45, 0], [at(50), 21.25001, 81.45001, 0], [at(90), 21.27, 81.47, 0]]
    const t = { km: 15, soc_start: 90, soc_end: 80, start_at: at(0), end_at: at(90), waypoints: w }
    const lines = dayReportLines({ name: 'Vehicle 1', trips: [t], plan: { sales_paise: 52000, sold: 1, bills: 1 }, godown: { lat: 21.23235, lng: 81.40525 } })
    expect(lines[0]).toContain('chali 1h 0m')          // 90 min on the clock, two 15-minute stops
    expect(lines.at(-1)).toContain('2 jagah ruki, 1 bill chadhe')
    expect(dayReportLines({ name: 'V', trips: [t], plan: { sales_paise: 0, sold: 0, bills: 2 } }).join('\n')).not.toContain('entry baaki')
  })
})
