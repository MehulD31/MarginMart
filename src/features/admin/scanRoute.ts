import { nameScore } from '../../shared/parchiScan.js'

// Scan parchis + the truck's live route (owner, 22 Dec 2026: "shops can also be checked via the live vehicle route, where it stops, sequence-wise").
// Tested on 21 Dec, CG07DJ1091: all 14 bill shops that have a location were within 52 m of a GPS point (most within 16 m), in parchi order.
// The truck reports about every 7 minutes, so a short stop can be missed: the route only helps a guess, it never links a shop on its own.

export interface RoutePoint { at: string; lat: number; lng: number }
export interface GeoShop { id: string; name: string; owner_name?: string | null; lat: number | null; lng: number | null }
export interface Visit { shopId: string; at: string; m: number }

/** Metres between two points (haversine). */
export function metres(aLat: number, aLng: number, bLat: number, bLng: number) {
  const r = (d: number) => (d * Math.PI) / 180
  const h = Math.sin(r(bLat - aLat) / 2) ** 2 + Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(r(bLng - aLng) / 2) ** 2
  return 2 * 6371000 * Math.asin(Math.sqrt(h))
}

/** Shops the truck came within `radius` metres of, with the time of its closest point, in the order it reached them. */
export function visits(points: RoutePoint[], shops: GeoShop[], radius = 60): Visit[] {
  const out: Visit[] = []
  for (const s of shops) {
    if (s.lat == null || s.lng == null) continue
    let best: { at: string; m: number } | null = null
    for (const p of points) {
      if (Math.abs(p.lat - s.lat) > 0.002 || Math.abs(p.lng - s.lng) > 0.002) continue   // about 200 m: skip the far ones cheaply
      const m = metres(p.lat, p.lng, s.lat, s.lng)
      if (m <= radius && (!best || m < best.m)) best = { at: p.at, m }
    }
    if (best) out.push({ shopId: s.id, at: best.at, m: Math.round(best.m) })
  }
  return out.sort((a, b) => a.at.localeCompare(b.at))
}

/** The stops between two times (either may be missing), not yet used by another parchi: where a parchi between two known ones must have been. */
export function between(v: Visit[], after: string | null, before: string | null, used: Set<string>) {
  return v.filter((x) => (!after || x.at > after) && (!before || x.at < before) && !used.has(x.shopId))
}

/** The stop window of parchi i: from the stop of the nearest linked parchi before it to the one after it (both ends included: two shops can share
 *  one GPS point). Linked parchis whose shop the truck did not stop at are skipped. */
export function windowOf(slips: { shopId: string | null }[], i: number, v: Visit[]) {
  const at = (id: string | null) => (id ? v.find((x) => x.shopId === id)?.at ?? null : null)
  let after: string | null = null, before: string | null = null
  for (let k = i - 1; k >= 0 && !after; k--) after = at(slips[k].shopId)
  for (let k = i + 1; k < slips.length && !before; k++) before = at(slips[k].shopId)
  return v.filter((x) => (!after || x.at >= after) && (!before || x.at <= before))
}

/** Route pass over the parchis in page order: an unlinked parchi (not one the manager is typing in) gets the visited shop its name clearly is,
 *  looking in its stop window first, then at all the day's stops. Each newly linked parchi narrows the next one's window. */
export function applyRoute<S extends { shopId: string | null; shop: string; shopRoman: string | null; paper?: string; removed?: boolean; manualShop?: boolean; routeHit?: boolean }>(
  slips: S[], v: Visit[], shops: GeoShop[]): S[] {
  if (!v.length) return slips
  const out = [...slips]
  const live = () => out.filter((s) => !s.removed)
  const visited = new Set(v.map((x) => x.shopId))
  const byId = new Map(shops.map((s) => [s.id, s]))
  for (let i = 0; i < out.length; i++) {
    const s = out[i]
    if (s.removed || s.manualShop) continue
    // an automatic link to a shop with a location the truck never came near (21 Dec: "Raju Kirana" = a Raju Kirana in Camp 2, the bill was
    // Raju Tea Stall on the route) may be replaced by a clear route guess; with no clear guess it stays, and the page warns about it
    const cur = s.shopId ? byId.get(s.shopId) : undefined
    if (s.shopId && !(cur && cur.lat != null && !visited.has(cur.id))) continue
    const name = s.paper || s.shopRoman || s.shop
    const li = live().indexOf(s)
    const others = live().map((x, k) => (k === li ? { ...x, shopId: null } : x))
    const g = routeGuess(name, windowOf(others, li, v), shops) ?? routeGuess(name, v, shops)
    if (g && g.id !== s.shopId) out[i] = { ...s, shopId: g.id, shopRoman: g.name, routeHit: true }
  }
  return out
}

/** The shop a written name most likely is, among the shops the truck stopped at: only when clearly the best (looser than the list-wide guess, since
 *  the route has already narrowed it down). null = no clear answer. */
export function routeGuess(name: string, v: Visit[], shops: GeoShop[]): GeoShop | null {
  if (!name.trim() || !v.length) return null
  const byId = new Map(shops.map((s) => [s.id, s]))
  const sc = [...new Set(v.map((x) => x.shopId))].map((id) => byId.get(id)).filter((s): s is GeoShop => !!s)
    .map((s) => ({ s, n: Math.max(nameScore(name, s.name), s.owner_name ? nameScore(name, `${s.name} ${s.owner_name}`) : 0) })).sort((a, b) => b.n - a.n)
  return sc[0] && sc[0].n >= 0.55 && (!sc[1] || sc[0].n - sc[1].n >= 0.1) ? sc[0].s : null
}
