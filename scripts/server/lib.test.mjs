import { describe, expect, it } from 'vitest'
import { ageMin, eventsDue, watchdogProblems } from './lib.mjs'

describe('eventsDue', () => {
  it('runs when the website has new activity', () => expect(eventsDue({ minuteOfDay: 603, activity: true })).toBe(true))
  it('runs once every 10 minutes on a 2-minute timer', () => {
    const hits = []
    for (let m = 0; m < 60; m += 2) if (eventsDue({ minuteOfDay: m, activity: false })) hits.push(m)
    expect(hits).toEqual([0, 10, 20, 30, 40, 50])
  })
  it('still hits every 10 minutes when the timer drifts to odd minutes', () => {
    const hits = []
    for (let m = 1; m < 60; m += 2) if (eventsDue({ minuteOfDay: m, activity: false })) hits.push(m)
    expect(hits).toEqual([1, 11, 21, 31, 41, 51])
  })
})

describe('ageMin', () => {
  it('minutes since a time', () => expect(ageMin('2026-12-08T10:00:00Z', Date.parse('2026-12-08T10:30:00Z'))).toBe(30))
  it('missing time is infinitely old', () => expect(ageMin(null)).toBe(Infinity))
})

describe('watchdogProblems', () => {
  const ok = { units: { 'kd-fleet.service': 'active', 'kd-events.timer': 'active' }, fleetAge: 2, eventsAge: 3 }
  it('nothing to do when all is well', () => expect(watchdogProblems(ok)).toEqual([]))
  it('restarts a stopped unit', () => {
    const p = watchdogProblems({ ...ok, units: { ...ok.units, 'kd-fleet.service': 'failed' } })
    expect(p.map((x) => x.unit)).toEqual(['kd-fleet.service'])
  })
  it('stale data restarts the right unit', () => {
    expect(watchdogProblems({ ...ok, fleetAge: 40 }).map((x) => x.key)).toEqual(['fleet-stale'])
    expect(watchdogProblems({ ...ok, eventsAge: Infinity }).map((x) => x.unit)).toEqual(['kd-events.timer'])
  })
})
