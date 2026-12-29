import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { Download, LocateFixed, MapPin, Phone, ShoppingCart, Store, ClipboardCheck } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { must } from '../../shared/api/db'
import { formatPaise } from '../../shared/money'
import { searchShops } from '../../shared/shopSearch.js'
import { Alert, Empty, PageHeader, Sheet, Skeleton } from '../../shared/ui/kit'
import { addDays, todayIST } from './opsData'
import { EXPORT_COLS, TAB_LABEL, exportRow, RESULTS, km, lastText, lostPerMonth, resultMeta, sortShops, tabsOf, type FieldStats, type NbShop, type Sort, type Tab, type VisitResult } from './notBuying'

const TABS: { key: Tab; label: string; hint: string }[] = [
  { key: 'never', label: 'Never ordered', hint: 'In the app, but no bill, order or invoice ever.' },
  { key: 'stopped', label: 'Stopped', hint: 'Bought before, nothing in the last 30 days.' },
  { key: 'dropping', label: 'Dropping', hint: 'Still buying, but under half of their usual month.' },
  { key: 'new', label: 'New shops', hint: 'Added in the last 30 days, or added from the field.' },
]
const PAGE = 40
/** Whole rupees: "₹1,78,142", not "₹1,78,141.84". */
const rs = (paise: number) => formatPaise(Math.round(paise / 100) * 100)
const shortDate = (iso: string) => new Date(iso.length > 10 ? iso : iso + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
const mapUrl = (s: NbShop) => s.lat != null && s.lng != null
  ? `https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lng}`
  : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.name} ${s.area ?? ''} Bhilai`)}`

function getPosition(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((res) => {
    if (!navigator.geolocation) return res(null)
    navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude }), () => res(null), { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 })
  })
}

/** Shops not buying (owner, 29 Dec 2026): for the salesman walking the city and for admin / manager. */
export default function NotBuyingPage() {
  const today = todayIST()
  const navigate = useNavigate()
  const [tab, setTab] = useState<Tab>('never')
  const [q, setQ] = useState('')
  const [area, setArea] = useState('')
  const [sort, setSort] = useState<Sort>('gap')
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null)
  const [geoErr, setGeoErr] = useState<string | null>(null)
  const [shown, setShown] = useState(PAGE)
  const [visitFor, setVisitFor] = useState<NbShop | null>(null)

  const shopsQ = useQuery({ queryKey: ['shops_not_buying'], queryFn: () => must<NbShop[]>(supabase.rpc('shops_not_buying')), staleTime: 2 * 60_000 })
  const statsQ = useQuery({
    queryKey: ['field_stats', today],
    queryFn: () => must<FieldStats>(supabase.rpc('field_stats', { p_from: addDays(today, -6), p_to: today })),
    staleTime: 2 * 60_000,
  })

  const all = useMemo(() => shopsQ.data ?? [], [shopsQ.data])
  const byTab = useMemo(() => {
    const m: Record<Tab, NbShop[]> = { never: [], stopped: [], dropping: [], new: [] }
    for (const s of all) for (const t of tabsOf(s, today)) m[t].push(s)
    return m
  }, [all, today])
  const areas = useMemo(() => {
    const c = new Map<string, number>()
    for (const s of byTab[tab]) if (s.area?.trim()) c.set(s.area.trim(), (c.get(s.area.trim()) ?? 0) + 1)
    return [...c].sort((a, b) => b[1] - a[1])
  }, [byTab, tab])
  const list = useMemo(() => {
    let l = byTab[tab]
    if (area) l = l.filter((s) => s.area?.trim() === area)
    if (q.trim()) {
      const found = new Set(searchShops(l.map((s) => ({ ...s, owner_name: s.owner, locality: s.area })), q).map((s: { id: string }) => s.id))
      l = l.filter((s) => found.has(s.id))
    }
    return sortShops(l, sort, today, me)
  }, [byTab, tab, area, q, sort, today, me])

  const pickSort = async (s: Sort) => {
    setSort(s); setGeoErr(null)
    if (s === 'near') {
      const p = await getPosition()
      if (p) setMe(p)
      else { setGeoErr('Location is off. Allow location for this site to sort by nearest.'); setSort('gap') }
    }
  }
  const st = statsQ.data
  const lost = lostPerMonth(all, today)
  const [exporting, setExporting] = useState(false)
  const [exportErr, setExportErr] = useState<string | null>(null)
  // Excel (owner, 29 Dec 2026): first sheet = the list on screen (tab, area, search and sort as shown), then one sheet per list, then 90 days of visits.
  const exportExcel = async () => {
    setExporting(true); setExportErr(null)
    try {
      const ExcelJS = (await import('exceljs')).default
      const wb = new ExcelJS.Workbook()
      const sheet = (name: string, cols: { header: string; key: string; width: number }[], rows: object[]) => {
        const ws = wb.addWorksheet(name.slice(0, 31))
        ws.columns = cols.map((c) => ({ ...c }))
        const head = ws.getRow(1)
        head.font = { bold: true, color: { argb: 'FFFFFFFF' } }
        head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF15803D' } }
        ws.views = [{ state: 'frozen', ySplit: 1 }]
        ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } }
        ws.addRows(rows)
      }
      const cols = EXPORT_COLS.map((c) => ({ ...c }))
      const label = [TAB_LABEL[tab], area, q.trim() && `"${q.trim()}"`].filter(Boolean).join(' ')
      sheet(`On screen - ${label}`.replace(/[\\/?*[\]:]/g, ' '), cols, list.map((s) => exportRow(s, today)))
      for (const t of TABS) sheet(t.label, cols, sortShops(byTab[t.key], 'gap', today).map((s) => exportRow(s, today)))
      const since = addDays(today, -89)
      const visits = await must<{ at: string; shop_id: string; result: VisitResult; note: string | null; by_user: string; lat: number | null; lng: number | null }[]>(
        supabase.from('shop_visit').select('at, shop_id, result, note, by_user, lat, lng').gte('at', since + 'T00:00:00+05:30').order('at', { ascending: false }).range(0, 4999))
      const people = visits.length ? await must<{ user_id: string; name: string }[]>(supabase.from('profiles').select('user_id, name').in('user_id', [...new Set(visits.map((v) => v.by_user))])) : []
      const who = new Map(people.map((p) => [p.user_id, p.name]))
      const shopBy = new Map(all.map((s) => [s.id, s]))
      sheet('Visits (90 days)', [
        { header: 'When', key: 'at', width: 18 }, { header: 'Shop', key: 'shop', width: 30 }, { header: 'Area', key: 'area', width: 18 },
        { header: 'Result', key: 'result', width: 22 }, { header: 'Note', key: 'note', width: 40 }, { header: 'By', key: 'by', width: 14 }, { header: 'GPS', key: 'gps', width: 22 },
      ], visits.map((v) => ({
        at: new Date(v.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        shop: shopBy.get(v.shop_id)?.name ?? '', area: shopBy.get(v.shop_id)?.area ?? '', result: resultMeta(v.result).label, note: v.note ?? '',
        by: who.get(v.by_user) ?? '', gps: v.lat != null && v.lng != null ? `${v.lat.toFixed(5)},${v.lng.toFixed(5)}` : '',
      })))
      const buf = await wb.xlsx.writeBuffer()
      const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `KD-Foods-shops-not-buying-${today}.xlsx`
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } catch (e) { setExportErr(e instanceof Error ? e.message : 'Export failed') } finally { setExporting(false) }
  }

  return (
    <div className="stack">
      <PageHeader title="Shops not buying" sub="Shops to visit or call: never ordered, stopped, or buying less. Tap a result after each visit."
        actions={<button type="button" data-testid="nb-export" onClick={() => void exportExcel()} disabled={exporting || !all.length}><Download size={18} aria-hidden="true" />{exporting ? 'Exporting…' : 'Export Excel'}</button>} />
      <Alert msg={exportErr ? { kind: 'error', text: exportErr } : null} />

      <div className="card" data-testid="nb-summary" style={{ padding: 12 }}>
        <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
          <Stat label="Never ordered" value={byTab.never.length} />
          <Stat label="Stopped" value={byTab.stopped.length} />
          <Stat label="Dropping" value={byTab.dropping.length} />
          {lost > 0 && <Stat label="Lost per month" value={rs(lost)} tone="warn" />}
          <Stat label="Visits (7 days)" value={st?.visits ?? '–'} />
          <Stat label="Bought after visit" value={st ? `${st.converted}${st.converted_paise ? ' · ' + rs(st.converted_paise) : ''}` : '–'} tone="good" />
          <Stat label="New shops (7 days)" value={st?.new_shops ?? '–'} />
        </div>
        {!!st?.people.length && (
          <div style={{ marginTop: 10, overflowX: 'auto' }} data-testid="nb-people">
            <table className="table" style={{ fontSize: 13 }}>
              <thead><tr><th>7 days</th><th>Visits</th><th>Added</th><th>Orders</th><th>Value</th></tr></thead>
              <tbody>{st.people.map((p) => (
                <tr key={p.name}><td>{p.name}</td><td>{p.visits}</td><td>{p.added}</td><td>{p.orders}</td><td>{rs(p.order_paise)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>

      <div className="segmented" role="tablist" aria-label="Shop lists" style={{ flexWrap: 'wrap' }}>
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" className="btn-sm" aria-selected={tab === t.key} data-testid={`nb-tab-${t.key}`}
            onClick={() => { setTab(t.key); setArea(''); setShown(PAGE) }}>{t.label} ({byTab[t.key].length})</button>
        ))}
      </div>
      <p className="muted" style={{ margin: 0 }}>{TABS.find((t) => t.key === tab)!.hint}</p>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <input type="search" aria-label="Search shops" placeholder="Search name, owner, phone, area" value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE) }} style={{ flex: '2 1 220px', minWidth: 0 }} />
        <select aria-label="Area" value={area} onChange={(e) => { setArea(e.target.value); setShown(PAGE) }} style={{ flex: '1 1 150px', minWidth: 0 }}>
          <option value="">All areas</option>
          {areas.map(([a, c]) => <option key={a} value={a}>{a} ({c})</option>)}
        </select>
        <select aria-label="Sort" value={sort} onChange={(e) => void pickSort(e.target.value as Sort)} style={{ flex: '1 1 150px', minWidth: 0 }}>
          <option value="gap">Longest gap first</option>
          <option value="near">Nearest to me</option>
          <option value="value">Biggest buyer first</option>
          <option value="name">Name A–Z</option>
        </select>
      </div>
      {sort === 'near' && me && <p className="cell-sub" style={{ margin: 0 }}><LocateFixed size={13} aria-hidden="true" /> Sorted by distance from you. Shops without a location are at the end.</p>}
      <Alert msg={geoErr ? { kind: 'warn', text: geoErr } : null} />

      {shopsQ.isLoading ? <Skeleton rows={6} /> : shopsQ.error ? <Alert msg={{ kind: 'error', text: 'Could not load shops. Pull down to refresh.' }} />
        : list.length === 0 ? <Empty icon={<Store />} title="No shops here" /> : (
          <>
            <p className="cell-sub" style={{ margin: 0 }}>{list.length} shops</p>
            <ul className="plain-list stack" style={{ gap: 8 }}>
              {list.slice(0, shown).map((s) => (
                <ShopCard key={s.id} s={s} today={today} me={sort === 'near' ? me : null}
                  onOrder={() => navigate(`/admin/orders?shopId=${s.id}`)} onVisit={() => setVisitFor(s)} />
              ))}
            </ul>
            {list.length > shown && <button type="button" onClick={() => setShown((n) => n + PAGE)}>Show {Math.min(PAGE, list.length - shown)} more</button>}
          </>
        )}

      <Sheet open={!!visitFor} title={visitFor ? `Visit: ${visitFor.name}` : ''} onClose={() => setVisitFor(null)}>
        {visitFor && <VisitForm key={visitFor.id} shop={visitFor} onDone={() => setVisitFor(null)} />}
      </Sheet>
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: 'warn' | 'good' }) {
  return (
    <div style={{ minWidth: 90 }}>
      <div className="cell-sub">{label}</div>
      <div style={{ fontWeight: 700, fontSize: 18, color: tone === 'warn' ? '#b45309' : tone === 'good' ? '#15803d' : undefined }}>{value}</div>
    </div>
  )
}

function ShopCard({ s, today, me, onOrder, onVisit }: { s: NbShop; today: string; me: { lat: number; lng: number } | null; onOrder: () => void; onVisit: () => void }) {
  const dist = me && s.lat != null && s.lng != null ? distKm(me, s) : null
  const v = s.visit
  return (
    <li className="card" data-testid="nb-shop" style={{ padding: 12 }}>
      <div className="row-between" style={{ alignItems: 'flex-start', gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <div className="cell-title" style={{ overflowWrap: 'anywhere' }}>{s.name}</div>
          <div className="cell-sub">{[s.owner, s.area, s.route && !(s.area && s.route.toLowerCase().includes(s.area.trim().toLowerCase())) ? s.route : s.route?.split(' · ')[0]].filter(Boolean).join(' · ')}</div>
        </div>
        {dist != null && <span className="badge" style={{ whiteSpace: 'nowrap' }}>{dist < 1 ? `${Math.round(dist * 1000)} m` : `${dist.toFixed(1)} km`}</span>}
      </div>
      <div style={{ marginTop: 6, fontSize: 13, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ fontWeight: 600, color: s.last ? '#b45309' : '#64748b' }}>{lastText(s, today)}</span>
        {s.usual > 0 && <span className="cell-sub">· usual {rs(s.usual)}/month{s.v30 > 0 ? `, last 30 days ${rs(s.v30)}` : ''}</span>}
        {s.added_by && <span className="cell-sub">· added by {s.added_by} on {shortDate(s.created)}</span>}
      </div>
      {s.top.length > 0 && <div className="cell-sub" style={{ marginTop: 2 }}>Used to buy: {s.top.join(', ')}</div>}
      {v && (
        <div data-testid="nb-last-visit" style={{ marginTop: 6, fontSize: 12.5, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 6, padding: '4px 8px' }}>
          {resultMeta(v.result).emoji} {resultMeta(v.result).label} · {shortDate(v.at)}{v.by ? ` · ${v.by}` : ''}{s.visits > 1 ? ` · ${s.visits} visits` : ''}
          {v.note && <div style={{ color: '#475569' }}>“{v.note}”</div>}
        </div>
      )}
      <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
        {s.phone && <a className="btn-sm" href={`tel:${s.phone}`}><Phone size={14} aria-hidden="true" /> {s.phone}</a>}
        <a className="btn-sm" href={mapUrl(s)} target="_blank" rel="noreferrer"><MapPin size={14} aria-hidden="true" /> Map</a>
        <button type="button" className="btn-sm" onClick={onOrder}><ShoppingCart size={14} aria-hidden="true" /> Order</button>
        <button type="button" className="btn-sm primary" onClick={onVisit} data-testid="nb-visit"><ClipboardCheck size={14} aria-hidden="true" /> Visit result</button>
      </div>
    </li>
  )
}
const distKm = (me: { lat: number; lng: number }, s: NbShop) => km(me, { lat: s.lat!, lng: s.lng! })

function VisitForm({ shop, onDone }: { shop: NbShop; onDone: () => void }) {
  const qc = useQueryClient()
  const [actionId] = useState(() => crypto.randomUUID())
  const [result, setResult] = useState<VisitResult | null>(null)
  const [note, setNote] = useState('')
  const save = useMutation({
    mutationFn: async () => {
      const pos = await getPosition()
      return must(supabase.rpc('shop_visit_add', { p_action_id: actionId, p_shop_id: shop.id, p_result: result, p_note: note || null, p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null }))
    },
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: ['shops_not_buying'] }), qc.invalidateQueries({ queryKey: ['field_stats'] })])
      onDone()
    },
  })
  return (
    <div className="stack" data-testid="nb-visit-form">
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {RESULTS.map((r) => (
          <button key={r.key} type="button" className={result === r.key ? 'btn-sm primary' : 'btn-sm'} aria-pressed={result === r.key} onClick={() => setResult(r.key)}>
            {r.emoji} {r.label}
          </button>
        ))}
      </div>
      <label className="field"><span>Note (what they said, best time, rate asked)</span>
        <textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      {result === 'order' && <p className="cell-sub" style={{ margin: 0 }}>Take the order itself with the Order button on the card.</p>}
      <Alert msg={save.error ? { kind: 'error', text: save.error instanceof Error ? save.error.message : 'Could not save' } : null} />
      <div className="row" style={{ gap: 8 }}>
        <button type="button" onClick={onDone}>Cancel</button>
        <button type="button" className="primary" disabled={!result || save.isPending} onClick={() => save.mutate()} data-testid="nb-visit-save">
          {save.isPending ? 'Saving…' : 'Save visit'}
        </button>
      </div>
    </div>
  )
}
