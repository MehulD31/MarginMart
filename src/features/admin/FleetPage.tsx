import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { BatteryMedium, Gauge, MapPin, Navigation, ParkingSquare, Store, Thermometer, Timer, Truck, Warehouse, Zap } from 'lucide-react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { supabase } from '../../shared/api/supabase'
import { must, useVehicles } from '../../shared/api/db'
import { formatPaise } from '../../shared/money'
import { casesNum } from '../../shared/cases'
import { errorMessage } from '../../shared/ui/errors'
import { Alert, Empty, PageHeader, Skeleton, type Msg } from '../../shared/ui/kit'
import { realRange, routeCoverage, summary, timeline, type Event, type FleetVehicle, type RouteShop } from './fleetDay'
import { useTripBoard } from './trips'

// Live vehicles (owner, 28 Nov 2026; trip report 7 Dec 2026). Live position from Euler every minute (scripts/fleet/poll.mjs),
// Euler's own trips every 10 minutes (fleet_trip), and the loading trip of the same day (cases, bills, sales), in one view:
// what an owner asks about a truck's day: how far, how long, where it stopped, which shops, battery, and ₹ per km.
// trip lines never use the stop colours (green = shop billed, orange = shop no bill, grey = other), owner 7 Dec 2026
const TRIP_COLORS = ['#2563eb', '#9333ea', '#0891b2', '#db2777', '#4f46e5', '#0f766e']
const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }) : '—')
const hm = (m: number) => (m < 1 ? '<1m' : m < 60 ? `${Math.round(m)}m` : `${Math.floor(m / 60)}h ${Math.round(m % 60)}m`)
const km1 = (n: number | null | undefined) => (n == null ? '—' : `${Math.round(n * 10) / 10}`)
const rupees = (p: number) => formatPaise(Math.round(p / 100) * 100)
const shortAddr = (a: string | null) => (a ? a.replace(/^[0-9A-Z]{4}\+[0-9A-Z]{2,3},\s*/, '').split(',').slice(0, 2).join(',') : null)

interface Day { day: string; godown: { lat: number | null; lng: number | null } | null; vehicles: FleetVehicle[] }
const useFleetDay = (day: string) => useQuery({
  queryKey: ['fleet-day', day],
  queryFn: () => must<Day>(supabase.rpc('fleet_day', { p_day: day })),
  refetchInterval: day === todayIST() ? 30_000 : false,
})
const useShopPins = () => useQuery({
  queryKey: ['shop-pins'], staleTime: 10 * 60_000,
  queryFn: async () => (await must<{ id: string; name: string; lat: number | null; lng: number | null; route_id: string }[]>(supabase.from('shop').select('id, name, lat, lng, route_id').eq('active', true).not('lat', 'is', null).limit(5000)))
    .filter((s): s is RouteShop => s.lat != null && s.lng != null),
})

/** running / charging / parked / sleep / offline from the latest reading. */
function liveState(v: FleetVehicle, now: number) {
  const fresh = v.seen_at ? now - Date.parse(v.seen_at) < 5 * 60000 : false
  if (fresh && (v.speed ?? 0) > 3) return 'running'
  if (fresh && (v.ttfc_min ?? 0) > 0 && (v.speed ?? 0) === 0 && /charg/i.test(`${v.state} ${v.route_status}`)) return 'charging'
  if (v.state && /run/i.test(v.state)) return fresh ? 'running' : 'parked'
  return /sleep/i.test(v.state ?? '') ? 'sleep' : v.online === false ? 'offline' : 'parked'
}
/** A stop's shop name. Only a billed shop is named as visited; an unbilled one is the nearest saved shop, so "near X"
 *  (owner, 9 Dec 2026: on 8 Dec most stop names were guesses, not the shops on the parchis). */
function stopName(e: Extract<Event, { kind: 'stop' }>, t: (k: string, o?: Record<string, unknown>) => string) {
  if (e.place.kind !== 'shop') return null
  return e.place.billed ? e.place.name : t('fleet.near', { s: e.place.name })
}

function ago(iso: string | null, t: (k: string, o?: Record<string, unknown>) => string, now: number) {
  if (!iso) return '—'
  const m = Math.round((now - Date.parse(iso)) / 60000)
  if (m < 1) return t('fleet.justNow')
  if (m < 60) return t('fleet.minAgo', { n: m })
  const h = Math.floor(m / 60)
  return h < 24 ? t('fleet.hrAgo', { n: h }) : new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}

function DayMap({ v, events, godown, showNow }: { v: FleetVehicle; events: Event[]; godown: Day['godown']; showNow: boolean }) {
  const { t } = useTranslation()
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const layer = useRef<L.LayerGroup | null>(null)
  const fittedFor = useRef('')
  useEffect(() => {
    if (!el.current || map.current) return
    map.current = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([21.21, 81.38], 12)   // Bhilai
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map.current)
    layer.current = L.layerGroup().addTo(map.current)
    return () => { map.current?.remove(); map.current = null; fittedFor.current = '' }
  }, [])
  useEffect(() => {
    const m = map.current, g = layer.current
    if (!m || !g) return
    g.clearLayers()
    const pts: L.LatLngExpression[] = []
    const pin = (html: string) => L.divIcon({ className: 'fleet-pin', iconSize: [0, 0], html: `<div style="transform:translate(-50%,-50%)">${html}</div>` })
    // each trip in its own colour
    v.trips.forEach((t, i) => {
      const line = t.waypoints.map((w) => [w[1], w[2]] as [number, number])
      if (line.length > 1) {
        // (Euler's 4th waypoint value is set on almost every point even with 0 overspeed minutes, so it is not drawn as overspeed)
        L.polyline(line, { color: TRIP_COLORS[i % TRIP_COLORS.length], weight: 5, opacity: 0.8 }).addTo(g)
        line.forEach((p) => pts.push(p))
      }
    })
    // the trip running now (no Euler waypoints yet): the minute readings after the last finished trip
    const lastEnd = v.trips.at(-1)?.end_at
    const live = showNow ? v.route.filter((p) => !lastEnd || Date.parse(p[2]) > Date.parse(lastEnd)).map((p) => [p[0], p[1]] as [number, number]) : []
    if (live.length > 1) { L.polyline(live, { color: '#0f172a', weight: 4, opacity: 0.6, dashArray: '6 6' }).addTo(g); live.forEach((p) => pts.push(p)) }
    let n = 0
    for (const e of events) {
      if (e.kind !== 'stop' || e.place.kind === 'godown') continue
      n++
      const c = e.place.kind === 'shop' ? (e.place.billed ? '#16a34a' : '#d97706') : '#64748b'
      L.marker([e.lat, e.lng], { icon: pin(`<span style="display:grid;place-items:center;width:22px;height:22px;border-radius:50%;background:${c};color:#fff;font:700 11px system-ui;border:2px solid #fff;box-shadow:0 1px 3px #0006">${n}</span>`) })
        .bindTooltip(`${stopName(e, t) ?? shortAddr(e.addr) ?? ''} · ${hm(e.min)}`).addTo(g)
    }
    if (godown?.lat != null && godown.lng != null) L.marker([godown.lat, godown.lng], { icon: pin('<span style="font-size:22px;filter:drop-shadow(0 1px 2px #0006)">🏠</span>') }).addTo(g)
    if (showNow && v.lat != null && v.lng != null) {
      L.marker([v.lat, v.lng], { icon: pin(`<span style="background:#0f172a;color:#fff;font:600 12px/1.2 system-ui;padding:3px 7px;border-radius:999px;white-space:nowrap;box-shadow:0 1px 4px #0005">🚚 ${(v.vehicle ?? v.reg_no).replace(/</g, '')}</span>`) }).addTo(g)
      pts.push([v.lat, v.lng])
    }
    const key = `${v.imei}:${v.trips.length}:${showNow}`
    if (pts.length && fittedFor.current !== key) { m.fitBounds(L.latLngBounds(pts).pad(0.15), { maxZoom: 15 }); fittedFor.current = key }
  }, [v, events, godown, showNow, t])
  return <div ref={el} data-testid="fleet-map" className="fleet-map" />
}

export default function FleetPage() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [day, setDay] = useState(todayIST())
  const fleet = useFleetDay(day)
  const shops = useShopPins()
  const vehicles = useVehicles()
  const [pick, setPick] = useState<string | null>(null)
  const [msg, setMsg] = useState<Msg>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(i) }, [])
  // trucks linked to our vehicles first (Vehicle 1, 2, 3), GPS units not linked yet after
  const list = useMemo(() => [...(fleet.data?.vehicles ?? [])].sort((a, b) => Number(!a.vehicle) - Number(!b.vehicle) || (a.vehicle ?? a.reg_no).localeCompare(b.vehicle ?? b.reg_no)), [fleet.data])
  // first truck that moved this day, else the first one
  const sel = list.find((v) => v.imei === pick) ?? list.find((v) => v.trips.length) ?? list[0]
  const events = useMemo(() => (sel ? timeline(sel, shops.data ?? [], fleet.data?.godown ?? null) : []), [sel, shops.data, fleet.data])
  const s = useMemo(() => (sel ? summary(sel, events) : null), [sel, events])
  const ours = (vehicles.data ?? []).filter((v) => v.active && !/^QA /.test(v.name))
  const link = async (imei: string, vehicleId: string) => {
    setMsg(null)
    try { await must(supabase.rpc('fleet_link', { p_imei: imei, p_vehicle: vehicleId || null })); void qc.invalidateQueries({ queryKey: ['fleet-day'] }) }
    catch (e) { setMsg({ kind: 'error', text: errorMessage(t, e) }) }
  }
  const isToday = day === todayIST()
  const stale = isToday && list.length > 0 && list.every((v) => now - Date.parse(v.updated_at) > 15 * 60000)
  return (
    <section className="stack-lg">
      <PageHeader title={t('fleet.title')} sub={t('fleet.sub2')} />
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div className="segmented" role="tablist" aria-label={t('fleet.day')}>
          {[todayIST(), shift(todayIST(), -1)].map((d, i) => <button key={d} type="button" role="tab" className="btn-sm" aria-selected={day === d} onClick={() => setDay(d)}>{t(i ? 'fleet.yesterday' : 'fleet.today')}</button>)}
        </div>
        <label className="field" style={{ maxWidth: 180 }}><span className="sr-only">{t('fleet.day')}</span>
          <input type="date" value={day} max={todayIST()} aria-label={t('fleet.day')} onChange={(e) => setDay(e.target.value || todayIST())} /></label>
      </div>
      {fleet.isError && <Alert msg={{ kind: 'error', text: errorMessage(t, fleet.error) }} />}
      {stale && <Alert msg={{ kind: 'warn', text: t('fleet.stale', { at: ago(list[0].updated_at, t, now) }) }} />}
      <Alert msg={msg} />
      {fleet.isLoading ? <Skeleton rows={5} /> : !sel || !s ? <div className="card"><Empty icon={<Truck size={26} />} title={t('fleet.none')} /></div> : <>
        {/* every truck at a glance; tap one to see its day */}
        <div className="fleet-strip" role="tablist" aria-label={t('fleet.title')}>
          {list.map((v) => {
            const st = isToday ? liveState(v, now) : 'past', km = v.trips.reduce((a, x) => a + Number(x.km ?? 0), 0) + (isToday && st === 'running' ? Number(v.live_km ?? 0) : 0)
            return (
              <button key={v.imei} type="button" role="tab" aria-selected={v.imei === sel.imei} className="fleet-chip" onClick={() => setPick(v.imei)} data-testid="fleet-chip">
                <span className={`dot dot-${st}`} aria-hidden="true" />
                <span className="grow" style={{ textAlign: 'left', minWidth: 0 }}><b>{v.vehicle ?? v.reg_no}</b>
                  <span className="cell-sub" style={{ display: 'block' }}>{km1(km)} km{isToday ? ` · ${v.soc != null ? `${Math.round(v.soc)}%` : '—'}` : ` · ${t('fleet.k.trips', { n: v.trips.length })}`}</span></span>
              </button>)
          })}
        </div>

        <VehicleNow v={sel} now={now} isToday={isToday} />

        <div className="fleet-kpis" data-testid="fleet-kpis">
          <Kpi icon={<Navigation size={16} />} label={t('fleet.k.km')} value={`${km1(s.km)} km`} sub={t('fleet.k.trips', { n: s.trips })} />
          <Kpi icon={<Timer size={16} />} label={t('fleet.k.drive')} value={hm(s.driveMin)} sub={s.first ? `${time(s.first)} – ${time(s.last)}` : '—'} />
          <Kpi icon={<ParkingSquare size={16} />} label={t('fleet.k.stopped')} value={hm(s.stopMin)} sub={t('fleet.k.stops', { n: s.stops })} />
          <Kpi icon={<BatteryMedium size={16} />} label={t('fleet.k.battery')} value={`${Math.round(s.socUsed)}%`} sub={s.kmPerPct ? t('fleet.k.kmPerPct', { n: km1(s.kmPerPct) }) : '—'} />
          <Kpi icon={<Store size={16} />} label={t('fleet.k.shops')} value={sel.plan ? String(s.billedVisited) : '—'} sub={sel.plan ? t('fleet.k.billedOf', { a: s.billedVisited, b: s.billedShops, n: s.awayStops }) : t('fleet.k.noTrip')} />
          <Kpi icon={<Gauge size={16} />} label={t('fleet.k.speed')} value={s.maxKmh ? `${Math.round(s.maxKmh)} km/h` : '—'} sub={s.overspeedMin ? t('fleet.k.overspeed', { n: s.overspeedMin }) : t('fleet.k.noOverspeed')} warn={s.overspeedMin > 0} />
        </div>

        {sel.plan && <BusinessCard v={sel} s={s} events={events} />}
        {sel.plan?.route_ids?.length ? <RouteCover events={events} shops={shops.data ?? []} routeIds={sel.plan.route_ids} route={sel.plan.route} /> : null}

        <DayMap v={sel} events={events} godown={fleet.data?.godown ?? null} showNow={isToday} />
        <div className="row cell-sub" style={{ gap: 14, flexWrap: 'wrap' }}>
          {sel.trips.map((tr, i) => <span key={tr.id}><i className="lg-line" style={{ background: TRIP_COLORS[i % TRIP_COLORS.length] }} /> {t('fleet.tripN', { n: i + 1 })} · {time(tr.start_at)}</span>)}
          {isToday && liveState(sel, now) === 'running' && <span><i className="lg-line" style={{ background: 'repeating-linear-gradient(90deg,#0f172a 0 5px,transparent 5px 9px)' }} /> {t('fleet.l.now')}</span>}
        </div>
        <div className="row cell-sub" style={{ gap: 14, flexWrap: 'wrap' }}>
          <span className="cell-sub">{t('fleet.l.stops')}</span>
          <span><i className="lg-dot" style={{ background: '#16a34a' }} /> {t('fleet.l.billed')}</span>
          <span><i className="lg-dot" style={{ background: '#d97706' }} /> {t('fleet.l.noBill')}</span>
          <span><i className="lg-dot" style={{ background: '#64748b' }} /> {t('fleet.l.other')}</span>
          <span>🏠 {t('fleet.godown')}</span>
        </div>

        <Timeline events={events} v={sel} isToday={isToday} now={now} />
        <NoGps day={day} linked={new Set(list.flatMap((v) => (v.vehicle_id ? [v.vehicle_id] : [])))} />
        <Week v={sel} />

        <details className="card">
          <summary className="cell-title">{t('fleet.setup')}</summary>
          <div className="stack" style={{ marginTop: 10 }}>{list.map((v) => (
            <label key={v.imei} className="field" style={{ maxWidth: 320 }}><span className="cell-sub">{v.reg_no} · {t('fleet.whichTruck')}</span>
              <select value={v.vehicle_id ?? ''} onChange={(e) => void link(v.imei, e.target.value)} aria-label={`${t('fleet.whichTruck')}: ${v.reg_no}`}>
                <option value="">{t('fleet.notLinked')}</option>
                {ours.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select></label>))}</div>
        </details>
      </>}
    </section>
  )
}

function Kpi({ icon, label, value, sub, warn }: { icon: React.ReactNode; label: string; value: string; sub: string; warn?: boolean }) {
  return <div className={`fleet-kpi${warn ? ' warn' : ''}`}><span className="cell-sub row" style={{ gap: 6 }}>{icon}{label}</span><b className="num">{value}</b><span className="cell-sub">{sub}</span></div>
}

function VehicleNow({ v, now, isToday }: { v: FleetVehicle; now: number; isToday: boolean }) {
  const { t } = useTranslation()
  const st = liveState(v, now)
  const soc = v.soc != null ? Math.round(v.soc) : null
  // a past day: only the name; battery, state and position are "now" and would be read as that day's
  if (!isToday) return (
    <div className="card" data-testid="fleet-now"><div className="cell-title">{v.vehicle ? `${v.vehicle} · ${v.reg_no}` : v.reg_no}</div>
      <div className="cell-sub">{v.model ?? ''}{v.odo != null ? `${v.model ? ' · ' : ''}${t('fleet.odo', { n: Math.round(v.odo) })}` : ''}</div></div>)
  return (
    <div className="card stack" style={{ gap: 10 }} data-testid="fleet-now">
      <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <div className="cell-title">{v.vehicle ? `${v.vehicle} · ${v.reg_no}` : v.reg_no}</div>
          <div className="cell-sub">{v.model ?? ''}{v.model ? ' · ' : ''}{t('fleet.updated', { at: ago(v.seen_at ?? v.updated_at, t, now) })}{v.odo != null ? ` · ${t('fleet.odo', { n: Math.round(v.odo) })}` : ''}</div>
        </div>
        {isToday && <span className={`badge ${st === 'running' ? 'badge-green' : st === 'charging' ? 'badge-blue' : st === 'offline' ? 'badge-red' : 'badge-amber'}`} data-testid="fleet-state">
          {t(`fleet.state.${st}`)}{st === 'running' && v.speed ? ` · ${Math.round(v.speed)} km/h` : ''}</span>}
      </div>
      {isToday && st === 'running' && v.live_km ? <Alert msg={{ kind: 'success', text: t('fleet.onTrip', { n: km1(v.live_km) }) }} /> : null}
      <div className="fleet-battery" aria-label={t('fleet.k.battery')}>
        <i style={{ width: `${soc ?? 0}%`, background: soc != null && soc < 20 ? '#dc2626' : soc != null && soc < 40 ? '#f59e0b' : '#22c55e' }} />
        <span>{soc != null ? `${soc}%` : '—'}{realRange(v.range_km) != null ? ` · ${t('fleet.range', { n: Math.round(realRange(v.range_km)!) })}` : ''}{st === 'charging' && v.ttfc_min ? ` · ${t('fleet.full', { t: hm(v.ttfc_min) })}` : ''}</span>
      </div>
      <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
        {v.batt_temp != null && <span className="cell-sub num"><Thermometer size={15} aria-hidden="true" style={{ verticalAlign: '-3px' }} /> {t('fleet.temps', { b: Math.round(v.batt_temp), m: Math.round(v.motor_temp ?? 0) })}</span>}
        {v.lat != null && v.lng != null && <a className="cell-sub" href={`https://maps.google.com/?q=${v.lat},${v.lng}`} target="_blank" rel="noreferrer"><MapPin size={15} aria-hidden="true" style={{ verticalAlign: '-3px' }} /> {t('fleet.openMap')}</a>}
      </div>
    </div>)
}

function BusinessCard({ v, s, events }: { v: FleetVehicle; s: ReturnType<typeof summary>; events: Event[] }) {
  const { t } = useTranslation()
  const p = v.plan!
  // which billed shops the GPS really saw a stop at (matched by name; bill_list has names only)
  const seen = new Set(events.flatMap((e) => (e.kind === 'stop' && !e.quick && e.place.kind === 'shop' && e.place.billed && e.place.name ? [e.place.name] : [])))
  const quick = new Set(events.flatMap((e) => (e.kind === 'stop' && e.quick && e.place.name ? [e.place.name] : [])))
  return (
    <div className="card stack" style={{ gap: 8 }} data-testid="fleet-business">
      <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}><b>{t('fleet.b.title', { r: p.route })}</b>{p.driver && <span className="cell-sub">{t('fleet.b.driver', { d: p.driver })}</span>}</div>
      <div className="fleet-biz">
        <div><span>{t('fleet.b.loaded')}</span><b className="num">{casesNum(p.loaded)}</b></div>
        <div><span>{t('fleet.b.sold')}</span><b className="num">{casesNum(p.sold)}</b></div>
        <div><span>{t('fleet.b.sales')}</span><b className="num">{rupees(p.sales_paise)}</b></div>
        <div><span>{t('fleet.b.perKm')}</span><b className="num">{s.salesPerKm ? rupees(s.salesPerKm) : '—'}</b></div>
      </div>
      <div className="cell-sub">{t('fleet.b.line', { bills: p.bills, cpk: s.casesPerKm ? casesNum(s.casesPerKm) : '—' })}</div>
      {/* the manager types the parchis in the same day or the next, so a low count usually means "not entered yet", not "not sold" */}
      {s.billsMissing > 0 && <div className="cell-sub text-warn" data-testid="fleet-bills-missing">{t('fleet.b.missing', { s: s.awayStops, b: p.bills })}</div>}
      {(v.plans ?? []).length > 1 && <div className="cell-sub" data-testid="fleet-plans">{t('fleet.b.many', { n: v.plans!.length })}: {v.plans!.map((x) => t('fleet.b.one', { at: time(x.at), c: casesNum(x.loaded), s: rupees(x.sales_paise) })).join(' · ')}</div>}
      {/* who the bills went to; a shop with no map location can't be matched to a stop, so say so */}
      {(p.bill_list ?? []).length > 0 && <ul className="plain-list stack" style={{ gap: 4 }} data-testid="fleet-bills">{p.bill_list!.map((b, i) => (
        <li key={i} className="row-between" style={{ gap: 8 }}><span>{b.shop}{!b.located ? <span className="cell-sub"> · {t('fleet.b.noPin')}</span> : seen.has(b.shop) ? <span className="cell-sub text-ok"> · {t('fleet.b.onMap')}</span> : quick.has(b.shop) ? <span className="cell-sub text-ok"> · {t('fleet.b.quick')}</span> : <span className="cell-sub text-warn"> · {t('fleet.b.noStop')}</span>}</span><b className="num">{rupees(b.total_paise)}</b></li>))}</ul>}
    </div>)
}

/** Of the route's shops, which the truck stopped at and which it missed (owner: "which shops did it not go to?"). */
function RouteCover({ events, shops, routeIds, route }: { events: Event[]; shops: RouteShop[]; routeIds: string[]; route: string }) {
  const { t } = useTranslation()
  const c = routeCoverage(events, shops, routeIds)
  if (!c.total) return null
  const pct = Math.round((c.visited.length / c.total) * 100)
  return (
    <details className="card" data-testid="fleet-cover">
      <summary className="stack" style={{ gap: 6, cursor: 'pointer' }}>
        <span className="row-between" style={{ gap: 8 }}><b>{t('fleet.c.title', { r: route })}</b><b className="num">{c.visited.length} / {c.total}</b></span>
        <span className="fleet-battery" style={{ height: 10 }}><i style={{ width: `${pct}%`, background: pct >= 50 ? '#22c55e' : '#f59e0b' }} /></span>
        <span className="cell-sub">{t('fleet.c.sub', { n: c.missed.length })}{c.offRoute ? ` · ${t('fleet.c.off', { n: c.offRoute })}` : ''}</span>
      </summary>
      <ul className="plain-list fleet-missed">{c.missed.map((s) => (
        <li key={s.id} className="row-between" style={{ gap: 8 }}><span>{s.name}</span>
          <a className="cell-sub" href={`https://maps.google.com/?q=${s.lat},${s.lng}`} target="_blank" rel="noreferrer">{t('fleet.map')}</a></li>))}</ul>
    </details>)
}

/** Trucks that had a loading trip but no GPS (rented, or GPS not linked): their cases and sales, so the day is complete. */
function NoGps({ day, linked }: { day: string; linked: Set<string> }) {
  const { t } = useTranslation()
  const board = useTripBoard(day)
  const rows = (board.data ?? []).filter((b) => b.plan_id && b.status && b.status !== 'planning' && !linked.has(b.vehicle_id))
  if (!rows.length) return null
  return (
    <div className="card stack" style={{ gap: 8 }} data-testid="fleet-nogps">
      <b>{t('fleet.n.title')}</b>
      <ul className="plain-list stack" style={{ gap: 6 }}>{rows.map((b) => (
        <li key={b.vehicle_id} className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span><b>{b.vehicle}</b> <span className="cell-sub">· {b.route}</span></span>
          <span className="cell-sub num">{t('fleet.n.line', { l: casesNum(b.loaded), s: casesNum(b.sold), r: rupees(b.sales_paise) })}</span></li>))}</ul>
      <span className="cell-sub">{t('fleet.n.hint')}</span>
    </div>)
}

function Timeline({ events, v, isToday, now }: { events: Event[]; v: FleetVehicle; isToday: boolean; now: number }) {
  const { t } = useTranslation()
  // phone-friendly: trips, shop stops and godown by default; short stops elsewhere one tap away
  const [all, setAll] = useState(false)
  if (!events.length) return <div className="card"><Empty icon={<Truck size={24} />} title={t('fleet.noTrips')} /></div>
  const hidden = events.filter((e) => e.kind === 'stop' && e.place.kind === 'other').length
  const numbered = new Map<Event, number>()
  let k = 0
  for (const e of events) if (e.kind === 'stop' && e.place.kind !== 'godown') numbered.set(e, ++k)
  const shown = all ? events : events.filter((e) => !(e.kind === 'stop' && e.place.kind === 'other'))
  const name = (e: Extract<Event, { kind: 'stop' }>) => e.place.kind === 'godown' ? t('fleet.godown') : e.place.kind === 'shop' ? stopName(e, t) : (shortAddr(e.addr) ?? t('fleet.unknownPlace'))
  return (
    <div className="card stack" style={{ gap: 0 }} data-testid="fleet-timeline">
      <div className="row-between" style={{ marginBottom: 8, gap: 8, flexWrap: 'wrap' }}><b>{t('fleet.dayTitle')}</b>
        {hidden > 0 && <button type="button" className="btn-sm" onClick={() => setAll((x) => !x)} data-testid="fleet-all-stops">{all ? t('fleet.lessStops') : t('fleet.allStops', { n: hidden })}</button>}</div>
      <ol className="fleet-tl">{shown.map((e, i) => {
        if (e.kind === 'trip') {
          const c = TRIP_COLORS[(e.n - 1) % TRIP_COLORS.length]
          return (
            <li key={`t${e.trip.id}`} className="tl-trip" style={{ borderColor: c }}>
              <div className="row-between" style={{ gap: 8 }}><b><span style={{ color: c }}>●</span> {t('fleet.tripN', { n: e.n })} · {time(e.trip.start_at)} – {time(e.trip.end_at)}</b><b className="num">{km1(e.trip.km)} km</b></div>
              <div className="cell-sub">{shortAddr(e.trip.start.addr) ?? '—'} → {shortAddr(e.trip.end.addr) ?? '—'}</div>
              <div className="cell-sub num">{hm(e.min)}{e.min - e.moveMin >= 1 ? ` · ${t('fleet.moving', { t: hm(e.moveMin) })}` : ''}{e.avgKmh ? ` · ${t('fleet.avg', { n: Math.round(e.avgKmh) })}` : ''}{e.socUsed != null ? ` · 🔋 ${Math.round(e.trip.soc_start ?? 0)}% → ${Math.round(e.trip.soc_end ?? 0)}%` : ''}
                {e.trip.overspeed_min ? <span className="text-warn"> · {t('fleet.k.overspeed', { n: e.trip.overspeed_min })}</span> : null}{e.trip.idle_min ? ` · ${t('fleet.idle', { n: e.trip.idle_min })}` : ''}</div>
            </li>)
        }
        const n = numbered.get(e)
        return (
          <li key={`s${i}`} className={`tl-stop tl-${e.place.kind}`}>
            <div className="row-between" style={{ gap: 8 }}>
              <span>{e.place.kind === 'godown' ? <Warehouse size={15} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> : <span className="tl-n">{n}</span>} <b>{name(e)}</b>
                {e.place.kind === 'shop' && <span className={`badge ${e.place.billed ? 'badge-green' : 'badge-amber'}`} style={{ marginLeft: 6 }}>{t(e.place.billed ? 'fleet.billed' : 'fleet.noBill')}</span>}</span>
              <span className="cell-sub num">{hm(e.min)}</span>
            </div>
            <div className="cell-sub">{time(e.from)} – {time(e.to)} · {t(e.parked ? 'fleet.parked' : 'fleet.stopEngineOn')}
              {e.place.kind !== 'godown' && <> · <a href={`https://maps.google.com/?q=${e.lat},${e.lng}`} target="_blank" rel="noreferrer">{t('fleet.map')}</a></>}</div>
          </li>)
      })}
        {isToday && liveState(v, now) === 'running' && <li className="tl-trip" style={{ borderColor: '#0f172a', borderStyle: 'dashed' }}><b><Zap size={15} aria-hidden="true" style={{ verticalAlign: '-2px' }} /> {t('fleet.onTrip', { n: km1(v.live_km) })}</b></li>}
      </ol>
    </div>)
}

function Week({ v }: { v: FleetVehicle }) {
  const { t } = useTranslation()
  const max = Math.max(1, ...v.week.map((w) => Number(w.km)))
  return (
    <div className="card stack" style={{ gap: 8 }} data-testid="fleet-week">
      <b>{t('fleet.week')}</b>
      <div className="fleet-week">{v.week.map((w) => (
        <div key={w.day} title={`${w.day}: ${km1(Number(w.km))} km`}>
          <span className="num cell-sub">{Number(w.km) ? Math.round(Number(w.km)) : ''}</span>
          <i style={{ height: `${(Number(w.km) / max) * 64}px` }} />
          <span className="cell-sub">{new Date(`${w.day}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short' }).slice(0, 2)}</span>
        </div>))}</div>
    </div>)
}
