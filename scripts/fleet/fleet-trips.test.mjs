import { describe, expect, it } from 'vitest'
import { dayReportLines, istDay, parseAnalytics, parseRvd, parseTrip, parseWaypoints } from './fleet.mjs'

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
})
