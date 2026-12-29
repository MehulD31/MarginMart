// "Shops not buying" (owner, 29 Dec 2026): which shops never ordered, stopped, or are buying much less, for the salesman in the field and
// for admin / manager. Data: shops_not_buying() and field_stats() RPCs (supabase/migrations/20261229000100_shops_not_buying.sql).
export type Visit = { at: string; result: VisitResult; note: string | null; by: string | null }
export type NbShop = {
  id: string; name: string; owner: string | null; phone: string | null; area: string | null; route: string | null
  lat: number | null; lng: number | null; created: string; added_by: string | null
  first: string | null; last: string | null; n: number; v30: number; usual: number; top: string[]
  visit: Visit | null; visits: number
}
export type FieldStats = {
  visits: number; shops_visited: number; results: Partial<Record<VisitResult, number>>; converted: number; converted_paise: number; new_shops: number
  people: { name: string; visits: number; shops: number; added: number; orders: number; order_paise: number }[]
}
export type Tab = 'never' | 'stopped' | 'dropping' | 'new'
export const STOP_DAYS = 30
// 30, not 60: 715 shops were imported on 7 Nov and 131 on 21 Nov; those are not new shops.
export const NEW_DAYS = 30

export const RESULTS = [
  { key: 'order', label: 'Order taken', emoji: '✅' },
  { key: 'later', label: 'Come later', emoji: '⏰' },
  { key: 'not_interested', label: 'Not interested', emoji: '🚫' },
  { key: 'other_dealer', label: 'Buys from another dealer', emoji: '🔁' },
  { key: 'no_owner', label: 'Owner not there', emoji: '👤' },
  { key: 'closed', label: 'Shop closed', emoji: '🔒' },
  { key: 'other', label: 'Other', emoji: '📝' },
] as const
export type VisitResult = (typeof RESULTS)[number]['key']
export const resultMeta = (k: string) => RESULTS.find((r) => r.key === k) ?? RESULTS[RESULTS.length - 1]

const day = (iso: string) => Date.parse(iso.slice(0, 10) + 'T00:00:00Z')
export const daysBetween = (from: string, to: string) => Math.round((day(to) - day(from)) / 86_400_000)

/** Which tabs a shop belongs to. A shop can be both "new" and "never". */
export function tabsOf(s: NbShop, today: string): Tab[] {
  const t: Tab[] = []
  if (!s.last) t.push('never')
  else if (daysBetween(s.last, today) > STOP_DAYS) t.push('stopped')
  else if (s.usual > 0 && s.v30 < s.usual / 2) t.push('dropping')
  if (s.added_by || daysBetween(s.created, today) <= NEW_DAYS) t.push('new')
  return t
}

/** Distance in km between two GPS points (haversine). */
export function km(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = (x: number) => (x * Math.PI) / 180
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(h))
}

export type Sort = 'near' | 'gap' | 'value' | 'name'
/** Sort a list. "near" needs the phone's position; shops without GPS go last. "gap" = longest since last buy (never first). */
export function sortShops(list: NbShop[], sort: Sort, today: string, me?: { lat: number; lng: number } | null): NbShop[] {
  const out = [...list]
  if (sort === 'near' && me) {
    const d = (s: NbShop) => (s.lat != null && s.lng != null ? km(me, { lat: s.lat, lng: s.lng }) : Infinity)
    return out.sort((a, b) => d(a) - d(b))
  }
  if (sort === 'value') return out.sort((a, b) => b.usual - a.usual || b.n - a.n)
  if (sort === 'gap') {
    const g = (s: NbShop) => (s.last ? daysBetween(s.last, today) : 1e6)
    return out.sort((a, b) => g(b) - g(a) || a.name.localeCompare(b.name))
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** "12 days ago" style text for the last buy. */
export function lastText(s: NbShop, today: string) {
  if (!s.last) return 'Never bought'
  const d = daysBetween(s.last, today)
  return d <= 0 ? 'Bought today' : d === 1 ? 'Bought yesterday' : `Last bought ${d} days ago`
}

/** Monthly money no longer coming from stopped and dropping shops (their usual month minus the last 30 days). */
export function lostPerMonth(list: NbShop[], today: string) {
  let p = 0
  for (const s of list) {
    const t = tabsOf(s, today)
    if (t.includes('stopped') || t.includes('dropping')) p += Math.max(0, s.usual - s.v30)
  }
  return p
}

// Excel export (owner, 29 Dec 2026: "add export button"). One row per shop; money in whole rupees; dates as yyyy-mm-dd.
export const TAB_LABEL: Record<Tab, string> = { never: 'Never ordered', stopped: 'Stopped', dropping: 'Dropping', new: 'New shop' }
export const EXPORT_COLS = [
  { header: 'Shop', key: 'shop', width: 30 }, { header: 'Owner', key: 'owner', width: 18 }, { header: 'Phone', key: 'phone', width: 13 },
  { header: 'Area', key: 'area', width: 18 }, { header: 'Route', key: 'route', width: 26 }, { header: 'List', key: 'list', width: 22 },
  { header: 'Last bought', key: 'last', width: 12 }, { header: 'Days since', key: 'days', width: 10 }, { header: 'Bills', key: 'bills', width: 7 },
  { header: 'Usual ₹/month', key: 'usual', width: 13 }, { header: 'Last 30 days ₹', key: 'v30', width: 13 }, { header: 'Used to buy', key: 'top', width: 40 },
  { header: 'Last visit', key: 'visitAt', width: 12 }, { header: 'Visit result', key: 'visitResult', width: 22 }, { header: 'Visited by', key: 'visitBy', width: 14 },
  { header: 'Visit note', key: 'visitNote', width: 36 }, { header: 'Visits', key: 'visits', width: 7 }, { header: 'Added by', key: 'addedBy', width: 14 },
  { header: 'Added on', key: 'created', width: 12 }, { header: 'Map', key: 'map', width: 30 },
] as const
export type ExportRow = Record<(typeof EXPORT_COLS)[number]['key'], string | number>
const istDay = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
export function exportRow(s: NbShop, today: string): ExportRow {
  return {
    shop: s.name, owner: s.owner ?? '', phone: s.phone ?? '', area: s.area ?? '', route: s.route ?? '',
    list: tabsOf(s, today).map((t) => TAB_LABEL[t]).join(', '),
    last: s.last ?? '', days: s.last ? daysBetween(s.last, today) : '', bills: s.n,
    usual: Math.round(s.usual / 100), v30: Math.round(s.v30 / 100), top: s.top.join(', '),
    visitAt: s.visit ? istDay(s.visit.at) : '', visitResult: s.visit ? resultMeta(s.visit.result).label : '', visitBy: s.visit?.by ?? '',
    visitNote: s.visit?.note ?? '', visits: s.visits, addedBy: s.added_by ?? '', created: s.created,
    map: s.lat != null && s.lng != null ? `https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lng}` : '',
  }
}
