// One truck's day from Euler trips (owner, 7 Dec 2026). Pure functions, unit-tested (fleetDay.test.ts).
// Euler cuts the day into trips at ignition off. Two kinds of stop come out of that, the same way Traccar reports them:
// parked between two trips, and short stops inside a trip (engine on, a shop delivery) found from the GPS points
// (the truck stays within STOP_RADIUS_M for STOP_MIN_MIN minutes). Each stop is matched to the godown or the nearest shop.

export type Waypoint = [string, number, number, number]            // iso time, lat, lng, overspeed (1/0)
export interface Trip {
  id: string; start_at: string; end_at: string | null; ended: boolean
  start: { lat: number | null; lng: number | null; addr: string | null }; end: { lat: number | null; lng: number | null; addr: string | null }
  km: number | null; soc_start: number | null; soc_end: number | null
  idle_min: number | null; halt_min: number | null; overspeed_min: number | null; waypoints: Waypoint[]
}
export interface Plan { id: string; route: string; status: string; driver: string | null; loaded: number; sold: number; returned: number; bills: number; sales_paise: number; bill_shops: string[]
  bill_list?: { shop: string; total_paise: number; located: boolean; at: string }[]; route_ids?: string[]; trips?: number }
export interface PlanRow { id: string; route: string; route_id: string; status: string; at: string; loaded: number; sold: number; bills: number; sales_paise: number }
export interface RouteShop extends Shop { route_id: string }

/** The route's shops (with a map location) the truck stopped at and the ones it did not, for the routes of the day's loading trips. */
export function routeCoverage(ev: Event[], shops: RouteShop[], routeIds: string[]) {
  const onRoute = shops.filter((s) => routeIds.includes(s.route_id))
  const stopped = new Set(ev.flatMap((e) => (e.kind === 'stop' && e.place.kind === 'shop' && e.place.shopId ? [e.place.shopId] : [])))
  return { total: onRoute.length, visited: onRoute.filter((s) => stopped.has(s.id)), missed: onRoute.filter((s) => !stopped.has(s.id)),
    offRoute: [...stopped].filter((id) => !onRoute.some((s) => s.id === id)).length }
}
/** Euler's 6553.5 km is "no reading" (65535 / 10); a real range is ~150 km. */
export const realRange = (km: number | null | undefined) => (km != null && km < 1000 ? km : null)
export interface FleetVehicle {
  imei: string; reg_no: string; model: string | null; vehicle_id: string | null; vehicle: string | null; capacity: number | null
  lat: number | null; lng: number | null; speed: number | null; soc: number | null; range_km: number | null; km_today: number | null; odo: number | null
  state: string | null; online: boolean | null; seen_at: string | null; updated_at: string
  batt_temp: number | null; motor_temp: number | null; ttfc_min: number | null; route_status: string | null; live_km: number | null
  route: [number, number, string, number | null][]; trips: Trip[]; plan: Plan | null; plans?: PlanRow[]; week: { day: string; km: number; trips: number }[]
}
export interface Shop { id: string; name: string; lat: number; lng: number }
export interface Place { kind: 'godown' | 'shop' | 'other'; name: string | null; shopId?: string; billed?: boolean; metres?: number }
export type Event =
  | { kind: 'trip'; n: number; trip: Trip; min: number; moveMin: number; avgKmh: number | null; socUsed: number | null }
  | { kind: 'stop'; parked: boolean; from: string; to: string; min: number; lat: number; lng: number; place: Place; addr: string | null; quick?: boolean }

export const STOP_RADIUS_M = 60, STOP_MIN_MIN = 3, PARK_MIN_MIN = 2, SHOP_MATCH_M = 80, GODOWN_MATCH_M = 150, MERGE_GAP_MIN = 10, BILLED_PREFER_M = 40

export function metres(aLat: number, aLng: number, bLat: number, bLng: number) {
  const R = 6371000, r = Math.PI / 180
  const dLat = (bLat - aLat) * r, dLng = (bLng - aLng) * r
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}
const mins = (a: string, b: string) => Math.max(0, (Date.parse(b) - Date.parse(a)) / 60000)

/** Godown if within GODOWN_MATCH_M, else the nearest shop within SHOP_MATCH_M, else "other". */
export function placeOf(lat: number, lng: number, shops: Shop[], godown: { lat: number | null; lng: number | null } | null, billed: Set<string> = new Set()): Place {
  if (godown?.lat != null && godown.lng != null && metres(lat, lng, godown.lat, godown.lng) <= GODOWN_MATCH_M) return { kind: 'godown', name: null }
  let best: Shop | null = null, bestM = Infinity, bill: Shop | null = null, billM = Infinity
  for (const s of shops) {
    const m = metres(lat, lng, s.lat, s.lng)
    if (m < bestM) { bestM = m; best = s }
    if (billed.has(s.id) && m < billM) { billM = m; bill = s }
  }
  // Shops next to each other (5-20 m) share one GPS stop. A shop that got a bill from this truck today wins over a nearer one with no bill
  // (owner, 14 Dec 2026: on 11 Dec 6 of 13 billed shops showed as "near <neighbour>, no bill").
  if (bill && billM <= BILLED_PREFER_M) { best = bill; bestM = billM }
  return best && bestM <= SHOP_MATCH_M ? { kind: 'shop', name: best.name, shopId: best.id, billed: billed.has(best.id), metres: Math.round(bestM) } : { kind: 'other', name: null }
}

/** Short stops inside a trip from its GPS points: the truck stays within STOP_RADIUS_M for at least STOP_MIN_MIN minutes. */
export function stopsInTrip(w: Waypoint[]) {
  const out: { from: string; to: string; lat: number; lng: number; min: number }[] = []
  let i = 0
  while (i < w.length) {
    let j = i
    while (j + 1 < w.length && metres(w[i][1], w[i][2], w[j + 1][1], w[j + 1][2]) <= STOP_RADIUS_M) j++
    const m = mins(w[i][0], w[j][0])
    if (j > i && m >= STOP_MIN_MIN) {
      const pts = w.slice(i, j + 1)
      out.push({ from: w[i][0], to: w[j][0], min: m, lat: pts.reduce((a, p) => a + p[1], 0) / pts.length, lng: pts.reduce((a, p) => a + p[2], 0) / pts.length })
      i = j + 1
    } else i++
  }
  return out
}

/** Minutes the truck was really moving in a trip: the trip's clock time minus the short stops inside it (owner, 9 Dec 2026:
 *  on 8 Dec "Driving 4h 25m" counted 13 engine-on shop stops that "Stopped 3h 13m" counted again). */
export function movingMin(t: Trip) {
  const span = t.end_at ? mins(t.start_at, t.end_at) : 0
  return Math.max(0, span - stopsInTrip(t.waypoints ?? []).reduce((a, s) => a + s.min, 0))
}

/** The day as an ordered list: trips, parked stops between them, and short stops inside each trip. */
export function timeline(v: Pick<FleetVehicle, 'trips' | 'plan'>, shops: Shop[], godown: { lat: number | null; lng: number | null } | null): Event[] {
  const billed = new Set(v.plan?.bill_shops ?? [])
  const trips = [...v.trips].sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))
  const ev: Event[] = []
  trips.forEach((t, k) => {
    const min = t.end_at ? mins(t.start_at, t.end_at) : 0, move = movingMin(t)
    ev.push({ kind: 'trip', n: k + 1, trip: t, min, moveMin: move, avgKmh: t.km != null && move > 0 ? (t.km / move) * 60 : null,
      socUsed: t.soc_start != null && t.soc_end != null ? Math.max(0, t.soc_start - t.soc_end) : null })
    for (const s of stopsInTrip(t.waypoints ?? [])) ev.push({ kind: 'stop', parked: false, ...s, place: placeOf(s.lat, s.lng, shops, godown, billed), addr: null })
    const next = trips[k + 1]
    if (next && t.end_at && t.end.lat != null && t.end.lng != null && mins(t.end_at, next.start_at) >= PARK_MIN_MIN) {
      ev.push({ kind: 'stop', parked: true, from: t.end_at, to: next.start_at, min: mins(t.end_at, next.start_at), lat: t.end.lat, lng: t.end.lng,
        place: placeOf(t.end.lat, t.end.lng, shops, godown, billed), addr: t.end.addr })
    }
  })
  const at = (e: Event) => Date.parse(e.kind === 'trip' ? e.trip.start_at : e.from)
  ev.sort((a, b) => at(a) - at(b))
  // stops in a row at the same place (loading at the godown: engine on 7 min, 8 min, then parked) read as one stop
  const key = (p: Place) => (p.kind === 'godown' ? 'godown' : p.kind === 'shop' ? `shop:${p.shopId}` : null)
  const out: Event[] = []
  for (const e of ev) {
    const prev = out.at(-1)
    if (e.kind === 'stop' && prev?.kind === 'stop' && key(e.place) && key(e.place) === key(prev.place) && mins(prev.to, e.from) <= MERGE_GAP_MIN) {
      out[out.length - 1] = { ...prev, to: e.to, min: prev.min + e.min, parked: prev.parked || e.parked, addr: prev.addr ?? e.addr }
    } else out.push(e)
  }
  // A billed shop with a saved location that the truck passed within SHOP_MATCH_M but never stayed 3 minutes at is a quick drop
  // (owner, 14 Dec 2026: Satguru Daily Needs on 11 Dec, one GPS point 61 m away). It still gets a pin, marked quick.
  const seen = new Set(out.flatMap((e) => (e.kind === 'stop' && e.place.kind === 'shop' && e.place.shopId ? [e.place.shopId] : [])))
  for (const s of shops) {
    if (!billed.has(s.id) || seen.has(s.id)) continue
    let best: { at: string; lat: number; lng: number; m: number } | null = null
    for (const t of trips) for (const w of t.waypoints ?? []) {
      const m = metres(w[1], w[2], s.lat, s.lng)
      if (m <= SHOP_MATCH_M && (!best || m < best.m)) best = { at: w[0], lat: w[1], lng: w[2], m }
    }
    if (best) out.push({ kind: 'stop', parked: false, from: best.at, to: best.at, min: 0, lat: best.lat, lng: best.lng, quick: true,
      place: { kind: 'shop', name: s.name, shopId: s.id, billed: true, metres: Math.round(best.m) }, addr: null })
  }
  out.sort((a, b) => at(a) - at(b))
  return out
}

/** Numbers for the day. maxKmh comes from the minute readings (fleet_point), the rest from Euler trips. */
export function summary(v: Pick<FleetVehicle, 'trips' | 'plan' | 'route'>, ev: Event[]) {
  const trips = v.trips.filter((t) => t.ended)
  const km = trips.reduce((a, t) => a + Number(t.km ?? 0), 0)
  const driveMin = ev.reduce((a, e) => a + (e.kind === 'trip' ? e.moveMin : 0), 0)
  const stops = ev.filter((e): e is Extract<Event, { kind: 'stop' }> => e.kind === 'stop')
  // stops away from the godown: each one is likely a delivery, so far fewer bills than this means parchis are not entered yet
  const awayStops = stops.filter((s) => s.place.kind !== 'godown').length
  const bills = Number(v.plan?.bills ?? 0)
  const stopMin = stops.reduce((a, s) => a + s.min, 0)
  const socUsed = trips.reduce((a, t) => a + (t.soc_start != null && t.soc_end != null ? Math.max(0, t.soc_start - t.soc_end) : 0), 0)
  const shopStops = stops.filter((s) => s.place.kind === 'shop')
  const shopIds = new Set(shopStops.map((s) => s.place.shopId))
  const billed = new Set(v.plan?.bill_shops ?? [])
  const sales = Number(v.plan?.sales_paise ?? 0)
  return {
    km, trips: trips.length, driveMin, stopMin, socUsed, kmPerPct: socUsed > 0 ? km / socUsed : null,
    first: trips[0]?.start_at ?? null, last: trips.at(-1)?.end_at ?? null,
    stops: stops.length, awayStops, billsMissing: v.plan ? Math.max(0, awayStops - bills) : 0, shopStops: shopIds.size, billedVisited: [...shopIds].filter((id) => id && billed.has(id)).length, billedShops: billed.size,
    overspeedMin: trips.reduce((a, t) => a + Number(t.overspeed_min ?? 0), 0), idleMin: trips.reduce((a, t) => a + Number(t.idle_min ?? 0), 0),
    maxKmh: Math.max(0, ...v.route.map((p) => Number(p[3] ?? 0))),
    salesPerKm: km > 0 && sales > 0 ? sales / km : null, casesPerKm: km > 0 && v.plan ? Number(v.plan.sold) / km : null,
  }
}
