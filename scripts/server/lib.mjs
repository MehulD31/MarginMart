// Pure helpers for the Oracle server jobs (scripts/server/*.mjs). No network here, so they are unit-tested.

/** The 2-minute timer runs the events check when the website has new activity, and always once every 10 minutes
 *  (orders, DMs, comments, stock-outs, site down are checked even when nobody saved anything). */
export function eventsDue({ minuteOfDay, activity }) {
  return Boolean(activity) || minuteOfDay % 10 < 2
}

/** Minutes since an ISO time (Infinity when missing or unreadable). */
export function ageMin(iso, now = Date.now()) {
  const t = Date.parse(iso ?? '')
  return Number.isFinite(t) ? (now - t) / 60000 : Infinity
}

/** What the server watchdog should do. units: { name: 'active' | 'inactive' | ... }, fleetAge/eventsAge in minutes.
 *  Returns problems as { key, unit (to restart, or null), text (Hinglish alert) }. */
export function watchdogProblems({ units, fleetAge, eventsAge }) {
  const out = []
  for (const [u, st] of Object.entries(units)) {
    if (st !== 'active') out.push({ key: `unit-${u}`, unit: u, text: `Server pe ${u} band tha (${st}). Dobara chalu kiya.` })
  }
  if (fleetAge > 15) out.push({ key: 'fleet-stale', unit: 'kd-fleet.service', text: `Gaadi tracking ${Math.round(fleetAge)} minute se update nahi hui. Poller restart kiya.` })
  if (eventsAge > 15) out.push({ key: 'events-stale', unit: 'kd-events.timer', text: `10-minute check ${Math.round(eventsAge)} minute se nahi chala. Timer restart kiya.` })
  return out
}
