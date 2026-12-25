import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, FileUp, Link2, Plus, ScanLine, Store, Trash2, X, ZoomIn } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { must, mustAll } from '../../shared/api/db'
import { formatPaise } from '../../shared/money'
import { errorMessage } from '../../shared/ui/errors'
import { DateField } from '../../shared/ui/DateField'
import { useConfirm } from '../../shared/ui/confirm'
import { Alert, Empty, PageHeader, Sheet, Skeleton, type Msg } from '../../shared/ui/kit'
import { checkSlip, confidence, dayPay, lineSum, matchBills, paySplit, nameScore, num, rateFlags, readPage, usualRates, type ReaderInfo, type ScanBill, type ScanFlag, type ScanSlip } from '../../shared/parchiScan.js'
import { checkRate, priceFlags, type PriceRow } from '../../shared/parchiPrice.js'
import { POOL_ID, POOL_LABEL, aliasKey, piecesMode, type UnitInfo, autoVariant, billArgs, expandPool, poolMembers, buildPrefill, fromBill, learnItems, restAction, truckShort, uuidFromHex, type AppBill } from './scanLink'
import { ChequeFields } from './ChequeFields'
import { CHEQUE_KEYS, chequeProblem, emptyCheque, type ChequeDraft } from './cheque'
import { useTripDetail } from './trips'
import { applyRoute, visits, windowOf, type RoutePoint, type Visit } from './scanRoute'
import { refreshMoney } from './money'
import { CounterSaleForm, type SalePrefill } from './CounterSaleForm'
import { clearScanDraft, loadScanDraft, saveScanDraft } from './scanDraft'
import { NewShopForm } from './NewShopForm'
import { filesToPages, sha256 } from './scanFile'
import { qtyText } from '../../shared/cases'
import { shopRank } from '../../shared/shopSearch.js'
import { todayIST } from './opsData'
import type { CounterBill } from './CounterSaleForm'

// Scan parchis (owner, 21 Dec 2026): the manager uploads the day's bill-book PDF instead of sending it to the WhatsApp group. Each page is read twice by AI
// (api/scan-parchi.js), every number is checked (src/shared/parchiScan.js), the manager fixes what is wrong, and the result is compared with the bills already
// entered in the app. Saving only RECORDS the scan and sends a Telegram summary; it never creates a bill and never touches stock, khata or money.

/** okPrice: line numbers whose rate the manager confirmed as written (so the price check does not ask again). */
type Slip = ScanSlip & { key: string; page: number; shopId: string | null; reviewed: boolean; edited: boolean; removed: boolean; okPrice: number[]; entered?: string; paper?: string
  /** cheque details of a cheque parchi (filled on this page; Save makes the cheque bill with them) */
  cheque?: ChequeDraft
  /** the bill Save made from this parchi (kept, so saving again after a failure never makes it twice) */
  made?: { id: string; number: string; total_paise: number }
  /** the manager picked or typed the shop himself (the route pass never changes it) / the shop was found from the truck's GPS route */
  manualShop?: boolean; routeHit?: boolean }
interface PageRead { n: number; image: string; state: 'wait' | 'reading' | 'done' | 'failed'; note?: string; readers?: ReaderInfo[]; unreadable: string[] }
interface ShopRow { id: string; name: string; owner_name: string | null; locality: string | null; code: string | null; phone: string | null; lat: number | null; lng: number | null }
interface SavedBatch { id: string; day: string; file_name: string; slips: number; total_paise: number; matched: number; differ: number; missing: number; extra: number; edited: number; created_at: string; file_hash: string; pages: number; vehicle: string | null }

const hm = (t: string) => new Date(t).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
const rup = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n))
const paise = (n: number | null) => (n === null ? null : Math.round(n * 100))

async function post(reader: 'a' | 'b', image: string) {
  const { data } = await supabase.auth.getSession()
  const r = await fetch('/api/scan-parchi', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: JSON.stringify({ image: image.split(',')[1], reader }), signal: AbortSignal.timeout(80_000) })   // a stuck call becomes a retry, never a frozen page
  return { status: r.status, json: await r.json().catch(() => ({})) }
}

/** A number box that keeps what is typed and only turns it into a number when you leave it. */
function NumBox({ value, onCommit, label, wide }: { value: number | null; onCommit: (n: number | null) => void; label: string; wide?: boolean }) {
  const [txt, setTxt] = useState<string | null>(null)
  return <input inputMode="decimal" aria-label={label} style={{ width: wide ? 96 : 72, textAlign: 'right' }} value={txt ?? rup(value)}
    onChange={(e) => { setTxt(e.target.value); onCommit(num(e.target.value)) }}   // the totals above follow every keystroke
    onBlur={() => setTxt(null)} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
}

/** "21/12/26" or "21-12-2026" -> 2026-12-21, else null. */
const dmyToIso = (t: string) => {
  const m = t.trim().match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2}|\d{4})$/)
  if (!m) return null
  const y = m[3].length === 2 ? `20${m[3]}` : m[3], mo = Number(m[2]), d = Number(m[1])
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null
}
/** A date box that keeps what is typed and turns it into a date when you leave it. */
function DateBox({ value, onCommit }: { value: string | null; onCommit: (d: string | null) => void }) {
  const [txt, setTxt] = useState<string | null>(null)
  const shown = value ? `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(2, 4)}` : ''
  return <input inputMode="numeric" aria-label="Date on the parchi" value={txt ?? shown} placeholder="dd/mm/yy" onChange={(e) => setTxt(e.target.value)}
    onBlur={() => { if (txt !== null) { onCommit(dmyToIso(txt) ?? value); setTxt(null) } }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
}

/** Search box with a real drop-down of the shop list: shows the best matches for what is written on the paper, narrows as you type, tap one to link it. */
/** Search box with a real drop-down of the shop list: the shops the truck stopped near come first (in the parchi's stop window, then the rest of
 *  the day's stops), each with the time, then the rest of the list by name. Narrows as you type; tap one to link it. */
function ShopPick({ shops, labels, valueId, text, paper, onPick, onText, stops }: { shops: ShopRow[]; labels: Map<string, string>; valueId: string | null; text: string; paper: string
  onPick: (id: string) => void; onText: (t: string) => void
  /** shop id -> when the truck was nearest it that day, and whether that is between this parchi's neighbours */
  stops?: Map<string, { at: string; near: boolean }> }) {
  const [q, setQ] = useState<string | null>(null)   // null = showing the linked shop / written name, not searching
  const [open, setOpen] = useState(false)
  const terms = (q ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const rank = (id: string) => { const v = stops?.get(id); return v ? (v.near ? 0 : 1) : 2 }
  const hits = shops
    .map((s) => ({ s, hay: `${s.name} ${s.owner_name ?? ''} ${s.locality ?? ''} ${s.phone ?? ''} ${s.code ?? ''}`.toLowerCase(), n: nameScore(paper || text, s.name), r: rank(s.id), fz: terms.every((t) => `${s.name} ${s.owner_name ?? ''} ${s.locality ?? ''} ${s.phone ?? ''} ${s.code ?? ''}`.toLowerCase().includes(t)) ? 0 : 1 }))
    .filter((x) => x.fz === 0 || shopRank(x.s, q ?? '') >= 0)   // exact matches, and spelling variants (welfare = Walfare) after them
    .sort((a, b) => {
      const inName = (x: ShopRow) => (terms.length ? Number(x.name.toLowerCase().startsWith(terms[0])) * 2 + Number(terms.every((t) => x.name.toLowerCase().includes(t))) : 0)
      return a.fz - b.fz || a.r - b.r || inName(b.s) - inName(a.s) || b.n - a.n || a.s.name.localeCompare(b.s.name)   // shop name before owner / area matches
    })
    .slice(0, 12)
  const pick = (id: string) => { onPick(id); setQ(null); setOpen(false) }
  return (
    <div style={{ position: 'relative' }}>
      <input type="search" role="combobox" aria-expanded={open} aria-label="Shop" placeholder="Search your shops" data-testid="scan-shop" autoComplete="off"
        value={q ?? (valueId ? (labels.get(valueId) ?? '') : text)}
        onFocus={(e) => { setOpen(true); if (valueId) e.target.select() }} onBlur={() => window.setTimeout(() => { setOpen(false); setQ(null) }, 150)}
        onChange={(e) => { setQ(e.target.value); setOpen(true); onText(e.target.value) }}
        onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) { e.preventDefault(); pick(hits[0].s.id) } if (e.key === 'Escape') setOpen(false) }} />
      {open && (
        <ul role="listbox" data-testid="scan-shop-list" className="plain-list" style={{ position: 'absolute', zIndex: 30, left: 0, top: '100%', margin: '2px 0 0', padding: 4, background: 'var(--surface)',
          width: 'min(380px, 86vw)', border: '1px solid var(--line)', borderRadius: 10, boxShadow: '0 6px 20px rgb(0 0 0 / 0.12)', maxHeight: 340, overflowY: 'auto', overflowX: 'hidden' }}>
          {hits.length ? hits.map(({ s, r }, k) => (
            <li key={s.id} role="option" aria-selected={s.id === valueId}>
              {k === 0 && r < 2 && <div className="cell-sub" style={{ padding: '4px 8px', fontWeight: 600 }}>Truck stopped near</div>}
              {k > 0 && r === 2 && hits[k - 1].r < 2 && <div className="cell-sub" style={{ padding: '6px 8px 2px', fontWeight: 600, borderTop: '1px solid var(--line)' }}>Other shops</div>}
              <button type="button" className="btn-sm ghost" data-testid={r < 2 ? 'scan-shop-stop' : undefined}
                style={{ width: '100%', textAlign: 'left', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, whiteSpace: 'normal', height: 'auto', padding: '6px 8px' }}
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(s.id)}>
                <span className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}><b>{s.name}</b>
                  {r < 2 && <span className={`badge ${r === 0 ? 'badge-green' : 'badge-blue'}`}>📍 {hm(stops!.get(s.id)!.at)}</span>}</span>
                {(s.owner_name || s.locality || s.phone) && <span className="cell-sub">{[s.locality, s.owner_name, s.phone].filter(Boolean).join(' · ')}</span>}
              </button></li>))
            : <li className="cell-sub" style={{ padding: 8 }}>No shop matches. Use "Add as new shop" below.</li>}
        </ul>)}
    </div>)
}/** Second pass after the shop-name match (owner, 22 Dec 2026): a parchi whose shop name did not match (misread, blank, or entered under another
 *  name) still matches an unmatched app bill with the same amount. On one truck the parchis and its bills run in the same order, so several bills
 *  with that amount are taken in order; without a vehicle only a single bill with that amount counts. Without this, Save would make the bill twice. */
function byAmount<B extends ScanBill>(slips: { total: number | null }[], pool: B[], c: { rows: { status: 'match' | 'amount' | 'missing' | 'unread'; bill: B | null }[]; extra: B[] }, ordered: boolean) {
  const used = new Set(c.rows.map((r) => r.bill?.id).filter(Boolean) as string[])
  const free = [...pool].filter((b) => !used.has(b.id)).sort((a, b) => a.number.localeCompare(b.number, 'en', { numeric: true }))
  const rows = c.rows.map((r, i) => {
    if (r.status !== 'missing' || slips[i].total === null) return r
    const same = free.filter((b) => !used.has(b.id) && Math.abs(b.total_paise / 100 - slips[i].total!) <= 1)
    if (!same.length || (!ordered && same.length > 1)) return r
    used.add(same[0].id)
    return { status: 'match' as const, bill: same[0] }
  })
  return { rows, extra: pool.filter((b) => !used.has(b.id)) }
}

export default function ScanPage() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [day, setDay] = useState(todayIST())
  const [vehicle, setVehicle] = useState('')   // which vehicle's bill book this PDF is: '' = none (counter)
  const [file, setFile] = useState<{ name: string; hash: string } | null>(null)
  const [pages, setPages] = useState<PageRead[]>([])
  const [slips, setSlips] = useState<Slip[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const [zoom, setZoom] = useState<number | null>(null)
  const [entering, setEntering] = useState<{ key: string; prefill: SalePrefill; planId?: string } | null>(null)
  const [newShopFor, setNewShopFor] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const gen = useRef(0)   // bumped by "Delete this PDF", so a page still being read does not bring the slips back
  // The scan in progress survives leaving the page or a refresh (scanDraft.ts). Nothing is written until the old copy has been read back.
  const [draftReady, setDraftReady] = useState(false)
  useEffect(() => {
    let live = true
    void loadScanDraft<PageRead, Slip>().then((d) => {
      if (!live) return
      if (d) {
        // a page that was still being read when the page was left: it has to be read again
        setPages(d.pages.map((p) => (p.state === 'reading' || p.state === 'wait' ? { ...p, state: 'failed', note: 'Not read yet. Tap Retry or "Read the rest".' } : p)))
        setSlips(d.slips); setFile(d.file); setDay(d.day); setVehicle(d.vehicle)
        const ago = Math.round((Date.now() - d.at) / 60_000)
        setMsg({ kind: 'success', text: `Your unsaved scan is back (${d.slips.filter((s) => !s.removed).length} parchi, last change ${ago < 1 ? 'just now' : `${ago} min ago`}). Carry on, then tap Save scan.` })
      }
      setDraftReady(true)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- bumping the live counter on leave is the point (stale readers check it)
    return () => { live = false; gen.current++ }   // leaving the page stops the reader; the draft keeps what was read
  }, [])
  useEffect(() => {
    if (!draftReady) return
    const id = window.setTimeout(() => { void (file && pages.length ? saveScanDraft({ day, vehicle, file, pages, slips }) : clearScanDraft()) }, 400)
    return () => window.clearTimeout(id)
  }, [draftReady, day, vehicle, file, pages, slips])

  const shopsQ = useQuery({ queryKey: ['scan-shops'], queryFn: () => mustAll<ShopRow>((a, b) => supabase.from('shop').select('id, name, owner_name, locality, code, phone, lat, lng').eq('active', true).order('name').order('id').range(a, b)) })
  const shops = useMemo(() => shopsQ.data ?? [], [shopsQ.data])
  const vehiclesQ = useQuery({ queryKey: ['scan-vehicles'], queryFn: () => must<{ id: string; name: string }[]>(supabase.from('vehicle').select('id, name').eq('active', true).order('name')) })
  /** The chosen vehicle's loading (trip) on the parchis' day: bills entered from this scan go on that trip, so stock comes off that truck. */
  const tripQ = useQuery({ queryKey: ['scan-trip', day, vehicle, !!vehiclesQ.data], enabled: !!vehicle && !!vehiclesQ.data,
    queryFn: async () => {
      const v = (vehiclesQ.data ?? []).find((x) => x.name === vehicle)
      if (!v) return null
      const r = await must<{ id: string; status: string }[]>(supabase.from('route_day_plan').select('id, status').eq('date', day).eq('vehicle_id', v.id))
      return r[0] ?? null
    } })
  const trip = vehicle ? tripQ.data ?? null : null
  const aliasQ = useQuery({ queryKey: ['scan-alias'], queryFn: () => must<{ kind: 'shop' | 'item'; key: string; ref_id: string }[]>(supabase.from('scan_alias').select('kind, key, ref_id')) })
  const alias = useMemo(() => ({ shop: new Map((aliasQ.data ?? []).filter((a) => a.kind === 'shop').map((a) => [a.key, a.ref_id])), item: new Map((aliasQ.data ?? []).filter((a) => a.kind === 'item').map((a) => [a.key, a.ref_id])) }), [aliasQ.data])
  const fresh = useRef<{ shops: ShopRow[]; alias: typeof alias; catalog: PriceRow[] }>({ shops, alias, catalog: [] })
  /** Remembers "this written name = this shop / product" for the next scan (best effort: a failure never blocks the manager). */
  const remember = (kind: 'shop' | 'item', written: string | null | undefined, ref: string) => {
    const key = aliasKey(written)
    if (!key) return
    void supabase.rpc('scan_alias_set', { p_kind: kind, p_key: key, p_ref: ref }).then(() => qc.invalidateQueries({ queryKey: ['scan-alias'] }))
  }
  const labels = useMemo(() => {
    const dup = new Map<string, number>(); for (const s of shops) dup.set(s.name, (dup.get(s.name) ?? 0) + 1)
    return new Map(shops.map((s) => [s.id, `${s.name}${s.locality ? ` · ${s.locality}` : ''}${(dup.get(s.name) ?? 0) > 1 ? ` · #${s.code ?? s.id.slice(0, 4)}` : ''}`]))
  }, [shops])

  const billsQ = useQuery({ queryKey: ['scan-bills', day], queryFn: () => must<CounterBill[] | null>(supabase.rpc('counter_sales', { p_from: day, p_to: day })).then((r) => r ?? []) })
  const bills: ScanBill[] = useMemo(() => (billsQ.data ?? []).filter((b) => !b.voided).map((b) => ({ id: b.id, number: b.number, shop: b.shop, shop_id: b.shop_id, total_paise: b.total_paise })), [billsQ.data])
  const histQ = useQuery({ queryKey: ['scan-history'], queryFn: () => must<SavedBatch[]>(supabase.from('scan_batch').select('*').order('created_at', { ascending: false }).limit(15)) })

  const live = useMemo(() => slips.filter((s) => !s.removed), [slips])
  /** A parchi entered from this page is tied to the bill it became (by bill number), so the saved scan records exactly which bill that is. */
  const cross = useMemo(() => {
    // a vehicle's bill book is compared only with that truck's bills (21 Dec: all 40 bills of the day were compared, so 21 showed "no parchi")
    const pool = trip ? bills.filter((b) => (billsQ.data ?? []).find((x) => x.id === b.id)?.plan_id === trip.id) : bills
    const c = byAmount(live, pool, matchBills(live, pool), !!trip)
    const rows = c.rows.map((r, i) => {
      const m = live[i].made, n = live[i].entered
      const b = n ? bills.find((x) => x.number === n) : undefined
      return b ? { status: 'match' as const, bill: b } : m ? { status: 'match' as const, bill: { id: m.id, number: m.number, shop: '', total_paise: m.total_paise } } : r
    })
    const used = new Set(rows.map((r) => r.bill?.id).filter(Boolean))
    return { rows, extra: bills.filter((b) => !used.has(b.id) && c.extra.some((e) => e.id === b.id)) }
  }, [live, bills, billsQ.data, trip])
  const usual = useMemo(() => usualRates(live), [live])
  /** The reader's flags plus "this rate is not what the item usually costs on these bills". */
  const catQ = useQuery({ queryKey: ['scan-catalog'], queryFn: () => must<PriceRow[]>(supabase.rpc('counter_catalog')), staleTime: 10 * 60_000 })
  const catalog = useMemo(() => catQ.data ?? [], [catQ.data])
  useEffect(() => { fresh.current = { shops, alias, catalog } }, [shops, alias, catalog])   // read by the page reader, which outlives a render
  /** Picks the product of every line that has none (remembered name, the 400 ml pool, one clear price-list match) and drops the reader's "unsure" on a
   *  line whose product is now known, whose qty x rate = amount and whose rate fits the price list (owner, 24 Dec 2026: "clearly written 7up, why again
   *  asking?"). Returns the same object when nothing changes. */
  const settleSlip = (s: Slip): Slip => {
    const { alias, catalog } = fresh.current
    if (!catalog.length) return s
    const cleared = new Set<number>()
    let changed = false
    const items = s.items.map((it, k) => {
      const v = it.variantId || autoVariant(it.item, it.rate, catalog, alias.item) || null
      const adds = it.qty != null && it.rate != null && it.amount != null && Math.abs(it.qty * it.rate - it.amount) <= Math.max(1, it.amount * 0.005)
      const sure = !!v && adds && checkRate(it.item, it.rate, catalog).ok
      const doubt = sure ? false : it.doubt
      if (v === (it.variantId ?? null) && doubt === it.doubt) return it
      changed = true
      if (it.doubt && !doubt) cleared.add(k)
      return { ...it, variantId: v, doubt }
    })
    return changed ? { ...s, items, flags: s.flags.filter((f) => !(f.code === 'line_doubt' && f.line !== undefined && cleared.has(f.line))) } : s
  }
  // a scan that was read before the catalog loaded, or restored from the saved draft, gets its products picked too
  useEffect(() => {
    if (!draftReady || !catalog.length) return
    const id = window.setTimeout(() => setSlips((l) => { const n = l.map(settleSlip); return n.some((x, i) => x !== l[i]) ? n : l }), 0)   // after fresh.current is updated
    return () => window.clearTimeout(id)
  }, [draftReady, catalog, alias])
  // ---- the truck's live route (owner, 22 Dec 2026): where it stopped, in order, helps link the shops ----
  /** The shops the vehicle's GPS came within 60 m of on that day (IST), in the order it reached them. [] = no GPS for it. */
  const loadRoute = async (vName: string, d: string): Promise<Visit[]> => {
    const v = (vehiclesQ.data ?? []).find((x) => x.name === vName)
    if (!v) return []
    const fv = await must<{ imei: string }[]>(supabase.from('fleet_vehicle').select('imei').eq('vehicle_id', v.id))
    if (!fv[0]) return []
    const from = new Date(`${d}T00:00:00+05:30`), to = new Date(from.getTime() + 864e5)
    const pts = await must<RoutePoint[]>(supabase.from('fleet_point').select('at, lat, lng').eq('imei', fv[0].imei).gte('at', from.toISOString()).lt('at', to.toISOString()).order('at').limit(5000))
    return visits(pts, fresh.current.shops)
  }
  const routeQ = useQuery({ queryKey: ['scan-route', vehicle, day], enabled: !!vehicle && !!vehiclesQ.data && shopsQ.isSuccess, queryFn: () => loadRoute(vehicle, day), staleTime: 5 * 60_000 })
  const route = useMemo(() => (vehicle ? routeQ.data ?? [] : []), [vehicle, routeQ.data])
  /** For the shop drop-down of parchi i: every shop the truck stopped near that day, marked "near" when between this parchi's neighbours. */
  const stopsFor = (i: number) => {
    if (!route.length) return undefined
    const others = live.map((x, k) => (k === i ? { ...x, shopId: null } : x))
    const win = new Set(windowOf(others, i, route).map((v) => v.shopId))
    return new Map(route.map((v) => [v.shopId, { at: v.at, near: win.has(v.shopId) }]))
  }
  const slipsRef = useRef<Slip[]>([])
  useEffect(() => { slipsRef.current = slips }, [slips])
  /** Links the parchis the names alone could not, from the truck's stops (applyRoute). Never changes a shop the manager picked. */
  async function routePass(vName = vehicle, d?: string) {
    if (!vName) return
    await new Promise((r) => window.setTimeout(r, 0))   // let the last readings land first
    const days = slipsRef.current.map((s) => s.date).filter((x): x is string => !!x)
    const dd = d ?? [...new Set(days)].sort((a, b) => days.filter((x) => x === b).length - days.filter((x) => x === a).length)[0] ?? day
    const vis = await qc.fetchQuery({ queryKey: ['scan-route', vName, dd], queryFn: () => loadRoute(vName, dd), staleTime: 5 * 60_000 }).catch(() => [] as Visit[])
    if (vis.length) setSlips((l) => applyRoute(l, vis, fresh.current.shops))
  }
  /** Price-list queries first (they tolerate normal discounts); the scan's own "usual rate" only for items the price list cannot place. */
  const priceQ = (s: Slip) => priceFlags(s, catalog, s.okPrice)
  const usualQ = (s: Slip) => rateFlags(s, usual).filter((f) => f.line !== undefined && !s.okPrice.includes(f.line) && !checkRate(s.items[f.line].item, s.items[f.line].rate, catalog).known)
  const flagsOf = (s: Slip): ScanFlag[] => [...s.flags, ...priceQ(s), ...usualQ(s)]
  const conf = (s: Slip) => { const c = confidence(s); return c === 'ok' && (priceQ(s).length || usualQ(s).length) ? 'check' : c }
  /** A date on the paper that is not the chosen day (a misread digit, or an older slip in the pile): the manager must look. */
  const dateOff = (s: Slip) => !!s.date && s.date !== day
  const needCheck = live.filter((s) => (conf(s) !== 'ok' || dateOff(s)) && !s.reviewed).length

  // ---- Save scan = enter the day (owner, 22 Dec 2026) ----
  // A parchi already in the app is corrected to its app bill (entered by hand, so it is right); a parchi with no bill becomes a bill on Save,
  // on the chosen vehicle's loading. Save stays locked until every new one can really be made (shop, products, truck stock, cheque details).
  const today = todayIST()
  const fullBills = useMemo(() => new Map((billsQ.data ?? []).map((b) => [b.id, b as unknown as AppBill])), [billsQ.data])
  const tripD = useTripDetail(trip?.id)
  const truckLeft = useMemo(() => new Map((tripD.data?.items ?? []).map((i) => [i.variant_id, Math.max(0, i.left)])), [tripD.data])
  const labelOf = useMemo(() => new Map(catalog.map((c) => [c.variant_id ?? '', c.label])), [catalog])
  // ---- what can be picked (owner, 24 Dec 2026): with a vehicle only what that truck still has (loaded - came back - delivered - billed), with
  // the cases left; 400 ml of all flavours is one pool. Without a vehicle: the godown's stock. ----
  const pool = useMemo(() => poolMembers(catalog as (PriceRow & { units?: number })[]), [catalog])
  const poolIds = useMemo(() => new Set(pool.map((m) => m.id)), [pool])
  const truckMode = !!trip && !!tripD.data
  const availBase = useMemo(() => (truckMode ? truckLeft : new Map(catalog.flatMap((c) => (c.variant_id && typeof (c as { on_hand?: number }).on_hand === 'number' ? [[c.variant_id, (c as { on_hand?: number }).on_hand!] as [string, number]] : [])))), [truckMode, truckLeft, catalog])
  /** Case price and pieces per case of a product (the 400 ml pool: its first flavour), to tell 6 loose pieces from 6 cases. */
  const unitInfo = (id: string): UnitInfo | null => {
    const c = catalog.find((x) => x.variant_id === (id === POOL_ID ? pool[0]?.id : id)) as (PriceRow & { units?: number }) | undefined
    return c && c.units ? { casePrice: c.trade_paise / 100, units: c.units } : null
  }
  const unitsOfId = (id: string) => unitInfo(id)?.units ?? 1
  const caseWords = { case: t('qty.case'), cases: t('qty.cases'), pcs: t('qty.pcs') }
  const hasRow = (i: { item: string; qty: number | null; rate: number | null; amount: number | null }) => !!((i.item ?? '').trim() || i.qty || i.rate || i.amount)
  /** Cases the OTHER new parchis of this scan already take of a product (the pool counts all 400 ml flavours together). Ones already in the app are already off the truck. */
  const usedByOthers = (id: string, own?: { key: string; k: number }) => {
    let n = 0
    live.forEach((s, i) => { if (!isNew(i)) return; s.items.forEach((it, k) => { if (own && s.key === own.key && k === own.k) return
      const v = it.variantId; if (!v || !it.qty) return
      if (id === POOL_ID ? (v === POOL_ID || poolIds.has(v)) : v === id) n += it.qty }) })
    return n
  }
  const leftOf = (id: string, own?: { key: string; k: number }) => {
    const base = id === POOL_ID ? (pool.length ? pool.reduce((a, m) => a + (availBase.get(m.id) ?? 0), 0) : undefined) : availBase.get(id)
    return base === undefined ? null : Math.round((base - usedByOthers(id, own)) * 100) / 100
  }
  const optionsFor = (s: Slip, k: number) => {
    const own = { key: s.key, k }
    const cur = s.items[k].variantId ?? ''
    const base: { id: string; label: string }[] = truckMode
      ? (tripD.data?.items ?? []).filter((x) => x.loaded > 0 && !poolIds.has(x.variant_id)).map((x) => ({ id: x.variant_id, label: x.label }))
      : catalog.filter((c) => c.variant_id && !poolIds.has(c.variant_id)).map((c) => ({ id: c.variant_id!, label: c.label }))
    const poolOn = pool.length > 0 && (!truckMode || pool.some((m) => availBase.has(m.id)))
    const list = [...(poolOn ? [{ id: POOL_ID, label: POOL_LABEL }] : []), ...base]
    if (cur && !list.some((o) => o.id === cur)) list.push({ id: cur, label: `${labelOf.get(cur) ?? 'Product'} (not on this truck)` })
    return list.map((o) => { const left = leftOf(o.id, own); return { ...o, left, disabled: left !== null && left <= 0 && o.id !== cur } })
  }
  const isNew = (i: number) => !live[i]?.entered && !live[i]?.made && (cross.rows[i]?.status === 'missing' || cross.rows[i]?.status === 'unread')
  /** Per parchi: null = nothing to make (already in the app), { prefill } = ready to become a bill, { problem } = what to fix first. */
  const plans = useMemo(() => {
    const avail = new Map(availBase)
    const out = live.map((s, i): { problem: string } | { prefill: SalePrefill } | null => {
      if (!isNew(i)) return null
      const shop = shops.find((x) => x.id === s.shopId)
      if (!shop) return { problem: 'Link the shop (pick it from the list, or "Add as new shop").' }
      const b = buildPrefill(s, shop, 'pending', day, unitInfo)
      if ('problem' in b) return b
      const low = b.prefill.lines.findIndex((l) => Number(l.rate) < 20)
      if (low >= 0) return { problem: `Line ${low + 1}: rate ₹${b.prefill.lines[low].rate} is too low.` }
      if (b.prefill.mode === 'cheque') { const c = chequeProblem(s.cheque ?? emptyCheque(today), today); if (c) return { problem: `Cheque: ${t(c)}` } }
      if (vehicle && tripQ.isLoading) return { problem: `Looking up ${vehicle}'s loading…` }
      if (trip && tripD.data?.plan.status === 'closed') return { problem: `${vehicle}'s trip of ${dmy(day)} is closed. Reopen it on the Loading page, then Save.` }
      if (vehicle && !trip) return { problem: `${vehicle} has no loading on ${dmy(day)}. Make the loading first, or choose "No vehicle".` }
      // 400 ml of any flavour is one pool: the bill takes the written flavour first, then whichever still has stock
      const ex = expandPool(b.prefill.lines, s.items.filter(hasRow).map((r) => r.item), avail, pool)
      if ('problem' in ex) return { problem: ex.problem }
      return { prefill: { ...b.prefill, lines: ex.lines } }
    })
    if (trip) {
      const ready = out.flatMap((p) => (p && 'prefill' in p ? [p.prefill] : []))
      const short = truckShort(ready, truckLeft)
      if (short.size) out.forEach((p, i) => {
        if (!p || !('prefill' in p)) return
        const v = p.prefill.lines.find((l) => short.has(l.variant_id))
        if (v) out[i] = { problem: `${vehicle} does not have enough ${labelOf.get(v.variant_id) ?? 'stock'}: ${truckLeft.get(v.variant_id) ?? 0} left, these parchis need ${(truckLeft.get(v.variant_id) ?? 0) + short.get(v.variant_id)!}. Fix the loading or the quantity.` }
      })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isNew reads live/cross, listed here
  }, [live, cross, shops, day, today, vehicle, trip, tripQ.isLoading, tripD.data, truckLeft, labelOf, t, availBase, pool])
  const toFix = plans.filter((p) => p && 'problem' in p).length
  const toMake = plans.filter((p) => p && 'prefill' in p) as { prefill: SalePrefill }[]
  const makeTotal = toMake.reduce((a, p) => a + p.prefill.lines.reduce((x, l) => x + l.qty * Number(l.rate), 0) - Number(p.prefill.discount || 0), 0)
  const counts = useMemo(() => ({ match: cross.rows.filter((r) => r.status === 'match').length, amount: cross.rows.filter((r) => r.status === 'amount').length,
    missing: cross.rows.filter((r) => r.status === 'missing' || r.status === 'unread').length }), [cross])
  const total = live.reduce((a, s) => a + (s.total ?? 0), 0)
  const pay = useMemo(() => dayPay(live), [live])

  /** The shop from the list that the written name most likely is: only when clearly the best (so a wrong guess never passes quietly). */
  const guess = (name: string, trustFuzzy = true, written?: string) => {
    const { shops, alias } = fresh.current
    // the written name is exactly one shop's name: that shop, even when other shops look alike, and even over a remembered link to another
    // name (22 Dec: one slip on the list taught "Gupta Paan" = Munna Paan while a shop named Gupta Paan exists)
    const exact = shops.filter((s) => aliasKey(s.name) === aliasKey(name))
    if (exact.length === 1) return exact[0]
    const known = alias.shop.get(aliasKey(name)) ?? (written ? alias.shop.get(aliasKey(written)) : undefined); const hit = known ? shops.find((s) => s.id === known) : null
    // several shops have exactly this name (two "Gupta Paan"): a remembered one of them wins; otherwise leave it for the truck route to decide
    if (exact.length > 1) return hit && exact.some((s) => s.id === hit.id) ? hit : null
    if (hit) return hit
    if (!trustFuzzy) return null
    const sc = shops.map((s) => ({ s, n: Math.max(nameScore(name, s.name), s.owner_name ? nameScore(name, `${s.name} ${s.owner_name}`) : 0) })).sort((a, b) => b.n - a.n)
    return sc[0] && sc[0].n >= 0.8 && (!sc[1] || sc[0].n - sc[1].n >= 0.08) ? sc[0].s : null
  }

  const patch = (key: string, fn: (s: Slip) => Slip) => setSlips((l) => l.map((s) => {
    if (s.key !== key) return s
    const n = fn(s)
    return { ...n, edited: true, flags: checkSlip(n), alt: n.alt }
  }))
  const setItem = (key: string, i: number, p: Partial<Slip['items'][number]>) => patch(key, (s) => ({ ...s, items: s.items.map((x, k) => (k === i ? { ...x, ...p, doubt: false } : x)),
    okPrice: p.rate !== undefined || p.item !== undefined ? s.okPrice.filter((n) => n !== i) : s.okPrice }))   // a changed rate has to be confirmed again
  /** "Use the list price": the rate becomes the price and the amount follows (qty × rate), so the line adds up again. */
  const takeListPrice = (key: string, i: number, rate: number) => patch(key, (s) => {
    const items = s.items.map((x, k) => (k === i ? { ...x, rate, amount: x.qty !== null ? Math.round(x.qty * rate * 100) / 100 : x.amount, doubt: false } : x))
    const before = lineSum(s), after = lineSum({ items })
    // the written total was the sum of the lines, so it moves with the corrected line (a total that was already off is left for the manager)
    const total = s.total !== null && before !== null && after !== null && Math.abs(s.total - before) <= 1 ? after : s.total
    return { ...s, okPrice: s.okPrice.filter((n) => n !== i), items, total }
  })
  const keepRate = (key: string, i: number) => patch(key, (s) => ({ ...s, okPrice: [...new Set([...s.okPrice, i])] }))

  /** Reads the pages two at a time (four AI calls at once is about what the free key allows); one page when retrying. */
  async function readAll(list: PageRead[], only?: number) {
    const todo = list.filter((p) => only === undefined || p.n === only)
    let next = 0, done = 0
    const g = gen.current
    const worker = async () => {
      for (let p = todo[next++]; p && g === gen.current; p = todo[next++]) {
        await readOne(p, list.length, () => ++done, todo.length)
      }
    }
    await Promise.all([worker(), worker()])
    setBusy(null)
  }

  async function readOne(p: PageRead, of: number, tick: () => number, count: number) {
    const g0 = gen.current
    {
      setPages((ps) => ps.map((x) => (x.n === p.n ? { ...x, state: 'reading', note: undefined } : x)))
      setBusy(`Reading page ${p.n} of ${of}…`)
      try {
        const r = await readPage(post, p.image, { onStatus: (m) => { if (g0 === gen.current) setBusy(`Page ${p.n} of ${of}: ${m}`) } })
        if (g0 !== gen.current) return
        const mine: Slip[] = r.slips.map((s, i) => {
          const g = s.shopRoman || s.shop ? guess(s.shopRoman || s.shop, !s.alt?.shop, s.shop) : null   // two readers that disagree on the name = the manager picks
          const items = s.items.map((it) => ({ ...it, variantId: autoVariant(it.item, it.rate, fresh.current.catalog, fresh.current.alias.item) }))
          return settleSlip({ ...s, items, key: `${p.n}-${i}-${Date.now()}`, paper: s.shopRoman ?? '', page: p.n, shopId: g?.id ?? null, shopRoman: g ? g.name : s.shopRoman, reviewed: false, edited: false, removed: false, okPrice: [] })
        })
        setSlips((l) => [...l.filter((x) => x.page !== p.n), ...mine].sort((a, b) => a.page - b.page))
        setPages((ps) => ps.map((x) => (x.n === p.n ? { ...x, state: 'done', readers: r.readers, unreadable: r.unreadable, note: mine.length ? undefined : 'No bill found on this page' } : x)))
      } catch (e) {
        if (g0 !== gen.current) return
        const login = e instanceof Error && e.message === 'LOGIN'
        setPages((ps) => ps.map((x) => (x.n === p.n ? { ...x, state: 'failed', note: login ? 'Login again, then retry' : 'AI is busy right now. Tap Retry.' } : x)))
      }
      setBusy(`Read ${tick()} of ${count} pages…`)
    }
  }

  async function start(files: File[]) {
    if (!files.length) return
    setMsg(null); setSlips([]); setPages([]); setBusy('Preparing pages…')
    try {
      const hashes = await Promise.all(files.map(async (f) => sha256(await f.arrayBuffer())))
      const dup = await supabase.from('scan_batch').select('id, day').eq('file_hash', await sha256(new TextEncoder().encode(hashes.join('|')).buffer as ArrayBuffer)).maybeSingle()
      if (dup.data) { setMsg({ kind: 'warn', text: `This file was already saved on ${dmy(dup.data.day)}.` }); setBusy(null); return }
      const imgs = await filesToPages(files, (n) => setBusy(`Preparing page ${n}…`))
      const list: PageRead[] = imgs.map((image, i) => ({ n: i + 1, image, state: 'wait', unreadable: [] }))
      setFile({ name: files.map((f) => f.name).join(', ').slice(0, 190), hash: await sha256(new TextEncoder().encode(hashes.join('|')).buffer as ArrayBuffer) })
      setPages(list)
      await readAll(list)
      setSlips((l) => {   // the day on the paper decides which bills it is compared with
        const days = l.map((s) => s.date).filter((d): d is string => !!d)
        const top = [...new Set(days)].sort((a, b) => days.filter((x) => x === b).length - days.filter((x) => x === a).length)[0]
        if (top && top !== day) setDay(top)
        return l
      })
      void routePass()   // the truck's GPS route helps link the shops the names alone could not
    } catch (e) { setMsg({ kind: 'error', text: e instanceof Error ? e.message : errorMessage(t, e) }); setBusy(null) }
    finally { if (input.current) input.current.value = '' }
  }

  /** The fixed bill id of a parchi: the same file, page and place always give the same id, so the database refuses a second bill. */
  const actionOf = async (s: Slip) => uuidFromHex(await sha256(new TextEncoder().encode(`${file!.hash}|${s.page}|${Number(s.key.split('-')[1])}`).buffer as ArrayBuffer))

  /** makeBills false = only keep the scan (the new parchis stay unentered, for later); closeTrip also closes the vehicle's trip with those parchis left. */
  async function save(makeBills = true, closeTrip = false) {
    if (!file) return
    if (makeBills && (toFix || needCheck)) return
    const unentered = live.filter((_, i) => isNew(i)).length   // parchis with no bill in the app
    const inApp = live.map((s, i) => (cross.rows[i]?.status === 'match' || cross.rows[i]?.status === 'amount') && !s.entered && !s.made ? fullBills.get(cross.rows[i].bill?.id ?? '') : undefined)
    const nCorrect = live.filter((_, i) => inApp[i] && cross.rows[i].status === 'amount').length
    const nMatch = inApp.filter(Boolean).length - nCorrect
    const openOrders = (tripD.data?.orders ?? []).filter((o) => o.status === 'locked').length
    const leftCases = Math.round((tripD.data?.items ?? []).reduce((a, x) => a + Math.max(0, x.left), 0) * 100) / 100
    if (!(await confirm({ title: closeTrip ? `Save the scan and close ${vehicle}'s trip?` : makeBills ? `Save this scan${vehicle ? ` of ${vehicle}` : ''} (${live.length} parchi)?` : `Save the scan only (${live.length} parchi)?`,
      confirm: closeTrip ? 'Save scan and close the trip' : makeBills ? (toMake.length ? `Save and make ${toMake.length} bills` : 'Save') : 'Save scan only', danger: closeTrip,
      body: makeBills ? [`${dmy(day)}.`, nMatch && `${nMatch} already in the app.`, nCorrect && `${nCorrect} have another amount in the app: the scan takes the app bill (it is right).`,
        toMake.length && `${toMake.length} new bills will be made, ${formatPaise(Math.round(makeTotal * 100))}, ${trip ? `on ${vehicle}'s loading (stock comes off that truck)` : 'as counter bills'}. Stock, khata and money change for them.`,
        cross.extra.length && `${cross.extra.length} app bills have no parchi.`].filter(Boolean).join(' ')
        : [`${dmy(day)}. No bill is made: the scan and its page photos are only stored.`, nMatch && `${nMatch} already in the app.`, nCorrect && `${nCorrect} have another amount in the app: the scan takes the app bill.`,
          unentered && `${unentered} parchis are not in the app and stay unentered.`,
          closeTrip && `${vehicle}'s trip is then closed with ${leftCases} cases sold but without a parchi. The cash of the unentered parchis is not in the trip's cash handover.`,
          closeTrip && openOrders > 0 && `${openOrders} locked orders of this trip are cancelled by closing.`,
          closeTrip && 'To enter those parchis later, reopen the trip on the Loading page first.'].filter(Boolean).join(' ') }))) return
    setSaving(true); setMsg(null)
    let work = live
    try {
      // 1. in the app already: the app bill is right; the scan takes its numbers and learns the written names
      work = work.map((s, i) => {
        const b = inApp[i]
        if (!b) return s
        remember('shop', s.shop, b.shop_id); remember('shop', s.paper, b.shop_id)
        for (const l of learnItems(s, b)) remember('item', l.written, l.variant)
        return { ...fromBill(s, b), shopId: b.shop_id }
      })
      // 2. the page photos (before any bill, so a storage failure changes nothing)
      const folder = `${day}/${file.hash.slice(0, 12)}`
      for (const p of pages) {
        const blob = await (await fetch(p.image)).blob()
        const up = await supabase.storage.from('scans').upload(`${folder}/p${p.n}.jpg`, blob, { contentType: 'image/jpeg', upsert: true })
        if (up.error) throw new Error(`Could not store page ${p.n}: ${up.error.message}`)
      }
      // 3. the new bills, one by one, each with its fixed id (a second Save, or one after a failure, never makes a bill twice)
      for (let i = 0; i < work.length; i++) {
        const plan = plans[i]
        if (!makeBills || !plan || !('prefill' in plan)) continue   // "save the scan only": no bill is made
        const s = work[i]
        setBusy(`Making bill ${toMake.findIndex((p) => p === plan) + 1} of ${toMake.length}…`)
        const action = await actionOf(s)
        const a = billArgs({ ...plan.prefill, action }, { planId: trip?.id, today, cheque: s.cheque })
        const { data, error } = await supabase.rpc(a.rpc, a.args)
        if (error) throw new Error(`Page ${s.page} (${s.shopRoman || s.shop}): the bill could not be made: ${errorMessage(t, error)}. Bills already made are kept; fix it and tap Save again.`)
        const r = data as { id: string; number: string }
        if (a.upiRestPaise > 0) {
          const u = await supabase.rpc('record_payment_into', { p_action_id: restAction(action), p_shop_id: s.shopId, p_mode: 'upi', p_amount_paise: a.upiRestPaise, p_note: `Bill ${r.number}: online part` })
          if (u.error) throw new Error(`Bill ${r.number} was made, but its online part was not recorded: ${errorMessage(t, u.error)}. Tap Save again.`)
        }
        const lines = (a.args.p_lines as { qty: number; price_paise: number }[])
        const made = { id: r.id, number: r.number, total_paise: lines.reduce((x, l) => x + Math.round(l.qty * l.price_paise), 0) - Number(a.args.p_discount ?? 0) }
        work = work.map((x, k) => (k === i ? { ...x, made } : x))
        setSlips((l) => l.map((x) => (x.key === s.key ? { ...x, made } : x)))   // kept in the draft too
        for (const k of ['counter-sales', 'stock', 'trip-detail', 'trip-board', 'khata', ...CHEQUE_KEYS]) void qc.invalidateQueries({ queryKey: [k] })
      }
      setBusy(null); refreshMoney(qc)
      // 3b. the scan only replaces entering the parchis (owner, 22 Dec 2026: "scan should just replace parchi, nothing else"):
      // Came back stays the manager's own count on the Loading page. Only a line for the summary about what is still open on the truck.
      let tripNote: string | null = null
      if (trip) {
        const d = await must<{ plan: { unloaded_at: string | null }; items: { left: number }[] }>(supabase.rpc('trip_detail', { p_plan: trip.id }))
        const left = Math.round(d.items.reduce((a, x) => a + Math.max(0, x.left), 0) * 100) / 100
        tripNote = !d.plan.unloaded_at ? `${vehicle}: Came back abhi count nahi hua, Loading page par karo` : left > 0 ? `${vehicle}: ${left} case bik gaye par parchi nahi mili, Loading page par check karo` : `${vehicle}: har case ka bill ya wapsi hai`
        for (const k of ['trip-detail', 'trip-board']) void qc.invalidateQueries({ queryKey: [k] })
      }
      // 4. the scan record + Telegram
      const outcome = (s: Slip, i: number) => (s.made || s.entered ? 'made' : inApp[i] ? (cross.rows[i].status === 'amount' ? 'corrected' : 'matched') : null)
      const row = (s: Slip, i: number) => {
        const b = s.made ? { id: s.made.id, number: s.made.number, total_paise: s.made.total_paise } : cross.rows[i]?.bill ?? null
        return { status: b ? 'match' : cross.rows[i]?.status ?? 'missing', bill: b }
      }
      const res = await must<{ id: string; repeat: boolean }>(supabase.rpc('scan_save', {
        p_day: day, p_file_name: file.name, p_file_hash: file.hash, p_pages: pages.length, p_vehicle: vehicle || null, p_extra: cross.extra.map((b) => ({ id: b.id, number: b.number, shop: b.shop, total_paise: b.total_paise })),
        p_slips: work.map((s, i) => { const r = row(s, i); return { page: s.page, bill_no: s.billNo, date: s.date ?? day, shop: s.shop, shop_roman: s.shopRoman, shop_id: s.shopId, total_paise: paise(s.total ?? (s.made ? s.made.total_paise / 100 : null)),
          paid_paise: paise(s.paidAmount), balance_paise: paise(s.balance), lines: s.items, status: r.status, bill_id: r.bill?.id ?? null, bill_number: r.bill?.number ?? null, outcome: outcome(s, i),
          bill_total_paise: r.bill?.total_paise ?? null, ...(() => { const p = paySplit(s); return { pay_mode: p.mode, cash_paise: paise(p.cash), online_paise: paise(p.online), credit_paise: paise(p.credit), cheque_paise: paise(p.cheque) } })(), edited: s.edited, reviewed: s.reviewed || conf(s) === 'ok', flags: flagsOf(s) } }) }))
      if (res.repeat) setMsg({ kind: 'warn', text: 'This file was already saved. Nothing changed.' })
      else {
        // optional: close the trip with these parchis left (the Close step's own rule: Came back counted first, a reason when cases are short)
        let closeErr: string | null = null, closeNote = ''
        if (closeTrip && trip) {
          const c = await supabase.rpc('trip_close', { p_plan: trip.id, p_reason: `Parchis not entered: scan of ${dmy(day)} kept, ${unentered} parchis left to enter` })
          if (c.error) closeErr = errorMessage(t, c.error); else closeNote = `${vehicle}: trip band hua, ${unentered} parchi baki (scan mein rakhe)`
          for (const k of ['trip-detail', 'trip-board', 'trip-history']) void qc.invalidateQueries({ queryKey: [k] })
        }
        const note = [tripNote, closeNote].filter(Boolean).join(' · ')
        if (note) await supabase.rpc('scan_note', { p_id: res.id, p_note: note })   // one line for the Telegram summary; best effort
        const { data } = await supabase.auth.getSession()
        const n = await fetch('/api/scan-parchi', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` }, body: JSON.stringify({ notify: res.id }) })
          .then((r) => r.json()).catch(() => null)
        setMsg(closeErr ? { kind: 'warn', text: `The scan is saved, but the trip could not be closed: ${closeErr}` } : { kind: 'success', text: `Saved.${note ? ' ' + note + '.' : ''} ${n?.sent ? 'Summary sent to the Telegram group.' : 'Telegram summary could not be sent.'}` })
        setSlips([]); setPages([]); setFile(null); void clearScanDraft()
        void qc.invalidateQueries({ queryKey: ['scan-history'] })
      }
    } catch (e) { setMsg({ kind: 'error', text: e instanceof Error && !/^[A-Z_]+$/.test(e.message) ? e.message : errorMessage(t, e) }) }
    finally { setSaving(false); setBusy(null) }
  }

  /** Throws away an upload that is not saved yet (pages, readings, edits). Nothing was stored, so there is nothing else to clean. */
  async function discard() {
    if (!(await confirm({ title: 'Delete this PDF?', confirm: 'Delete', danger: true, body: `The ${pages.length} pages and everything read from them are thrown away. Nothing was saved yet. You can upload the file again.` }))) return
    gen.current++
    setSlips([]); setPages([]); setFile(null); setBusy(null); setMsg(null); setEntering(null); void clearScanDraft()
    if (input.current) input.current.value = ''
  }

  /** Deletes a saved scan and its page photos. Bills that were entered from it are real bills and stay. */
  async function removeSaved(h: SavedBatch) {
    if (!(await confirm({ title: `Delete the scan of ${dmy(h.day)}?`, confirm: 'Delete', danger: true,
      body: `${h.slips} parchi · ${formatPaise(h.total_paise)}. The scan record and its page photos are deleted. Bills already entered from it stay.` }))) return
    try {
      const r = await must<{ day: string; file_hash: string; pages: number }>(supabase.rpc('scan_delete', { p_id: h.id }))
      const folder = `${r.day}/${r.file_hash.slice(0, 12)}`
      await supabase.storage.from('scans').remove(Array.from({ length: r.pages }, (_, n) => `${folder}/p${n + 1}.jpg`))
      setMsg({ kind: 'success', text: 'Scan deleted.' })
      void qc.invalidateQueries({ queryKey: ['scan-history'] })
    } catch (e) { setMsg({ kind: 'error', text: errorMessage(t, e) }) }
  }

  /** Picks the shop for a parchi (typed or from the list) and remembers the written name for the next scan. */
  const linkShop = (s: Slip, id: string) => {
    const hit = shops.find((x) => x.id === id)
    if (!hit) return
    patch(s.key, (x) => ({ ...x, shopId: hit.id, shopRoman: hit.name, manualShop: true, routeHit: false }))
    remember('shop', s.shop, hit.id); remember('shop', s.paper, hit.id)
  }
  const pickProduct = (s: Slip, k: number, id: string) => {
    setItem(s.key, k, { variantId: id || null })
    if (id && id !== POOL_ID) remember('item', s.items[k].item, id)   // 400 ml is always the pool: nothing to remember
  }

  /** Opens the normal bill form filled in from the parchi. The manager checks it and taps its own Save, so every check of a normal bill applies. */
  async function enter(s: Slip, i: number) {
    const shop = shops.find((x) => x.id === s.shopId)
    if (!shop || !file) { setMsg({ kind: 'warn', text: 'Link the shop first.' }); return }
    const r = cross.rows[i]
    if (r?.status === 'amount' && !(await confirm({ title: 'This shop already has a bill', confirm: 'Enter another bill',
      body: `The app has bill ${r.bill?.number} for ${formatPaise(r.bill?.total_paise ?? 0)} on this day. Enter this parchi as one more bill only if it is a different sale.` }))) return
    const idx = Number(s.key.split('-')[1])
    const action = uuidFromHex(await sha256(new TextEncoder().encode(`${file.hash}|${s.page}|${idx}`).buffer as ArrayBuffer))
    const b0 = buildPrefill(s, shop, action, day, unitInfo)
    if ('problem' in b0) { setMsg({ kind: 'warn', text: b0.problem }); return }
    const ex = expandPool(b0.prefill.lines, s.items.filter(hasRow).map((r) => r.item), new Map(availBase), pool)
    if ('problem' in ex) { setMsg({ kind: 'warn', text: ex.problem }); return }
    const b = { prefill: { ...b0.prefill, lines: ex.lines } }
    // a vehicle is chosen: the bill goes on that vehicle's loading for the day (stock comes off that truck, like a bill made on the Loading page)
    if (vehicle && tripQ.isLoading) { setMsg({ kind: 'warn', text: 'Still looking up the loading of this vehicle. Try again in a second.' }); return }
    if (vehicle && !trip) { setMsg({ kind: 'warn', text: `${vehicle} has no loading on ${dmy(day)}. Make the loading first, or choose "No vehicle" to enter it as a counter bill.` }); return }
    if (trip?.status === 'closed' && !(await confirm({ title: `${vehicle}'s trip of ${dmy(day)} is closed`, confirm: 'Try anyway',
      body: 'Bills usually cannot be added to a closed trip. If saving fails, reopen the trip on the Loading page.' }))) return
    setMsg(null); setEntering({ key: s.key, prefill: b.prefill, planId: trip?.id })
  }

  const chip = (s: Slip, i: number) => {
    const r = cross.rows[i]; const c = conf(s)
    return (<>
      {s.reviewed || (c === 'ok' && !dateOff(s)) ? <span className="badge badge-green">{s.reviewed ? 'Checked' : 'Looks right'}</span> : <span className={`badge ${c === 'bad' ? 'badge-red' : 'badge-amber'}`}>{c === 'bad' ? 'Needs fixing' : 'Please check'}</span>}
      {dateOff(s) && <span className="badge badge-amber">Date on paper: {dmy(s.date!)}</span>}
      {r?.status === 'match' && <span className="badge badge-green">Matches bill {r.bill?.number}</span>}
      {r?.status === 'amount' && <span className="badge badge-amber" data-testid="scan-corrected">App bill {r.bill?.number} is {formatPaise(r.bill?.total_paise ?? 0)}: Save takes the app bill</span>}
      {s.made && <span className="badge badge-green" data-testid="scan-made">Bill {s.made.number} made</span>}
      {r?.status === 'missing' && <span className="badge badge-red">No bill in app</span>}
      {r?.status === 'unread' && <span className="badge badge-amber">Total not read</span>}
    </>)
  }

  return (
    <section className="stack-lg">
      <PageHeader title="Scan parchis" sub="Upload the day's bill-book PDF (or photos). AI reads every page and you check it. On Save, parchis already in the app take the app bill's numbers, and the rest become bills (on the chosen vehicle's loading)." />
      <Alert msg={msg} />
      <div className="card row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <label className="field" style={{ width: 160 }}><span>Vehicle</span>
            <select value={vehicle} onChange={(e) => { setVehicle(e.target.value); void routePass(e.target.value) }} data-testid="scan-vehicle">
              <option value="">No vehicle</option>{(vehiclesQ.data ?? []).map((v) => <option key={v.name} value={v.name}>{v.name}</option>)}</select></label>
          <label className="field" style={{ width: 180 }}><span>Day of the parchis</span><DateField value={day} onChange={(d) => { setDay(d); void routePass(vehicle, d) }} max={todayIST()} id="scan-day" testId="scan-day" /></label>
        </div>
        <label className="button primary" aria-disabled={!!busy}>
          <FileUp size={16} aria-hidden="true" />{busy ? 'Working…' : 'Choose PDF or photos'}
          <input ref={input} type="file" accept="application/pdf,image/*" multiple disabled={!!busy || saving} style={{ display: 'none' }} data-testid="scan-file"
            onChange={(e) => void start([...(e.target.files ?? [])])} />
        </label>
      </div>
      {busy && <div className="card" role="status"><ScanLine size={16} aria-hidden="true" /> {busy}</div>}

      {pages.length > 0 && (
        <div className="row-between scan-bar" style={{ gap: 10, flexWrap: 'wrap' }} data-testid="scan-bar">
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <span className="badge badge-blue">{live.length} parchi · ₹{total.toLocaleString('en-IN')}</span>
            <span className="badge badge-green">{counts.match} match</span>
            {counts.amount > 0 && <span className="badge badge-red">{counts.amount} amount differs</span>}
            {counts.missing > 0 && <span className="badge badge-red">{counts.missing} no bill in app</span>}
            {cross.extra.length > 0 && <span className="badge badge-amber">{cross.extra.length} app bills with no parchi</span>}
            {needCheck > 0 && <span className="badge badge-amber">{needCheck} to check</span>}
          </div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn-sm" onClick={() => setSlips((l) => l.map((s) => (conf(s) === 'ok' && !dateOff(s) ? { ...s, reviewed: true } : s)))}>Mark clean ones checked</button>
            <button type="button" className="primary" disabled={!!busy || saving || !live.length || needCheck > 0 || toFix > 0 || !file} onClick={() => void save()} data-testid="scan-save">
              <Check size={16} aria-hidden="true" />{saving ? 'Saving…' : needCheck ? `Check ${needCheck} more` : toFix ? `Fix ${toFix} parchi` : toMake.length ? `Save scan + make ${toMake.length} bills` : 'Save scan'}</button>
            <button type="button" className="danger" disabled={saving} onClick={() => void discard()} data-testid="scan-discard"><Trash2 size={16} aria-hidden="true" /> Delete this PDF</button>
          </div>
          {live.length > 0 && <div className="row" style={{ gap: 14, flexWrap: 'wrap', flexBasis: '100%', fontSize: '0.9rem' }} data-testid="scan-pay" title="A bill with nothing written about payment counts as cash. Change How paid on a bill if that is wrong.">
            <span>Cash <b data-testid="scan-cash">₹{pay.cash.toLocaleString('en-IN')}</b> <span className="cell-sub">({pay.bills.cash})</span></span>
            <span>Online <b data-testid="scan-online">₹{pay.online.toLocaleString('en-IN')}</b> <span className="cell-sub">({pay.bills.online})</span></span>
            {pay.cheque > 0 && <span>Cheque <b data-testid="scan-cheque">₹{pay.cheque.toLocaleString('en-IN')}</b> <span className="cell-sub">({pay.bills.cheque})</span></span>}
            <span>Baki <b data-testid="scan-credit">₹{pay.credit.toLocaleString('en-IN')}</b> <span className="cell-sub">({pay.bills.credit})</span></span>
            <span>All <b>₹{total.toLocaleString('en-IN')}</b></span>
          </div>}
          {live.length > 0 && (() => {
            // owner, 24 Dec 2026: "an option not to enter the parchis, and close the trip, only the parchis left": the scan is kept, no bill is made
            const canClose = !!trip && !!tripD.data && !!tripD.data.plan.unloaded_at && (tripD.data.plan.status === 'out' || tripD.data.plan.status === 'loaded')
            const why = !trip ? '' : !tripD.data ? `Loading ${vehicle}'s trip…` : tripD.data.plan.status === 'closed' ? `${vehicle}'s trip is already closed` : !tripD.data.plan.unloaded_at ? `Count ${vehicle}'s Came back first (Loading page)` : ''
            return (
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', flexBasis: '100%', alignItems: 'center' }}>
                <button type="button" className="btn-sm" disabled={!!busy || saving || !file} onClick={() => void save(false, false)} data-testid="scan-save-only">Don't enter the parchis: save the scan only</button>
                {trip && <button type="button" className="btn-sm danger" disabled={!!busy || saving || !file || !canClose} onClick={() => void save(false, true)} data-testid="scan-save-close" title={why}>Save scan only and close the trip</button>}
                {trip && why && <span className="cell-sub" data-testid="scan-close-why">{why}</span>}
              </div>)
          })()}
        </div>)}



      {pages.filter((p) => p.state === 'failed').length > 1 && (
        <button type="button" className="btn-sm primary" style={{ alignSelf: 'flex-start' }} disabled={!!busy} data-testid="scan-read-rest"
          onClick={() => void readAll(pages.filter((p) => p.state === 'failed'))}>Read the rest ({pages.filter((p) => p.state === 'failed').length} pages)</button>)}
      {pages.filter((p) => p.state === 'failed').map((p) => (
        <div key={p.n} className="alert alert-warn" role="status"><span>Page {p.n}: {p.note}</span>
          <button type="button" className="btn-sm" onClick={() => void readAll(pages, p.n)} disabled={!!busy}>Retry</button></div>))}
      {pages.filter((p) => p.state === 'done' && (p.note || p.unreadable.length)).map((p) => (
        <div key={p.n} className="alert alert-warn" role="status"><span>Page {p.n}: {[p.note, ...p.unreadable].filter(Boolean).join(' · ')}</span></div>))}

      {live.length > 0 && !vehicle && <div className="alert alert-warn" role="status" data-testid="scan-no-vehicle">No vehicle is chosen, so the product lists show the godown's stock. Choose the vehicle at the top to pick only from what it carried.</div>}
      {live.length > 0 && vehicle && !truckMode && <div className="alert alert-warn" role="status" data-testid="scan-no-truck">{tripQ.isLoading || tripD.isLoading ? `Loading ${vehicle}'s stock…` : `${vehicle} has no loading on ${dmy(day)}, so the lists show the godown's stock. Make the loading first, or check the day.`}</div>}
      {vehicle && route.length > 0 && live.length > 0 && (() => {
        // the truck's day, parchi by parchi: when it was near each shop, in the order of the parchis (a time earlier than the parchi before = out of order)
        let last = ''
        const rows = live.map((s) => {
          const at = s.shopId ? route.find((v) => v.shopId === s.shopId)?.at ?? null : null
          const off = !!at && !!last && at < last
          if (at) last = at
          return { s, at, off }
        })
        const found = rows.filter((r) => r.at).length
        return (
          <details className="card" data-testid="scan-route-card">
            <summary style={{ cursor: 'pointer' }}><b>Truck route · {vehicle} · {dmy(day)}</b> <span className="cell-sub">{found} of {live.length} parchis have a stop time</span></summary>
            <div className="stack" style={{ gap: 4, marginTop: 8 }}>{rows.map(({ s, at, off }) => (
              <div key={s.key} className="row-between" style={{ gap: 8 }}>
                <span>Page {s.page} · {s.shopId ? labels.get(s.shopId)?.split(' · ')[0] : (s.shopRoman || s.shop || '(no shop)')}</span>
                <span className={at ? (off ? 'badge badge-amber' : 'badge badge-green') : 'badge'}>{at ? `${hm(at)}${off ? ' · out of order' : ''}` : 'no stop found'}</span>
              </div>))}</div>
          </details>)
      })()}
      {live.map((s, i) => (
        <div key={s.key} className="card stack" style={{ gap: 10 }} data-testid="scan-slip">
          <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}><b>Page {s.page}</b>{chip(s, i)}</div>
            <button type="button" className="icon-btn" title="Show the page" aria-label="Show the page" onClick={() => setZoom(s.page)}><ZoomIn size={16} aria-hidden="true" /></button>
          </div>
          <div className="form-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
            <label className="field"><span>Shop {s.shop && <span className="hint">(paper: {s.shop})</span>}</span>
              <ShopPick shops={shops} labels={labels} valueId={s.shopId} text={s.shopRoman ?? ''} paper={s.shopRoman || s.shop} onPick={(id) => linkShop(s, id)} stops={stopsFor(i)} onText={(t) => patch(s.key, (x) => ({ ...x, shopId: null, shopRoman: t, manualShop: true, routeHit: false }))} />
              {s.shopId ? <span className="badge badge-green" data-testid="scan-linked" style={{ alignSelf: 'flex-start' }}><Link2 size={12} aria-hidden="true" /> {s.routeHit ? 'Linked from the truck route' : 'Linked to a shop in the app'}</span>
                : <span className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}><span className="badge badge-amber" data-testid="scan-unlinked">Not linked: pick from the list</span>
                  <button type="button" className="btn-sm" onClick={() => setNewShopFor(s.key)}><Store size={14} aria-hidden="true" /> Add as new shop</button></span>}
              {(() => {
                if (!route.length) return null
                const sh = shops.find((x) => x.id === s.shopId)
                // a linked shop with a location that the truck never came near that day: probably the wrong shop
                if (sh && sh.lat != null && !route.some((v) => v.shopId === sh.id)) return <span className="badge badge-amber" data-testid="scan-not-on-route" style={{ alignSelf: 'flex-start', whiteSpace: 'normal' }}>{vehicle} did not stop near this shop on {dmy(day)}</span>
                if (s.shopId) { const at = route.find((v) => v.shopId === s.shopId)?.at; return at ? <span className="badge badge-blue" data-testid="scan-truck-time" style={{ alignSelf: 'flex-start' }}>📍 Truck was here at {hm(at)}</span> : null }
                // unlinked: the truck's stops between the parchi before and the one after (only when that narrows it to a few)
                const used = new Set(live.map((x) => x.shopId).filter(Boolean) as string[])
                const stops = windowOf(live, i, route).filter((v) => !used.has(v.shopId))
                if (!stops.length || stops.length > 6) return null
                return <span className="row" style={{ gap: 6, flexWrap: 'wrap' }} data-testid="scan-route-stops"><span className="cell-sub">Truck stopped near:</span>
                  {stops.map((v) => { const x = shops.find((y) => y.id === v.shopId); return x && <button key={v.shopId} type="button" className="btn-sm" onClick={() => linkShop(s, x.id)}>{x.name} · {hm(v.at)}</button> })}</span>
              })()}</label>
            <label className="field"><span>Bill no.</span><input value={s.billNo ?? ''} onChange={(e) => patch(s.key, (x) => ({ ...x, billNo: e.target.value.slice(0, 12) || null }))} /></label>
            <label className="field"><span>Date (dd/mm/yy)</span><DateBox value={s.date} onCommit={(d) => patch(s.key, (x) => ({ ...x, date: d }))} /></label>
            <label className="field"><span>How paid</span>
              <select value={paySplit(s).mode} aria-label="How paid" data-testid="scan-mode" onChange={(e) => patch(s.key, (x) => ({ ...x, payment: e.target.value as NonNullable<Slip['payment']> }))}>
                <option value="cash">Cash</option><option value="online">Online</option><option value="cheque">Cheque</option><option value="mixed">Cash + online</option>
                <option value="credit">Baki / part paid</option></select>
              {paySplit(s).mode === 'mixed' && <span className="hint">Paid ₹ = the cash part, the rest is online</span>}
              {paySplit(s).mode === 'credit' && <span className="hint">Paid ₹ = cash received now, the rest is baki</span>}</label>
            <label className="field"><span>Total ₹</span><NumBox label="Total" wide value={s.total} onCommit={(n) => patch(s.key, (x) => ({ ...x, total: n }))} /></label>
            <label className="field"><span>Paid ₹</span><NumBox label="Paid" wide value={s.paidAmount} onCommit={(n) => patch(s.key, (x) => ({ ...x, paidAmount: n }))} /></label>
            <label className="field"><span>Balance ₹</span><NumBox label="Balance" wide value={s.balance} onCommit={(n) => patch(s.key, (x) => ({ ...x, balance: n }))} /></label>
          </div>
          <div className="table-wrap"><table className="dense" style={{ width: '100%' }}>
            <thead><tr><th scope="col">Item</th><th scope="col" className="num">Qty</th><th scope="col" className="num">Rate</th><th scope="col" className="num">Amount</th><th scope="col" /></tr></thead>
            <tbody>{s.items.map((it, k) => {
              const bad = flagsOf(s).some((f) => f.line === k)
              return (<tr key={k} style={bad ? { background: '#fffbeb' } : undefined}>
                <td><input aria-label="Item" value={it.item} style={{ minWidth: 110 }} onChange={(e) => setItem(s.key, k, { item: e.target.value })} />
                  <select aria-label="Product" data-testid="scan-product" value={it.variantId ?? ''} style={{ marginTop: 4, minWidth: 140, maxWidth: 220 }} onChange={(e) => pickProduct(s, k, e.target.value)}>
                    <option value="">{it.variantId === undefined || it.variantId === null ? (truckMode ? `Pick from ${vehicle}…` : 'Pick the product…') : ''}</option>
                    {optionsFor(s, k).map((o) => <option key={o.id} value={o.id} disabled={o.disabled}>{o.label}{o.left !== null ? ` · ${qtyText(o.left, unitsOfId(o.id), caseWords)} left` : ''}</option>)}</select>
                  {piecesMode(it.qty, it.rate, it.variantId ? unitInfo(it.variantId) : null) && <div className="cell-sub" data-testid="scan-pieces">{it.qty} loose pieces at ₹{it.rate} each</div>}</td>
                <td className="num"><NumBox label="Qty" value={it.qty} onCommit={(n) => setItem(s.key, k, { qty: n })} /></td>
                <td className="num"><NumBox label="Rate" value={it.rate} onCommit={(n) => setItem(s.key, k, { rate: n })} /></td>
                <td className="num"><NumBox label="Amount" wide value={it.amount} onCommit={(n) => setItem(s.key, k, { amount: n })} /></td>
                <td className="actions"><button type="button" className="icon-btn" aria-label="Remove line" onClick={() => patch(s.key, (x) => ({ ...x, items: x.items.filter((_, j) => j !== k), okPrice: x.okPrice.filter((n) => n !== k).map((n) => (n > k ? n - 1 : n)) }))}><Trash2 size={14} aria-hidden="true" /></button></td>
              </tr>)
            })}</tbody></table></div>
          <button type="button" className="btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => patch(s.key, (x) => ({ ...x, items: [...x.items, { item: '', qty: null, unit: null, rate: null, amount: null, doubt: false }] }))}><Plus size={14} aria-hidden="true" /> Add line</button>
          {isNew(i) && paySplit(s).mode === 'cheque' && (
            <div className="stack" style={{ gap: 6 }} data-testid="scan-cheque-fields"><b className="cell-sub">Cheque details (needed to make the bill)</b>
              <ChequeFields value={s.cheque ?? emptyCheque(today)} today={today} shopId={s.shopId} showErrors
                onChange={(c) => setSlips((l) => l.map((x) => (x.key === s.key ? { ...x, cheque: { ...(x.cheque ?? emptyCheque(today)), ...c } } : x)))} /></div>)}
          {plans[i] && 'problem' in plans[i]! && <p className="alert alert-error" role="status" style={{ margin: 0 }} data-testid="scan-fix">To make this bill: {(plans[i] as { problem: string }).problem}</p>}
          {plans[i] && 'prefill' in plans[i]! && <p className="cell-sub" style={{ margin: 0, color: 'var(--ok, #15803d)' }} data-testid="scan-ready">Ready: Save makes this bill{trip ? ` on ${vehicle}'s loading` : ' (counter bill)'}{(() => { const p = plans[i] as { prefill: SalePrefill }; return p.prefill.discount ? `, with ₹${p.prefill.discount} discount (paper total is less than the lines)` : '' })()}.</p>}
          {flagsOf(s).length > 0 && <ul className="cell-sub" style={{ margin: 0, paddingLeft: 18, color: 'var(--warn)' }}>{flagsOf(s).map((f, k) => (
            <li key={k}>{f.msg}
              {f.code === 'sum_mismatch' && f.suggest !== undefined && (
                <span className="row" style={{ gap: 6, marginTop: 4 }}>
                  <button type="button" className="btn-sm" data-testid="scan-use-total" onClick={() => patch(s.key, (x) => ({ ...x, total: f.suggest! }))}>Use ₹{f.suggest} as the total</button>
                </span>)}
              {f.line !== undefined && f.suggest !== undefined && (f.code === 'price_list' || f.code === 'rate_unusual') && (
                <span className="row" style={{ gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                  <button type="button" className="btn-sm" data-testid="scan-use-price" onClick={() => takeListPrice(s.key, f.line!, f.suggest!)}>Use ₹{f.suggest}</button>
                  <button type="button" className="btn-sm" data-testid="scan-keep-price" onClick={() => keepRate(s.key, f.line!)}>Keep ₹{s.items[f.line]?.rate} (I confirm)</button>
                </span>)}
            </li>))}</ul>}
          {s.alt && <p className="cell-sub" style={{ margin: 0 }}>The second reader saw: {[s.alt.shop && `shop ${s.alt.shop}`, s.alt.billNo !== undefined && `bill no ${s.alt.billNo ?? '?'}`, s.alt.total !== undefined && `total ${s.alt.total ?? '?'}`,
            s.alt.lines !== undefined && `${s.alt.lines} lines`, ...Object.entries(s.alt.items ?? {}).map(([k, v]) => `line ${Number(k) + 1}: ${Object.entries(v).map(([a, b]) => `${a} ${b ?? '?'}`).join(', ')}`)].filter(Boolean).join(' · ')}</p>}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className={s.reviewed ? 'btn-sm' : 'btn-sm primary'} onClick={() => setSlips((l) => l.map((x) => (x.key === s.key ? { ...x, reviewed: !x.reviewed } : x)))} data-testid="scan-checked">
              <Check size={14} aria-hidden="true" /> {s.reviewed ? 'Checked (tap to undo)' : 'I checked this'}</button>
            {s.made ? null : s.entered ? <span className="badge badge-green" data-testid="scan-entered">Entered as bill {s.entered}</span>
              : isNew(i) && <button type="button" className="btn-sm primary" data-testid="scan-enter" disabled={!!busy || saving} onClick={() => void enter(s, i)}>Enter as parchi</button>}
            <button type="button" className="btn-sm" onClick={() => setSlips((l) => l.map((x) => (x.key === s.key ? { ...x, removed: true } : x)))}><X size={14} aria-hidden="true" /> Not a parchi / remove</button>
          </div>
        </div>))}

      {pages.length > 0 && cross.extra.length > 0 && (
        <div className="card stack" style={{ gap: 6 }}>
          <b>Bills in the app on {dmy(day)} with no parchi in this scan</b>
          {cross.extra.map((b) => <div key={b.id} className="row-between"><span>{b.number} · {b.shop}</span><b>{formatPaise(b.total_paise)}</b></div>)}
        </div>)}
      {pages.length === 0 && !busy && (billsQ.isLoading || histQ.isLoading ? <Skeleton rows={2} /> : !(histQ.data ?? []).length
        ? <Empty icon={<ScanLine size={24} />} title="No scans yet">Choose the day's PDF above to start.</Empty> : null)}

      {pages.length === 0 && (histQ.data ?? []).length > 0 && (
        <div className="card stack" style={{ gap: 6 }}>
          <b>Earlier scans</b>
          {(histQ.data ?? []).map((h) => (
            <div key={h.id} className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
              <span>{dmy(h.day)}{h.vehicle ? ` · ${h.vehicle}` : ''} · {h.slips} parchi · {formatPaise(h.total_paise)}</span>
              <span className="row" style={{ gap: 6 }}><span className="badge badge-green">{h.matched} match</span>
                {h.differ + h.missing > 0 && <span className="badge badge-red">{h.differ + h.missing} differ</span>}{h.extra > 0 && <span className="badge badge-amber">{h.extra} no parchi</span>}
                <button type="button" className="icon-btn" aria-label={`Delete the scan of ${dmy(h.day)}`} data-testid="scan-del-saved" onClick={() => void removeSaved(h)}><Trash2 size={14} aria-hidden="true" /></button></span>
            </div>))}
        </div>)}

      <Sheet open={!!entering} title="Enter as parchi" onClose={() => setEntering(null)} wide>
        {entering && <CounterSaleForm key={entering.key} prefill={entering.prefill} planId={entering.planId} vehicle={entering.planId ? vehicle : undefined} onDone={(number) => {
          const k = entering.key
          setEntering(null)
          if (number) { setSlips((l) => l.map((x) => (x.key === k ? { ...x, entered: number } : x))); void qc.invalidateQueries({ queryKey: ['scan-bills'] }) }
        }} />}
      </Sheet>
      <Sheet open={newShopFor !== null} title="Add a new shop" onClose={() => setNewShopFor(null)}>
        {newShopFor !== null && (() => {
          const cur = slips.find((x) => x.key === newShopFor)
          return <NewShopForm initialName={cur?.shopRoman || cur?.shop || ''} onCancel={() => setNewShopFor(null)} onDone={(sh) => {
            if (cur) { patch(cur.key, (x) => ({ ...x, shopId: sh.id, shopRoman: sh.name, manualShop: true, routeHit: false })); remember('shop', cur.shop, sh.id); remember('shop', cur.paper, sh.id) }
            setNewShopFor(null); void qc.invalidateQueries({ queryKey: ['scan-shops'] })
          }} />
        })()}
      </Sheet>
      <Sheet open={zoom !== null} title={`Page ${zoom ?? ''}`} onClose={() => setZoom(null)} wide>
        {zoom !== null && pages[zoom - 1] && <img src={pages[zoom - 1].image} alt={`Parchi page ${zoom}`} style={{ width: '100%', height: 'auto', borderRadius: 8 }} />}
      </Sheet>
    </section>
  )
}
