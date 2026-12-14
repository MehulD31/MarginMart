// Pure helpers for the Euler Shepherd vehicle poller (scripts/fleet/poll.mjs). No network here, so it is unit-tested.
export const LOW_SOC = 20            // % battery: alert once a day below this
export const NIGHT = { from: 22 * 60, to: 6 * 60 }   // IST minutes: moving between 22:00 and 06:00 is reported
export const MOVING_KMH = 5

/** Euler v6/rvd response -> one fleet_vehicle row (without vehicle_id, which the website sets). */
export function parseRvd(j, fallback = {}) {
  const d = j?.data ?? {}
  const c = d.location?.coordinate ?? {}
  const num = (x) => (x == null || x === '' || Number.isNaN(Number(x)) ? null : Number(x))
  const lua = num(d.lua?.location) ?? num(d.lua?.vehicle)
  const st = d.states ?? {}
  return {
    imei: String(d.imei ?? fallback.imei ?? ''),
    euler_id: fallback.euler_id ?? null,
    reg_no: d.meta?.registration_number ?? fallback.reg_no ?? '',
    model: d.meta?.vehicle_type ?? fallback.model ?? null,
    // a whole-number coordinate is a GPS glitch (13 Dec: lng exactly 81 put Vehicle 3 "42 km" away): treat it as no fix
    ...(badFix(num(c.latitude), num(c.longitude)) ? { lat: null, lng: null } : { lat: num(c.latitude), lng: num(c.longitude) }), heading: num(d.location?.heading),
    // Euler sends 6553.5 (65535 / 10, "no reading") for range at times; a Turbo's range is ~150 km, so anything above 1000 is no reading
    speed: num(d.speed), soc: num(d.battery?.soc), range_km: num(d.distance?.range) != null && num(d.distance?.range) < 1000 ? num(d.distance?.range) : null,
    km_today: num(d.distance?.today), odo: num(d.distance?.odo),
    batt_temp: num(d.temperature?.battery), motor_temp: num(d.temperature?.motor), ttfc_min: num(d.battery?.ttfc),
    route_status: d.status?.route ?? null, live_km: num(d.distance?.live),
    state: st.vehicle_state?.value ?? null,
    online: st.connectivity_state?.value ? st.connectivity_state.value !== 'Offline' : null,
    seen_at: lua ? new Date(lua * 1000).toISOString() : null,
    updated_at: new Date().toISOString(),
  }
}

/** IST date (YYYY-MM-DD) of a moment. */
export const istDay = (d) => new Date(new Date(d).getTime() + 330 * 60000).toISOString().slice(0, 10)

/** Euler v5/get-trips trip -> fleet_trip row (without waypoints/analytics). Euler times are unix seconds. Only ended trips. */
export function parseTrip(x) {
  if (!x?.trip_id || !x.trip_ended || !x.start?.time) return null
  const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v))
  const at = (s) => (num(s) ? new Date(num(s) * 1000).toISOString() : null)
  const start_at = at(x.start.time)
  return {
    trip_id: String(x.trip_id), imei: String(x.imei ?? ''), day: istDay(start_at), start_at, end_at: at(x.end?.time), ended: true,
    start_lat: num(x.start.location?.latitude), start_lng: num(x.start.location?.longitude), start_addr: x.start.address ?? null,
    end_lat: num(x.end?.location?.latitude), end_lng: num(x.end?.location?.longitude), end_addr: x.end?.address ?? null,
    km: num(x.distance?.value), soc_start: num(x.start.soc), soc_end: num(x.end?.soc), odo_start: num(x.start.odo), odo_end: num(x.end?.odo),
    updated_at: new Date().toISOString(),
  }
}
/** Euler trip-analytics -> minutes of idle / halt / overspeed (keys 1, 2, 3). */
export function parseAnalytics(j) {
  const ev = j?.data?.event_analytics ?? []
  const min = (k) => { const e = ev.find((x) => Number(x.key) === k); return e ? Math.round(Number(e.duration_sec || 0) / 60) : null }
  return { idle_min: min(1), halt_min: min(2), overspeed_min: min(3) }
}
/** Euler waypoints [[iso, lat, lng, overspeed?]] -> the same, numbers cleaned, bad points dropped. */
export function parseWaypoints(j) {
  return (j?.data ?? []).map((w) => [w[0], Number(w[1]), Number(w[2]), w[3] ? 1 : 0])
    .filter((w) => w[0] && Number.isFinite(w[1]) && Number.isFinite(w[2]) && !(w[1] === 0 && w[2] === 0))
}

export const LONG_STOP_MIN = 30          // stopped this long away from the godown and every shop -> one Telegram alert
export const FAR_KM = 25                 // further than this from the godown -> one alert a day
export const STILL_M = 80                // within this many metres counts as "not moved"
const NEAR_SHOP_M = 100, NEAR_GODOWN_M = 200

/** A GPS fix that cannot be real: a missing part or a whole-number latitude / longitude (the tracker dropped the decimals). */
export const badFix = (lat, lng) => lat == null || lng == null || Number.isInteger(lat) || Number.isInteger(lng)
/** Known stops (settings.fleet_places: charging / parking / a second depot). No "khadi hai" alert there. Default 200 m. */
export const PLACE_M = 200
export const nearPlace = (places, here) => (places ?? []).find((p) => p?.lat != null && p?.lng != null && dist({ lat: Number(p.lat), lng: Number(p.lng) }, here) <= Number(p.radius_m ?? PLACE_M))

/** Metres between two points. */
export function dist(a, b) {
  const R = 6371000, r = Math.PI / 180
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(x))
}

/** Stop + area alerts for one reading during the working day (06:00-22:00 IST). `still` = { lat, lng, since } kept per truck by the
 * caller; returns the new `still` and the alerts (each sent once: job + key). Night moves are handled by alertsFor. */
export function stopAlerts(prev, row, { shops = [], godown = null, places = [], label, now = new Date() } = {}) {
  if (badFix(row.lat, row.lng)) return { still: prev, alerts: [] }
  const here = { lat: row.lat, lng: row.lng }
  const still = prev && dist(prev, here) <= STILL_M ? prev : { ...here, since: (row.seen_at ?? now.toISOString()) }
  const alerts = []
  const day = new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10)
  const m = istMinutes(now)
  if (m < 6 * 60 || m >= 22 * 60) return { still, alerts }
  const name = label ?? row.reg_no
  const link = mapLink(row.lat.toFixed(5), row.lng.toFixed(5))
  const nearGodown = godown?.lat != null && dist(godown, here) <= NEAR_GODOWN_M
  const mins = (now.getTime() - Date.parse(still.since)) / 60000
  if (!nearGodown && !nearPlace(places, here) && mins >= LONG_STOP_MIN && !shops.some((s) => dist(s, here) <= NEAR_SHOP_M)) {
    alerts.push({ job: 'fleet-long-stop', key: `${row.imei}:${still.since}`,
      text: `⏸ ${name} ${Math.round(mins)} minute se ek jagah khadi hai, paas me koi dukaan ya godown nahi. Location: ${link}` })
  }
  if (godown?.lat != null && dist(godown, here) > FAR_KM * 1000) {
    alerts.push({ job: 'fleet-far', key: `${row.imei}:${day}`,
      text: `📍 ${name} godown se ${Math.round(dist(godown, here) / 1000)} km door hai (route area ke bahar?). Location: ${link}` })
  }
  return { still, alerts }
}

/** Short stops inside a trip from its waypoints ([iso, lat, lng, overspeed]): the truck stays within 60 m for 3+ minutes.
 *  Same rule as stopsInTrip in src/features/admin/fleetDay.ts, so the Telegram report and the website agree. */
export function tripStops(w = []) {
  const out = []
  const m = (a, b) => (Date.parse(b) - Date.parse(a)) / 60000
  let i = 0
  while (i < w.length) {
    let j = i
    while (j + 1 < w.length && dist({ lat: w[i][1], lng: w[i][2] }, { lat: w[j + 1][1], lng: w[j + 1][2] }) <= 60) j++
    if (j > i && m(w[i][0], w[j][0]) >= 3) { out.push({ min: m(w[i][0], w[j][0]), lat: w[i][1], lng: w[i][2] }); i = j + 1 } else i++
  }
  return out
}

/** End-of-day Telegram lines for one truck. v: { name, trips: fleet_trip rows, plan?: { sales_paise, sold, bills }, godown? }.
 *  "chali" is moving time only (trip time minus the engine-on stops inside it), owner 9 Dec 2026. */
export function dayReportLines(v) {
  const trips = v.trips ?? []
  if (!trips.length) return [`🚚 ${v.name}: aaj nahi chali`]
  const km = trips.reduce((a, t) => a + Number(t.km ?? 0), 0)
  const stops = trips.flatMap((t) => tripStops(t.waypoints ?? []))
  const atGodown = (s) => v.godown?.lat != null && v.godown?.lng != null && dist(s, { lat: Number(v.godown.lat), lng: Number(v.godown.lng) }) <= 150
  // parked between two trips counts as a stop too (the website's timeline does the same)
  const parked = trips.slice(0, -1).flatMap((t) => (t.end?.lat != null && t.end?.lng != null ? [{ lat: Number(t.end.lat), lng: Number(t.end.lng) }] : []))
  const awayStops = [...stops, ...parked].filter((s) => !atGodown(s)).length
  const driveMin = trips.reduce((a, t) => a + (t.end_at ? (Date.parse(t.end_at) - Date.parse(t.start_at)) / 60000 : 0), 0)
    - stops.reduce((a, s) => a + s.min, 0)
  const socUsed = trips.reduce((a, t) => a + Math.max(0, Number(t.soc_start ?? 0) - Number(t.soc_end ?? 0)), 0)
  const hm = (m) => `${Math.floor(m / 60)}h ${Math.round(m % 60)}m`
  const time = (s) => new Date(s).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })
  const os = trips.reduce((a, t) => a + Number(t.overspeed_min ?? 0), 0)
  const lines = [`🚚 <b>${v.name}</b>: ${Math.round(km * 10) / 10} km · ${trips.length} trip · chali ${hm(driveMin)} (${time(trips[0].start_at)} – ${time(trips.at(-1).end_at ?? trips.at(-1).start_at)})`,
    `   🔋 battery ${Math.round(socUsed)}% kharch${socUsed > 0 ? ` · ${Math.round((km / socUsed) * 10) / 10} km per 1%` : ''}${os ? ` · ⚠️ overspeed ${os} min` : ''}`]
  if (v.plan && Number(v.plan.sales_paise) > 0) {
    const rs = Math.round(Number(v.plan.sales_paise) / 100)
    lines.push(`   💰 bikri ₹${rs.toLocaleString('en-IN')} · ${Math.round(Number(v.plan.sold) * 100) / 100} peti · ${v.plan.bills} bill${km > 0 ? ` · ₹${Math.round(rs / km).toLocaleString('en-IN')} per km` : ''}`)
  }
  // the manager types the parchis the same day or the next, so at 21:00 the sales are often not all in yet
  if (v.plan && awayStops > Number(v.plan.bills ?? 0)) lines.push(`   📝 ${awayStops} jagah ruki, ${v.plan.bills} bill chadhe: baaki parchi abhi entry baaki`)
  return lines
}

/** Minutes since midnight in IST. */
export const istMinutes = (d = new Date()) => { const t = new Date(d.getTime() + 330 * 60000); return t.getUTCHours() * 60 + t.getUTCMinutes() }
/** IST date; a night (22:00-06:00) belongs to the evening's date so one night = one key. */
export function nightKey(d = new Date()) {
  const t = new Date(d.getTime() + 330 * 60000 - (istMinutes(d) < NIGHT.to ? 86400000 : 0))
  return t.toISOString().slice(0, 10)
}
export const isNight = (d = new Date()) => { const m = istMinutes(d); return m >= NIGHT.from || m < NIGHT.to }
export const mapLink = (lat, lng) => `https://maps.google.com/?q=${lat},${lng}`

/** Alerts for one reading: [{ job, key, text }]. The caller sends each only if ops_log has no row (job, key). */
export function alertsFor(v, now = new Date()) {
  const out = []
  const name = v.label ?? v.reg_no
  const day = new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10)
  if (v.soc != null && v.soc < LOW_SOC) {
    out.push({ job: 'fleet-low-battery', key: `${v.imei}:${day}`,
      text: `🔋 ${name}: battery ${Math.round(v.soc)}%${v.range_km != null ? ` (range ~${Math.round(v.range_km)} km)` : ''}. Charge kar lo.` })
  }
  if (v.speed != null && v.speed > MOVING_KMH && isNight(now) && v.lat != null) {
    const t = now.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })
    out.push({ job: 'fleet-night-move', key: `${v.imei}:${nightKey(now)}`,
      text: `🌙 ${name} raat ${t} baje chal rahi hai (${Math.round(v.speed)} km/h). Location: ${mapLink(v.lat, v.lng)}` })
  }
  return out
}

/** A new route point only when the vehicle reported a new position time (or the first ever). */
export const isNewPoint = (prevSeenAt, row) => !!row.seen_at && row.lat != null && row.lng != null && row.seen_at !== prevSeenAt

/** Skip points when the vehicle hasn't moved more than 25 m (GPS noise while parked). */
export function movedEnough(prev, row, minMetres = 25) {
  if (!prev || prev.lat == null || prev.lng == null) return true
  const R = 6371000, r = Math.PI / 180
  const dLat = (row.lat - prev.lat) * r, dLng = (row.lng - prev.lng) * r
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(prev.lat * r) * Math.cos(row.lat * r) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a)) >= minMetres
}
