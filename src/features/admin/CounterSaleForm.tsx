import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Plus, Save, Store, Trash2, X } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { must } from '../../shared/api/db'
import { useAuth } from '../../shared/api/auth'
import { formatPaise } from '../../shared/money'
import { errorMessage } from '../../shared/ui/errors'
import { Alert, Skeleton, type Msg } from '../../shared/ui/kit'
import { DateField } from '../../shared/ui/DateField'
import { Stepper } from '../../shared/ui/Stepper'
import { useConfirm } from '../../shared/ui/confirm'
import { useDraft } from '../../shared/ui/draft'
import { joinQty, qtyText, splitQty, wholePieces } from '../../shared/cases'
import { DraftNote } from '../../shared/ui/DraftNote'
import { VoiceSale, type VoiceResult } from './VoiceSale'
import { refreshMoney } from './money'
import { PaidIntoSelect } from './PaidIntoSelect'
import { NewShopForm } from './NewShopForm'
import { useTripDetail } from './trips'
import { CHEQUE_KEYS, chequeProblem, emptyCheque, type ChequeDraft, type PayMode } from './cheque'
import { ChequeFields } from './ChequeFields'

export interface CounterLine { variant_id: string; item: string; qty: number; price_paise: number }
export interface CounterBill {
  id: string; number: string; at: string; shop: string; shop_id: string; locality: string | null; phone: string | null; owner: string | null
  mode: PayMode; total_paise: number; paid_paise?: number; discount_paise?: number; by: string | null; voided: boolean; void_reason: string | null
  margin_paise: number | null; lines: CounterLine[]; plan_id?: string | null; vehicle?: string | null
}
interface CatalogRow { variant_id: string; label: string; trade_paise: number; buy_paise: number | null; floor_paise: number | null; on_hand: number; units?: number }
interface ShopRow { id: string; name: string; phone: string | null; locality: string | null; owner_name: string | null }
interface Line { variant_id: string; qty: number; rate: string }
interface SaleDraft { action: string; shop: ShopRow | null; lines: Line[]; mode: PayMode; cheque?: ChequeDraft; account: string; discount: string; pay?: 'full' | 'part' | 'none'; recv?: string }

const useCounterCatalog = () => useQuery({
  queryKey: ['counter-catalog'],
  queryFn: () => must<CatalogRow[]>(supabase.rpc('counter_catalog')),
})
const useShopPicker = () => useQuery({
  queryKey: ['shop', 'picker'],
  queryFn: () => must<ShopRow[]>(supabase.from('shop').select('id, name, phone, locality, owner_name').eq('active', true).order('name').limit(5000)),
})
const MIN_RATE = 20
// Bill day (IST). The database refuses future days and days more than a year back; a truck bill keeps its trip's day.
const dayIST = (d: Date | string) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
/** The action id of the UPI payment that goes with a cash + online bill: fixed for that bill. */
const restAction = (a: string) => { const h = a.replace(/-/g, ''); const r = h.slice(16) + h.slice(0, 16); return `${r.slice(0, 8)}-${r.slice(8, 12)}-4${r.slice(13, 16)}-a${r.slice(17, 20)}-${r.slice(20, 32)}` }
const shiftDay = (iso: string, n: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

/** New counter sale or edit of an existing one. Saves through counter_sale_save, so stock and checks match Telegram and the sheet. */
/** A new bill opened already filled in (the Scan parchis page): the manager still checks it and taps Save, so every check of a normal bill applies.
 *  `action` is the bill's idempotency key, so entering the same scanned parchi twice can never make two bills. Not kept as a draft. */
export interface SalePrefill { action: string; shop: ShopRow; lines: { variant_id: string; qty: number; rate: string }[]; mode: PayMode; discount?: string; pay?: 'full' | 'part' | 'none'; recv?: string; day?: string
  /** cash + online on one bill: the bill takes the cash part, and the rest is recorded as a UPI payment on the khata right after it saves */
  upiRest?: boolean }

export function CounterSaleForm({ bill, paidInto, onDone, planId: planProp, vehicle: vehicleProp, prefill }: { bill?: CounterBill; paidInto?: string; onDone: (number?: string, day?: string) => void; planId?: string; vehicle?: string; prefill?: SalePrefill }) {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const isAdmin = useAuth().profile?.role === 'admin'
  const catalog = useCounterCatalog()
  // Truck bill: only what is still on that vehicle can be sold; the godown is not touched.
  const planId = planProp ?? bill?.plan_id ?? undefined
  const vehicle = vehicleProp ?? bill?.vehicle ?? undefined
  const trip = useTripDetail(planId)
  const truckLeft = useMemo(() => new Map((trip.data?.items ?? []).map((i) => [i.variant_id, Math.max(0, i.left)])), [trip.data])
  const shops = useShopPicker()
  const [shopQ, setShopQ] = useState('')
  const [itemQ, setItemQ] = useState('')
  // A NEW bill is kept as a draft (shop, items, rates, payment, discount) until it is saved or cancelled: a refresh, a phone call or a
  // dropped network loses nothing. The action id is kept too, so saving twice after a dead tab can never make two bills.
  // Editing an existing bill is not drafted. account '' = the default for the mode (cash box / company bank).
  const draft = useDraft<SaleDraft>(`sale:${planProp ?? 'counter'}`, () => prefill ? ({
    action: prefill.action, shop: prefill.shop, lines: prefill.lines, mode: prefill.mode, account: '', discount: prefill.discount ?? '', pay: prefill.pay ?? 'full', recv: prefill.recv ?? '',
  }) : ({
    action: crypto.randomUUID(),
    shop: bill ? { id: bill.shop_id, name: bill.shop, phone: bill.phone, locality: bill.locality, owner_name: bill.owner ?? null } : null,
    lines: (bill?.lines ?? []).map((l) => ({ variant_id: l.variant_id, qty: l.qty, rate: String(l.price_paise / 100) })),
    mode: bill?.mode ?? 'cash', account: paidInto ?? '', discount: bill?.discount_paise ? String(bill.discount_paise / 100) : '',
    pay: bill?.paid_paise != null && bill.paid_paise < bill.total_paise ? (bill.paid_paise === 0 ? 'none' : 'part') : 'full',
    recv: bill?.paid_paise != null && bill.paid_paise > 0 && bill.paid_paise < bill.total_paise ? String(bill.paid_paise / 100) : '',
  }), { skip: !!bill || !!prefill })
  const { action, shop, lines, mode, account, discount } = draft.value
  const pay = draft.value.pay ?? 'full', recv = draft.value.recv ?? ''
  const upd = <K extends keyof SaleDraft>(k: K) => (v: SaleDraft[K] | ((p: SaleDraft[K]) => SaleDraft[K])) =>
    draft.set((p) => ({ ...p, [k]: typeof v === 'function' ? (v as (x: SaleDraft[K]) => SaleDraft[K])(p[k]) : v }))
  const setShop = upd('shop'), setLines = upd('lines'), setMode = upd('mode'), setAccount = upd('account'), setDiscount = upd('discount')
  const setPay = upd('pay'), setRecv = upd('recv')
  const [today] = useState(() => dayIST(new Date()))
  const [day, setDay] = useState(() => (bill ? dayIST(bill.at) : prefill?.day ?? today))
  const [addingShop, setAddingShop] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)

  const byId = useMemo(() => new Map((catalog.data ?? []).map((c) => [c.variant_id, c])), [catalog.data])
  // Stock free for this bill: warehouse stock plus what this bill already holds.
  const held = useMemo(() => new Map((bill?.lines ?? []).map((l) => [l.variant_id, l.qty])), [bill])
  const free = (id: string) => (planId ? truckLeft.get(id) ?? 0 : byId.get(id)?.on_hand ?? 0) + (held.get(id) ?? 0)

  const sq = shopQ.trim().toLowerCase()
  // Best match first (the old list was A to Z cut at 8, so a name starting with P never showed when many others contained the letters):
  // 0 name starts with it, 1 a word of the name starts with it, 2 name contains it, 3 owner / phone / area contains it. Ties A to Z.
  const rank = (s: ShopRow) => {
    const n = s.name.toLowerCase()
    if (n.startsWith(sq)) return 0
    if (n.split(/[\s.,&()/-]+/).some((w) => w.startsWith(sq))) return 1
    if (n.includes(sq)) return 2
    return 3
  }
  const shopHits = sq.length < 2 ? [] : (shops.data ?? []).filter((s) => `${s.name} ${s.owner_name ?? ''} ${s.phone ?? ''} ${s.locality ?? ''}`.toLowerCase().includes(sq))
    .map((s) => ({ s, r: rank(s) })).sort((a, b) => a.r - b.r || a.s.name.localeCompare(b.s.name, 'en', { sensitivity: 'base', numeric: true })).slice(0, 20).map((x) => x.s)
  const iq = itemQ.trim().toLowerCase()
  const itemHits = (!iq && !planId) ? [] : (catalog.data ?? []).filter((c) => c.label.toLowerCase().includes(iq) && !lines.some((l) => l.variant_id === c.variant_id) && (!planId || free(c.variant_id) > 0))
    .sort((a, b) => Number(b.on_hand > 0) - Number(a.on_hand > 0) || a.label.localeCompare(b.label)).slice(0, planId ? 40 : 8)

  const paise = (r: string) => Math.round(Number(r) * 100)
  const unitsOf = (id: string) => byId.get(id)?.units ?? 1
  const words = { case: t('qty.case'), cases: t('qty.cases'), pcs: t('qty.pcs') }
  // a line's quantity is in cases and may have pieces (0.75 = 18 of 24); it must be a whole number of pieces
  const lineBad = (l: Line) => !(l.qty > 0) || !wholePieces(l.qty, unitsOf(l.variant_id)) || l.qty > 9999 || !(Number(l.rate) >= MIN_RATE) || Number(l.rate) > 100000
  const cases = lines.reduce((a, l) => a + l.qty, 0)
  const subtotal = lines.reduce((a, l) => a + l.qty * (paise(l.rate) || 0), 0)
  const disc = Math.max(0, paise(discount) || 0)
  const discBad = discount.trim() !== '' && (!(Number(discount) >= 0) || disc > subtotal)
  const total = subtotal - (discBad ? 0 : disc)
  const margin = lines.reduce((a, l) => a + l.qty * ((paise(l.rate) || 0) - (byId.get(l.variant_id)?.buy_paise ?? 0)), 0) - (discBad ? 0 : disc)
  const belowFloor = lines.filter((l) => { const f = byId.get(l.variant_id)?.floor_paise; return f != null && paise(l.rate) < f })
  // Payment: full (default), part (some received now, the rest goes to the shop's Khata) or none (all goes to Khata)
  const received = pay === 'full' ? null : pay === 'none' ? 0 : paise(recv) || 0
  const recvBad = pay === 'part' && (!(Number(recv) > 0) || received! >= total)
  const upiRest = prefill?.upiRest && !bill && pay === 'part' && mode === 'cash' && !recvBad ? total - (received ?? 0) : 0
  const minDay = shiftDay(today, -366)
  const dayBad = !planId && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day > today || day < minDay)
  // Cheque (owner, 14 Dec 2026): a NEW bill can be paid by cheque (full or part). An old cheque bill keeps its cheque; the
  // cheque itself is changed on the Cheques page. Cheque details are checked before saving.
  const cheque = draft.value.cheque ?? emptyCheque(today)
  const setCheque = (c: Partial<ChequeDraft>) => draft.set((p) => ({ ...p, cheque: { ...(p.cheque ?? emptyCheque(today)), ...c } }))
  const chequeNew = mode === 'cheque' && !bill && pay !== 'none'
  const chequeBad = chequeNew ? chequeProblem(cheque, today) : null
  const problem = !shop ? t('sales.form.needShop') : dayBad ? t('sales.form.badDay') : !lines.length ? t('sales.form.needItem') : lines.some(lineBad) ? t('sales.form.badLine', { min: MIN_RATE }) : planId && lines.some((l) => l.qty > free(l.variant_id)) ? t('trip.form.overTruck') : discBad ? t('sales.form.badDiscount') : recvBad ? t('sales.form.badReceived') : chequeBad ? t(chequeBad) : null

  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const addItem = (c: CatalogRow) => { setLines((ls) => [...ls, { variant_id: c.variant_id, qty: 1, rate: String(c.trade_paise / 100) }]); setItemQ('') }

  const save = async () => {
    if (problem || !shop) return
    if (belowFloor.length && !(await confirm({ title: t('pricing.belowFloorTitle'), body: t('pricing.belowFloorBody', { n: belowFloor.length }), confirm: t('common.save'), danger: true }))) return
    setBusy(true); setMsg(null)
    const p_lines = lines.map((l) => ({ variant_id: l.variant_id, qty: l.qty, price_paise: paise(l.rate) }))
    // null = keep the date as it is (a new bill for today keeps the current time; a truck bill keeps its trip's day)
    const p_day = planId || (!bill && day === today) ? null : day
    const { data, error } = chequeNew
      ? await supabase.rpc('counter_sale_save_cheque', {
        p_id: null, p_action: action, p_shop: shop.id, p_lines, p_discount: disc, p_plan: planId ?? null, p_day,
        p_amount: received, p_cheque: { no: cheque.no.trim(), bank: cheque.bank.trim(), date: cheque.date, party: cheque.party.trim() || null },
      })
      : await supabase.rpc('counter_sale_save_dated', {
        p_id: bill?.id ?? null, p_action: action, p_shop: shop.id, p_mode: mode, p_account: mode === 'cheque' ? null : account || null, p_discount: disc, p_plan: bill ? null : planId ?? null,
        p_lines, p_day,
        // a bill already paid by cheque: nothing came in cash, its cheque is on the khata
        p_received: mode === 'cheque' ? 0 : received,
      })
    setBusy(false)
    if (error) { setMsg({ kind: 'error', text: errorMessage(t, error) }); return }
    for (const k of ['counter-sales', 'counter-catalog', 'stock', 'stock_move', 'month_stats', 'trip-detail', 'trip-board', ...CHEQUE_KEYS]) void qc.invalidateQueries({ queryKey: [k] })
    refreshMoney(qc)
    const saved = data as { number: string; day?: string }
    // cash + online (Scan parchis): the online rest goes in as a UPI payment. Same action id every time, so a second Save never pays twice.
    if (upiRest > 0 && shop) {
      setBusy(true)
      const r = await supabase.rpc('record_payment_into', { p_action_id: restAction(action), p_shop_id: shop.id, p_mode: 'upi', p_amount_paise: upiRest, p_note: `Bill ${saved.number}: online part` })
      setBusy(false)
      if (r.error) { setMsg({ kind: 'error', text: `Bill ${saved.number} saved, but the online part was not recorded: ${errorMessage(t, r.error)}. Tap Save again.` }); return }
      void qc.invalidateQueries({ queryKey: ['khata'] })
    }
    draft.clear()
    onDone(saved.number, saved.day)
  }

  // Voice / typed note -> prefill. Same item replaces its line; nothing is saved until the user taps Save.
  const applyVoice = (r: VoiceResult) => {
    if (r.shop) setShop(r.shop)
    else if (r.shopHint) { setShop(null); setShopQ(r.shopHint) }
    if (r.lines.length) setLines((ls) => {
      const out = [...ls]
      for (const v of r.lines) {
        if (!byId.has(v.variant_id)) continue
        const line = { variant_id: v.variant_id, qty: v.qty, rate: String(v.price_paise / 100) }
        const i = out.findIndex((l) => l.variant_id === v.variant_id)
        if (i >= 0) out[i] = line; else out.push(line)
      }
      return out
    })
    if (r.mode) setMode(r.mode)
    if (r.account_id) setAccount(r.account_id)
    if (r.discount_paise) setDiscount(String(r.discount_paise / 100))
  }

  if (catalog.isLoading || shops.isLoading || (planId && trip.isLoading)) return <Skeleton rows={4} />
  return (
    <div className="stack-lg">
      <DraftNote show={draft.restored} onFresh={() => { draft.discard({ action: crypto.randomUUID(), shop: null, lines: [], mode: 'cash', account: paidInto ?? '', discount: '', pay: 'full', recv: '', cheque: emptyCheque(today) }); setShopQ(''); setItemQ('') }} />
      {planId && <span className="badge badge-blue" style={{ alignSelf: 'flex-start', fontSize: '0.85rem' }} data-testid="truck-tag">🚚 {t('trip.form.from', { v: vehicle ?? '' })}</span>}
      {!bill && <VoiceSale onResult={applyVoice} />}
      {/* Bill date: today by default; pick an earlier day for an old parchi. Truck bills stay on their trip's day. */}
      {!planId && (
        <div className="stack" style={{ gap: 4 }}>
          <label className="row" style={{ gap: 8, flexWrap: 'wrap' }} htmlFor="cs-day">
            <span className="cell-title">{t('sales.form.day')}</span>
            <DateField id="cs-day" value={day} min={minDay} max={today} invalid={dayBad} style={{ width: 'auto', minWidth: 170 }}
              onChange={setDay} testId="sale-day" />
            {day !== today && !dayBad && <button type="button" className="btn-sm ghost" onClick={() => setDay(today)}>{t('sales.form.today')}</button>}
          </label>
          {day !== today && !dayBad && <span className="badge badge-amber" style={{ alignSelf: 'flex-start' }} data-testid="sale-day-note">
            {t('sales.form.dayNote', { day: new Date(`${day}T00:00:00`).toLocaleDateString(i18n.language === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) })}</span>}
        </div>
      )}
      {/* Shop */}
      <div className="stack">
        <span className="cell-title">{t('sales.form.shop')}</span>
        {shop ? (
          <div className="row-between card" style={{ padding: '10px 12px' }}>
            <span className="row"><Store size={18} aria-hidden="true" /><span><strong>{shop.name}</strong>{shop.owner_name && <span className="muted"> · {shop.owner_name}</span>}
              <span className="cell-sub" style={{ display: 'block' }}>{[shop.locality, shop.phone].filter(Boolean).join(' · ') || '—'}</span></span></span>
            <button type="button" className="btn-sm ghost" onClick={() => { setShop(null); setShopQ('') }} aria-label={t('sales.form.changeShop')}><X size={16} aria-hidden="true" />{t('sales.form.changeShop')}</button>
          </div>
        ) : (
          <>
            <label className="field"><span className="sr-only">{t('sales.form.searchShop')}</span>
              <input type="search" autoFocus value={shopQ} onChange={(e) => setShopQ(e.target.value)} placeholder={t('sales.form.searchShop')} aria-label={t('sales.form.searchShop')} /></label>
            {sq.length >= 2 && (shopHits.length ? (
              <ul className="plain-list stack" style={{ gap: 4 }}>{shopHits.map((s) => (
                <li key={s.id}><button type="button" className="btn-block" style={{ justifyContent: 'flex-start', textAlign: 'left' }} onClick={() => setShop(s)}>
                  <Store size={16} aria-hidden="true" /><span className="grow"><strong>{s.name}</strong>{s.owner_name && <span className="muted"> · {s.owner_name}</span>}
                    <span className="cell-sub" style={{ display: 'block' }}>{[s.locality, s.phone].filter(Boolean).join(' · ')}</span></span></button></li>))}
              </ul>) : <p className="muted">{t('sales.form.noShop')}</p>)}
            {addingShop
              ? <NewShopForm initialName={shopQ.trim()} onCancel={() => setAddingShop(false)} onDone={(s) => { setAddingShop(false); setShop(s); setShopQ('') }} />
              : <button type="button" className="btn-sm" style={{ alignSelf: 'flex-start' }} onClick={() => setAddingShop(true)}><Plus size={16} aria-hidden="true" />{t('newShop.button')}</button>}
          </>
        )}
      </div>

      {/* Items */}
      <div className="stack">
        <span className="cell-title">{t('sales.form.items')}</span>
        {lines.length > 0 && (
          <ul className="plain-list">{lines.map((l, i) => {
            const c = byId.get(l.variant_id)
            const over = l.qty > free(l.variant_id) + 1e-6
            const u = unitsOf(l.variant_id), sp = splitQty(l.qty, u)
            const low = c?.floor_paise != null && paise(l.rate) < c.floor_paise
            const label = c?.label ?? bill?.lines.find((x) => x.variant_id === l.variant_id)?.item ?? ''
            return (
              // Stacked so it fits a phone: name + delete on top, then cases | loose pieces | rate side by side, then amount and warnings.
              <li key={l.variant_id} className="stack" style={{ gap: 8, padding: '12px 0', borderBottom: '1px solid var(--line, #e5e7eb)' }} data-testid="sale-line">
                <div className="row-between" style={{ gap: 8, alignItems: 'flex-start' }}>
                  <div className="cell-title" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{label}</div>
                  <button type="button" className="btn-sm ghost icon-btn" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`${t('sales.form.remove')}: ${label}`}><Trash2 size={16} aria-hidden="true" /></button>
                </div>
                <div className="row" style={{ gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <div className="field" style={{ gap: 2 }}><span className="cell-sub">{t('sales.form.casesLabel')}</span>
                    <Stepper value={sp.c} max={planId ? Math.max(sp.c, Math.floor(free(l.variant_id))) : 9999}
                      onChange={(n) => (n === 0 && sp.p === 0 ? setLines((ls) => ls.filter((_, j) => j !== i)) : setLine(i, { qty: joinQty(n, sp.p, u) }))} showZero={sp.p > 0} label={label} /></div>
                  {u > 1 && (
                    <label className="field" style={{ gap: 2 }} data-testid="pcs-field"><span className="cell-sub">{t('sales.form.pcs', { n: u })}</span>
                      <input type="number" inputMode="numeric" min={0} max={u - 1} step={1} style={{ width: 84 }} value={sp.p || ''} placeholder="0"
                        aria-label={`${t('sales.form.pcs', { n: u })}: ${label}`}
                        onChange={(e) => { const p = Math.max(0, Math.min(u - 1, Math.floor(Number(e.target.value) || 0))); setLine(i, { qty: joinQty(sp.c, p, u) }) }} /></label>)}
                  <label className="field" style={{ gap: 2 }}><span className="cell-sub">{t('sales.form.rate')} ₹</span>
                    <input type="number" inputMode="decimal" min={MIN_RATE} step="0.5" style={{ width: 96 }} value={l.rate}
                      aria-label={`${t('sales.form.rate')}: ${label}`} aria-invalid={!(Number(l.rate) >= MIN_RATE)} onChange={(e) => setLine(i, { rate: e.target.value })} /></label>
                </div>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <span className="cell-sub num">= {formatPaise(Math.round(l.qty * (paise(l.rate) || 0)))}{u > 1 && sp.p > 0 ? ` · ${qtyText(l.qty, u, words)}` : ''}</span>
                  {over && <span className="badge badge-amber">{t(planId ? 'trip.form.onlyLeft' : 'sales.form.overStock', { n: qtyText(Math.max(0, free(l.variant_id)), u, words) })}</span>}
                  {low && <span className="badge badge-red">{t('sales.form.belowFloor', { floor: formatPaise(c!.floor_paise!) })}</span>}
                </div>
              </li>)
          })}</ul>
        )}
        <label className="field"><span className="sr-only">{t('sales.form.addItem')}</span>
          <input type="search" value={itemQ} onChange={(e) => setItemQ(e.target.value)} placeholder={t('sales.form.addItem')} aria-label={t('sales.form.addItem')} /></label>
        {itemHits.length > 0 && (
          <ul className="plain-list stack" style={{ gap: 4 }}>{itemHits.map((c) => (
            <li key={c.variant_id}><button type="button" className="btn-block" style={{ justifyContent: 'flex-start', textAlign: 'left' }} onClick={() => addItem(c)}>
              <Plus size={16} aria-hidden="true" /><span className="grow">{c.label}</span>
              <span className="cell-sub num">{formatPaise(c.trade_paise)} · {planId ? t('trip.form.leftOn', { n: free(c.variant_id) }) : t('sales.form.inStock', { n: c.on_hand })}</span></button></li>))}
          </ul>
        )}
        {iq && !itemHits.length && <p className="muted">{t('common.noMatches')}</p>}
        {planId && !iq && !itemHits.length && <p className="muted">{t('trip.form.truckEmpty')}</p>}
      </div>

      {/* Payment */}
      {bill?.mode === 'cheque' ? (
        <p className="badge badge-blue" style={{ alignSelf: 'flex-start', whiteSpace: 'normal' }} data-testid="cheque-bill-note">{t('cheque.billNote')}</p>
      ) : <>
        <fieldset className="days" data-testid="pay-state"><legend className="cell-title" style={{ marginBottom: 6 }}>{t('sales.form.paidQ')}</legend>
          {(['full', 'part', 'none'] as const).map((p) => <label key={p} className="day-toggle"><input type="radio" name="cs-pay" checked={pay === p} onChange={() => setPay(p)} /><span>{t(`sales.form.pay_${p}`)}</span></label>)}
        </fieldset>
        {pay === 'part' && (
          <label className="field" style={{ maxWidth: 260 }}><span>{mode === 'cheque' ? t('cheque.amount') : t('sales.form.received')}</span>
            <input type="number" inputMode="decimal" min={1} step="1" data-testid="received" value={recv} aria-invalid={recvBad} placeholder="0" onChange={(e) => setRecv(e.target.value)} /></label>)}
        {upiRest > 0 && <p className="badge badge-blue" style={{ alignSelf: 'flex-start', whiteSpace: 'normal' }} data-testid="upi-rest-note">Cash {formatPaise(received ?? 0)} + online {formatPaise(upiRest)}: the online part is recorded as a UPI payment on the khata when you save.</p>}
        {pay !== 'full' && lines.length > 0 && !recvBad && !upiRest && (
          <p className="badge badge-amber" style={{ alignSelf: 'flex-start' }} data-testid="due-note">{t('sales.form.dueNote', { amount: formatPaise(total - (received ?? 0)) })}</p>)}
        {pay !== 'none' && <>
          <fieldset className="days"><legend className="cell-sub" style={{ marginBottom: 6 }}>{t('sales.form.pay')}</legend>
            {(bill ? (['cash', 'upi'] as const) : (['cash', 'upi', 'cheque'] as const)).map((m) => <label key={m} className="day-toggle"><input type="radio" name="cs-mode" checked={mode === m} onChange={() => setMode(m)} data-testid={`mode-${m}`} />
              <span>{m === 'cash' ? t('driver.cash') : m === 'upi' ? 'UPI' : t('cheque.mode')}</span></label>)}
          </fieldset>
          {mode === 'cheque'
            ? <ChequeFields value={cheque} onChange={setCheque} shopId={shop?.id} today={today} showErrors={lines.length > 0} />
            : <PaidIntoSelect value={account} mode={mode} onChange={setAccount} id="cs-paid-into" />}</>}
      </>}

      {lines.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <div className="row-between"><span className="cell-sub">{t('sales.form.itemsTotal')}</span><span className="num">{formatPaise(subtotal)}</span></div>
          <div className="row-between">
            <label htmlFor="cs-discount" className="cell-sub">{t('sales.form.discount')}</label>
            <input id="cs-discount" type="number" inputMode="decimal" min={0} step="1" style={{ width: 120, textAlign: 'right' }} placeholder="0"
              value={discount} aria-invalid={discBad} onChange={(e) => setDiscount(e.target.value)} />
          </div>
        </div>
      )}
      <div className="row-between total-row"><span>{t('shop.casesCount', { count: cases })}</span><strong className="num" data-testid="sale-total">{formatPaise(total)}</strong></div>
      {isAdmin && lines.length > 0 && <p className={`cell-sub num ${margin < 0 ? 'text-warn' : ''}`}>{t('sales.margin')}: {formatPaise(margin)}</p>}
      {problem && (shop || lines.length > 0) && <p className="cell-sub">{problem}</p>}
      <Alert msg={msg} />
      <div className="sheet-foot">
        <button type="button" onClick={() => { draft.clear(); onDone() }}>{t('common.cancel')}</button>
        <button type="button" className="primary" disabled={busy || !!problem} onClick={() => void save()}>
          <Save size={18} aria-hidden="true" />{busy ? t('common.loading') : bill ? t('sales.form.saveChanges') : t('sales.form.saveSale')}</button>
      </div>
    </div>
  )
}
