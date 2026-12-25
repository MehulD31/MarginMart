import { TripScanBook } from './TripScanBook'
import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { DayPicker } from './DayPicker'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Check, History, CheckCheck, ClipboardCheck, PackageCheck, PackageOpen, Pencil, Plus, Printer, Receipt, Truck, Undo2, X } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { must } from '../../shared/api/db'
import { formatPaise } from '../../shared/money'
import { errorMessage } from '../../shared/ui/errors'
import { Alert, Empty, PageHeader, Sheet, Skeleton, type Msg } from '../../shared/ui/kit'
import { Pager } from '../../shared/ui/Pager'
import { usePaged } from '../../shared/ui/paging'
import { Stepper } from '../../shared/ui/Stepper'
import { useDraft } from '../../shared/ui/draft'
import { casesNum, joinQty, qtyText, round6, splitQty } from '../../shared/cases'
import { DraftNote } from '../../shared/ui/DraftNote'
import { useConfirm } from '../../shared/ui/confirm'
import { addDays, todayIST, useDrivers, useLocaleDate } from './opsData'
import { CounterSaleForm, type CounterBill } from './CounterSaleForm'
import { PayBadge } from './PayBadge'
import { DeleteButton } from '../../shared/ui/DeleteButton'
import { GstBillButton } from './GstBillButton'
import { useGstBills } from './gstBillData'
import { refreshTrips, stageOf, useTripHistory, sumBy, useTripBoard, useTripDetail, type Stage, type TripCard, type TripDetail, type TripOrder } from './trips'

type Step = 'load' | 'unload' | 'bills' | 'close'
const STEPS: Step[] = ['load', 'unload', 'bills', 'close']
/** Revert one trip step through its RPC, with a confirm first. */
function useRevert() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  return { busy, run: async (fn: string, plan: string, title: string, body: string, ok: string, done: (m: Msg) => void) => {
    if (!(await confirm({ title, body, confirm: title, danger: true }))) return
    setBusy(true)
    try { await must(supabase.rpc(fn, { p_plan: plan })); refreshTrips(qc); done({ kind: 'success', text: ok }) }
    catch (e) { done({ kind: 'error', text: errorMessage(t, e) }) } finally { setBusy(false) }
  } }
}
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, Math.floor(n) || 0))
/** ₹ value of some cases of each item at the trade price (what the truck's stock is worth). */
const valueOf = (items: TripDetail['items'], qty: (i: TripDetail['items'][number]) => number) => Math.round(items.reduce((a, i) => a + qty(i) * (i.price_paise ?? 0), 0))

/** Loading: morning load, evening unload, parchis billed from the truck, then close. One trip per vehicle per day. */
export default function TripsPage() {
  const { t } = useTranslation()
  const [params, setParams] = useSearchParams()
  const today = todayIST()
  const date = params.get('date') ?? today
  const planId = params.get('trip')
  const history = params.get('view') === 'history'
  const [flash, setFlash] = useState<Msg>(null)
  const go = (next: Record<string, string | null>) => setParams((p) => {
    const q = new URLSearchParams(p)
    for (const [k, v] of Object.entries(next)) { if (v) q.set(k, v); else q.delete(k) }
    return q
  })

  if (planId) return <TripView key={planId} planId={planId} step={params.get('step') as Step | null}
    onStep={(s) => go({ step: s })} onBack={(m) => { setFlash(m ?? null); go({ trip: null, step: null }) }} />
  return (
    <section className="stack-lg">
      <PageHeader title={t('trip.title')} sub={t('trip.sub')} />
      <div className="segmented" role="tablist" aria-label={t('trip.day')}>
        {[-1, 0, 1].map((n) => { const d = addDays(today, n); return (
          <button key={d} type="button" role="tab" className="btn-sm" aria-selected={!history && date === d} onClick={() => { setFlash(null); go({ date: d === today ? null : d, view: null }) }}>
            {t(n < 0 ? 'trip.yesterday' : n > 0 ? 'trip.tomorrow' : 'trip.today')}</button>) })}
        <button type="button" role="tab" className="btn-sm" aria-selected={history} data-testid="trip-history-tab" onClick={() => { setFlash(null); go({ view: 'history', date: null }) }}>
          <History size={16} aria-hidden="true" />{t('trip.history.tab')}</button>
      </div>
      {/* any day in the last 30, e.g. a load that was forgotten and is entered later */}
      {!history && <div><DayPicker value={date} min={addDays(today, -30)} max={addDays(today, 14)} today={today} label={t('trip.day')}
        onPick={(v) => { setFlash(null); go({ date: v === today ? null : v, view: null }) }} /></div>}
      <Alert msg={flash} />
      {history ? <TripHistory onOpen={(id, d) => go({ trip: id, date: d, view: null, step: 'load' })} />
        : <Board date={date} onOpen={(id, step) => { setFlash(null); go({ trip: id, step }) }} />}
    </section>
  )
}

/** Loading history: every trip that was loaded, newest first, with who loaded it and when. Tap one to see its items. */
function TripHistory({ onOpen }: { onOpen: (planId: string, date: string) => void }) {
  const { t, i18n } = useTranslation()
  const fmt = useLocaleDate()
  const today = todayIST()
  const [from, setFrom] = useState(addDays(today, -30))
  const [to, setTo] = useState(today)
  const [vehicle, setVehicle] = useState('all')
  const q = useTripHistory(from, to)

  const vehicles = useMemo(() => {
    const s = new Set<string>()
    for (const h of q.data ?? []) {
      if (h.vehicle) s.add(h.vehicle)
    }
    return Array.from(s).sort()
  }, [q.data])

  const filtered = useMemo(() => {
    return (q.data ?? []).filter((h) => vehicle === 'all' || h.vehicle === vehicle)
  }, [q.data, vehicle])

  const totals = useMemo(() => {
    return filtered.reduce(
      (acc, h) => {
        acc.billed_paise += Number(h.billed_paise ?? 0)
        acc.sold_cases += Number(h.sold_cases ?? (h.loaded - h.returned))
        acc.bills += Number(h.billed_bills ?? 0)
        return acc
      },
      { billed_paise: 0, sold_cases: 0, bills: 0 }
    )
  }, [filtered])

  const pg = usePaged(filtered, 15)
  const time = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString(i18n.language === 'hi' ? 'hi-IN' : 'en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : ''
  return (
    <div className="stack" data-testid="trip-history">
      <div className="row" style={{ flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
        <label className="field"><span>{t('trip.history.from')}</span><input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
        <label className="field"><span>{t('trip.history.to')}</span><input type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
        {vehicles.length > 0 && (
          <label className="field">
            <span>{t('srep.byVehicle', 'Vehicle')}</span>
            <select value={vehicle} onChange={(e) => setVehicle(e.target.value)}>
              <option value="all">{t('trip.allVehicles', 'All vehicles')}</option>
              {vehicles.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          </label>
        )}
      </div>
      {q.isLoading ? <Skeleton rows={5} /> : q.error ? <Alert msg={{ kind: 'error', text: errorMessage(t, q.error) }} />
        : !filtered.length ? <Empty icon={<Truck size={24} />} title={t('trip.history.none')} /> : (
        <>
          <div className="row cell-sub" style={{ gap: 14, flexWrap: 'wrap', padding: '2px 0' }}>
            <span><strong>{filtered.length}</strong> {t('trip.history.trips', 'trips')}</span>
            <span>·</span>
            <span><strong style={{ color: 'var(--brand-700, #15803d)' }}>{formatPaise(totals.billed_paise)}</strong> {t('trip.history.sales', 'sales')}</span>
            <span>·</span>
            <span><strong>{totals.sold_cases}</strong> {t('srep.casesShort', 'cases')}</span>
            <span>·</span>
            <span><strong>{totals.bills}</strong> {t('srep.billsShort', 'bills')}</span>
          </div>
          <div className="table-wrap"><table className="table-stack"><tbody>{pg.rows.map((h) => {
            const stage = stageOf(h.status, h.unloaded_at)
            return (
              <tr key={h.id} className="clickable" onClick={() => onOpen(h.id, h.date)}>
                <td className="lead"><div className="row"><span className="avatar-sm" aria-hidden="true"><Truck size={16} /></span>
                  <div><div className="cell-title">{h.vehicle ?? '—'} · {h.route}</div>
                    <div className="cell-sub">{fmt(h.date, true)}{h.loaded_by ? ` · ${t('trip.history.loadedBy', { who: h.loaded_by, at: time(h.loaded_at) })}` : ''}{h.driver ? ` · ${t('loading.driver')}: ${h.driver}` : ''}</div></div></div></td>
                <td><strong className="num">{h.loaded}</strong> <span className="cell-sub">{t('trip.history.cases', { n: h.items })}</span>
                  {h.returned > 0 && <div className="cell-sub">{t('trip.history.back', { n: h.returned })}</div>}</td>
                <td>
                  {Number(h.billed_paise ?? 0) > 0 ? (
                    <div>
                      <strong className="num" style={{ color: 'var(--brand-700, #15803d)' }}>{formatPaise(h.billed_paise ?? 0)}</strong>
                      <div className="cell-sub">{h.sold_cases ?? (h.loaded - h.returned)} {t('srep.casesShort', 'cases')} · {h.billed_bills} {t('srep.billsShort', 'bills')}</div>
                    </div>
                  ) : (
                    <span className="cell-sub muted">{t('trip.history.noSales', 'No bills')}</span>
                  )}
                </td>
                <td><span className={`badge ${STAGE_LOOK[stage].badge}`}>{t(`trip.stage.${stage}`)}</span>
                  {(h.short_cases ?? 0) > 0 && <div className="cell-sub" style={{ color: 'var(--danger, #dc2626)' }}>{t('trip.history.short', { n: h.short_cases })}</div>}</td>
                <td className="actions"><button type="button" className="btn-sm" onClick={(e) => { e.stopPropagation(); onOpen(h.id, h.date) }}>{t('trip.history.open')}</button></td>
              </tr>)
          })}</tbody></table><Pager p={pg} /></div>
        </>
      )}
    </div>
  )
}

const STAGE_LOOK: Record<Stage, { badge: string; tone: string }> = {
  load: { badge: '', tone: 'var(--line)' },
  onRoad: { badge: 'badge-amber', tone: '#f59e0b' },
  back: { badge: 'badge-blue', tone: '#3b82f6' },
  closed: { badge: 'badge-green', tone: 'var(--brand-600)' },
}

function Board({ date, onOpen }: { date: string; onOpen: (planId: string, step: Step) => void }) {
  const { t } = useTranslation()
  const confirm = useConfirm()
  const board = useTripBoard(date)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  const open = async (c: TripCard, step: Step, forceNew = false) => {
    if (c.plan_id && !forceNew) { onOpen(c.plan_id, step); return }
    setBusy(c.vehicle_id); setErr(null)
    try { onOpen(await must<string>(supabase.rpc('trip_open', { p_vehicle: c.vehicle_id, p_date: date, ...(forceNew ? { p_new: true } : {}) })), 'load') }
    catch (e) { setErr(errorMessage(t, e)) } finally { setBusy(null) }
  }

  if (board.isLoading) return <Skeleton rows={3} />
  if (board.isError) return <Alert msg={{ kind: 'error', text: errorMessage(t, board.error) }} />
  if (!board.data?.length) return <div className="card"><Empty icon={<Truck size={26} />} title={t('trip.noVehicles')}><p>{t('trip.noVehiclesHint')}</p></Empty></div>
  return (
    <>
      <Alert msg={err ? { kind: 'error', text: err } : null} />
      <ul className="plain-list trip-grid">
        {board.data.map((c) => {
          const stage = stageOf(c.status, c.unloaded_at)
          const short = stage === 'closed' && (c.short_cases ?? 0) > 0
          const look = STAGE_LOOK[stage]
          const action: { step: Step; label: string; icon: typeof Truck; primary?: boolean } =
            stage === 'load' ? { step: 'load', label: t('trip.startLoading', { v: c.vehicle }), icon: PackageOpen, primary: true }
            : stage === 'onRoad' ? { step: 'unload', label: t('trip.truckBack'), icon: Undo2, primary: true }
            : stage === 'back' ? { step: c.left > 0 ? 'bills' : 'close', label: c.left > 0 ? t('trip.continueBilling') : t('trip.closeTrip'), icon: c.left > 0 ? Receipt : ClipboardCheck, primary: true }
            : { step: 'close', label: t('trip.viewTrip'), icon: ClipboardCheck }
          return (
            <li key={c.vehicle_id} className="card stack trip-card" data-testid="trip-card" data-stage={stage}
              style={{ borderTop: `4px solid ${short ? 'var(--danger)' : look.tone}` }}>
              <div className="row-between">
                <div className="row"><Truck size={20} aria-hidden="true" /><div>
                  <div className="cell-title">{c.vehicle}</div>
                  <div className="cell-sub">{[c.route, c.driver].filter(Boolean).join(' · ') || t('trip.notStarted')}</div></div></div>
                <span className={`badge ${short ? 'badge-red' : look.badge}`}>{short ? t('trip.closedShort', { n: c.short_cases }) : t(`trip.stage.${stage}`)}</span>
              </div>
              {stage === 'load' ? (
<>
                <p className="cell-sub">{c.orders ? t('trip.ordersWaiting', { count: c.orders, cases: c.ordered_cases }) : t('trip.noOrders')}</p>
                {(c.carry ?? 0) > 0 && <p className="cell-sub text-warn" data-testid="card-carry"><Truck size={14} aria-hidden="true" /> {t('trip.carry.card', { n: c.carry })}</p>}
                </>
              ) : (
                <>
                  <div className="trip-nums">
                    <div><span>{t('trip.loaded')}</span><strong className="num">{c.loaded}<small> / {c.capacity}</small></strong></div>
                    <div><span>{t('trip.sold')}</span><strong className="num">{c.sold}</strong></div>
                    <div><span>{t('trip.cameBack')}</span><strong className="num">{c.returned}</strong></div>
                    <div><span>{t('trip.left')}</span><strong className={`num ${c.left > 0 && stage !== 'onRoad' ? 'text-warn' : ''}`}>{c.left}</strong></div>
                  </div>
                  <div className="row-between cell-sub"><span>{t('trip.sales')}</span><strong className="num">{formatPaise(c.sales_paise)}</strong></div>
                  {(c.kept ?? 0) > 0 && <p className="cell-sub" data-testid="card-kept"><Truck size={14} aria-hidden="true" /> {t('trip.carry.cardKept', { n: c.kept })}</p>}
                  {short && c.close_note && <p className="cell-sub text-danger">{t('trip.reasonWas', { r: c.close_note })}</p>}
                </>
              )}
              {c.earlier && (
                <div className="row-between card-earlier" style={{ gap: 8, flexWrap: 'wrap', padding: '6px 10px', background: 'var(--surface-2, #f1f5f9)', borderRadius: 10 }} data-testid="card-earlier">
                  <span className="cell-sub"><b>{t('trip.earlierTrip')}</b>: {t(`trip.stage.${stageOf(c.earlier.status, null)}`)} · {c.earlier.bills} {c.earlier.bills === 1 ? 'parchi' : 'parchis'} · {formatPaise(c.earlier.sales_paise)}</span>
                  <button type="button" className="btn-sm" onClick={() => onOpen(c.earlier!.plan_id, 'bills')} data-testid="card-earlier-open">{t('trip.earlierView')}</button>
                </div>)}
              {stage === 'closed' ? (
                <div className="row" style={{ gap: 8 }}>
                  <button type="button" className="primary grow" disabled={busy === c.vehicle_id} onClick={async () => { if (await confirm({ title: t('trip.startAnotherAsk', { v: c.vehicle }), body: t('trip.startAnotherBody', { v: c.vehicle }), confirm: t('trip.startAnotherTrip') })) void open(c, 'load', true) }}>
                    <Truck size={18} aria-hidden="true" />{busy === c.vehicle_id ? t('common.loading') : t('trip.startAnotherTrip')}</button>
                  <button type="button" className="btn-sm" disabled={busy === c.vehicle_id} onClick={() => void open(c, action.step)}>
                    <action.icon size={16} aria-hidden="true" />{action.label}</button>
                </div>
              ) : (
                <button type="button" className={action.primary ? 'primary btn-block' : 'btn-block'} disabled={busy === c.vehicle_id} onClick={() => void open(c, action.step)}>
                  <action.icon size={18} aria-hidden="true" />{busy === c.vehicle_id ? t('common.loading') : action.label}</button>
              )}
              {/* an Edit button for every step that has happened (owner, 25 Dec 2026: "need edit button everywhere"): the main button only offers the NEXT step */}
              {c.plan_id && stage !== 'load' && (
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} data-testid="card-edit">
                  <button type="button" className="btn-sm" disabled={busy === c.vehicle_id} onClick={() => void open(c, 'load')} data-testid="edit-load"><Pencil size={14} aria-hidden="true" />{t('trip.editLoad')}</button>
                  {(stage === 'back' || stage === 'closed') && <button type="button" className="btn-sm" disabled={busy === c.vehicle_id} onClick={() => void open(c, 'unload')} data-testid="edit-back"><Pencil size={14} aria-hidden="true" />{t('trip.editBack')}</button>}
                  {stage !== 'onRoad' && <button type="button" className="btn-sm" disabled={busy === c.vehicle_id} onClick={() => void open(c, 'bills')} data-testid="edit-parchis"><Pencil size={14} aria-hidden="true" />{t('trip.editParchis')}</button>}
                  {stage === 'back' && c.left <= 0 ? null : stage === 'back' && <button type="button" className="btn-sm" disabled={busy === c.vehicle_id} onClick={() => void open(c, 'close')} data-testid="edit-close"><Pencil size={14} aria-hidden="true" />{t('trip.editClose')}</button>}
                </div>)}
            </li>)
        })}
      </ul>
    </>
  )
}

function TripView({ planId, step, onStep, onBack }: { planId: string; step: Step | null; onStep: (s: Step) => void; onBack: (m?: Msg) => void }) {
  const { t } = useTranslation()
  const fmt = useLocaleDate()
  const q = useTripDetail(planId)
  const [msg, setMsg] = useState<Msg>(null)
  if (q.isLoading) return <Skeleton rows={6} />
  if (q.isError || !q.data) return <section className="stack-lg"><button type="button" className="btn-sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => onBack()}><ArrowLeft size={16} aria-hidden="true" />{t('trip.allVehicles')}</button>
    <Alert msg={{ kind: 'error', text: errorMessage(t, q.error) }} /></section>
  const d = q.data
  const stage = stageOf(d.plan.status, d.plan.unloaded_at)
  const left = sumBy(d.items, (i) => Math.max(0, i.left))
  const fallback: Step = stage === 'load' ? 'load' : stage === 'onRoad' ? 'unload' : stage === 'back' ? (left > 0 ? 'bills' : 'close') : 'close'
  const cur = step && STEPS.includes(step) ? step : fallback
  const loaded = sumBy(d.items, (i) => i.loaded)
  const done: Record<Step, boolean> = { load: stage !== 'load', unload: !!d.plan.unloaded_at, bills: stage !== 'load' && left === 0, close: stage === 'closed' }
  const vehicle = d.plan.vehicle ?? '—'

  return (
    <section className="stack-lg trip-view">
      <div className="stack" style={{ gap: 6 }}>
        <button type="button" className="btn-sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => onBack()}><ArrowLeft size={16} aria-hidden="true" />{t('trip.allVehicles')}</button>
        <PageHeader title={<span className="row"><Truck size={24} aria-hidden="true" />{vehicle}</span>}
          sub={[fmt(d.plan.date, true), d.plan.route, d.plan.driver].filter(Boolean).join(' · ')} />
      </div>
      <nav className="trip-steps" aria-label={t('trip.steps')}>
        {STEPS.map((s, i) => (
          <button key={s} type="button" aria-current={cur === s ? 'step' : undefined} className={done[s] ? 'done' : ''} onClick={() => { setMsg(null); onStep(s) }}>
            <span className="dot" aria-hidden="true">{done[s] ? <Check size={14} /> : i + 1}</span><span>{t(`trip.step.${s}`)}</span></button>))}
      </nav>
      {loaded > 0 && cur !== 'load' && <TruckCounts d={d} />}
      <Alert msg={msg} />
      {cur === 'load' && <LoadStep d={d} onDone={(m) => onBack(m)} />}
      {cur === 'unload' && <UnloadStep d={d} onDone={(m) => { setMsg(m); onStep('bills') }} />}
      {cur === 'bills' && <TripScanBook date={d.plan.date} vehicle={d.plan.vehicle} />}
      {cur === 'bills' && <BillsStep d={d} onGoClose={() => onStep('close')} />}
      {cur === 'close' && <CloseStep d={d} onUnload={() => onStep('unload')} onBills={() => onStep('bills')} onDone={(m) => onBack(m)} />}
    </section>
  )
}

/** Running totals for the truck: what went out and where it went. */
function TruckCounts({ d }: { d: TripDetail }) {
  const { t } = useTranslation()
  const n = (f: (i: TripDetail['items'][number]) => number) => sumBy(d.items, f)
  const left = n((i) => Math.max(0, i.left))
  const billed = sumBy(d.bills, (b) => b.total_paise) + sumBy(d.orders, (o) => o.delivered_paise)
  const worth = (paise: number) => <div className="cell-sub num" data-testid="worth">{formatPaise(paise)}</div>
  return (
    <div className="stats" data-testid="truck-counts">
      <div className="stat"><div className="label">{t('trip.loaded')}</div><div className="value num">{casesNum(n((i) => i.loaded))}</div>{worth(valueOf(d.items, (i) => i.loaded))}</div>
      {/* what the parchis really billed (after discounts), not the list value */}
      <div className="stat"><div className="label">{t('trip.billedDelivered')}</div><div className="value num">{casesNum(n((i) => i.billed + i.delivered))}</div>{worth(billed)}</div>
      <div className="stat"><div className="label">{t('trip.cameBack')}</div><div className="value num">{casesNum(n((i) => i.returned))}</div>{worth(valueOf(d.items, (i) => i.returned))}</div>
      {/* before unload it is stock still on the truck; after unload nothing is on the truck, it is sold with the parchi not entered yet */}
      <div className="stat"><div className="label">{t(d.plan.unloaded_at ? 'trip.parchiDue' : 'trip.onTruckNow')}</div>
        <div className="value num" style={left > 0 ? { color: 'var(--warn)' } : undefined} data-testid="left-total">{casesNum(left)}</div>
        {worth(valueOf(d.items, (i) => Math.max(0, i.left)))}
        {d.plan.unloaded_at && left > 0 && <div className="cell-sub">{t('trip.parchiDueSub')}</div>}</div>
    </div>
  )
}

// ---------------------------------------------------------------- load
function LoadStep({ d, onDone }: { d: TripDetail; onDone: (m: Msg) => void }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const drivers = useDrivers()
  const fmt = useLocaleDate()
  const isLoaded = d.plan.status === 'loaded'
  const started = d.plan.status !== 'planning' && (d.plan.status !== 'loaded' || !!d.plan.unloaded_at || d.items.some((i) => i.billed || i.delivered || i.returned))
  // After selling started the load can still be topped up (a forgotten item), but never below what is sold.
  const canTopUp = started && (d.plan.status === 'loaded' || d.plan.status === 'out')
  const [topUp, setTopUp] = useState(false)
  const hasLoad = isLoaded || canTopUp
  // exact, pieces included: the load can be cases with loose pieces (owner, 2 Dec 2026)
  const soldMin = (i: TripDetail['items'][number]) => (topUp ? round6(i.billed + i.delivered + i.returned) : 0)
  const words = { case: t('qty.case'), cases: t('qty.cases'), pcs: t('qty.pcs') }
  // What the godown can give: its stock, plus what is on the truck now when the load is being changed.
  // Leftover still on this truck from its last trip: the loader confirms the count before loading.
  const carryItems = hasLoad ? [] : d.items.filter((i) => (i.carry ?? 0) > 0)
  const [carryOk, setCarryOk] = useState<Record<string, number>>(() => Object.fromEntries(carryItems.map((i) => [i.variant_id, i.carry ?? 0])))
  const [carryChecked, setCarryChecked] = useState(false)
  const onTruck = (i: TripDetail['items'][number]) => carryOk[i.variant_id] ?? 0
  const cap = (i: TripDetail['items'][number]) => i.godown + (hasLoad ? i.loaded : onTruck(i))
  const startQty = () => Object.fromEntries(d.items.map((i) => {
    const c = hasLoad ? 0 : (i.carry ?? 0)
    return [i.variant_id, hasLoad ? i.loaded : c + Math.min(Math.max(0, i.ordered - c), i.godown)]
  })) as Record<string, number>
  // typed quantities and the driver are kept (24 h) until the load is saved, so a refresh or a phone call loses nothing
  const draftKey = `load:${d.plan.id}:${isLoaded ? 'edit' : 'new'}`
  const qtyDraft = useDraft<Record<string, number>>(`${draftKey}:qty`, startQty, { skip: started })
  const driverDraft = useDraft<string>(`${draftKey}:driver`, d.plan.driver_id ?? '', { skip: started })
  const qty = qtyDraft.value, setQty = qtyDraft.set
  const driver = driverDraft.value, setDriver = driverDraft.set
  const [q, setQ] = useState('')
  const [brand, setBrand] = useState<string>('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const [editing, setEditing] = useState(!isLoaded)
  const revert = useRevert()

  const brands = useMemo(() => [...new Set(d.items.map((i) => i.brand).filter(Boolean) as string[])].sort(), [d.items])
  const total = round6(Object.values(qty).reduce((a, n) => a + n, 0))
  const capacity = d.plan.capacity ?? 0
  const pct = capacity ? Math.min(100, Math.round((total / capacity) * 100)) : 0
  const ql = q.trim().toLowerCase()
  const rows = d.items.filter((i) => (!brand || (brand === '__in' ? (qty[i.variant_id] ?? 0) > 0 : i.brand === brand)) && (!ql || i.label.toLowerCase().includes(ql)))
    // Ordered and already-loaded items first, then what is in the godown. Uses saved data, so rows never jump while tapping.
    .sort((a, b) => Number(b.ordered > 0 || b.loaded > 0) - Number(a.ordered > 0 || a.loaded > 0) || Number(cap(b) > 0) - Number(cap(a) > 0))
  const shortForOrders = d.items.filter((i) => i.ordered > (qty[i.variant_id] ?? 0))
  // Items typed above what the godown has right now (a saved draft from before, or stock that moved since): named, never a bare "godown does not have that much".
  const over = d.items.filter((i) => (qty[i.variant_id] ?? 0) > cap(i) + 1e-6)
  const overText = (list: typeof over) => list.map((i) => `${i.label}: you want ${qtyText(qty[i.variant_id] ?? 0, i.units ?? 1, words)}, the godown has ${qtyText(cap(i), i.units ?? 1, words)}`).join(' · ')
  const lowerOver = () => setQty((s) => ({ ...s, ...Object.fromEntries(over.map((i) => [i.variant_id, round6(Math.max(Math.min(cap(i), s[i.variant_id] ?? 0), soldMin(i)))])) }))
  const save = async () => {
    if (over.length) { setMsg({ kind: 'error', text: `The godown does not have enough of: ${overText(over)}.` }); return }
    if (shortForOrders.length && !(await confirm({ title: t('trip.load.shortTitle'), body: t('trip.load.shortBody', { n: shortForOrders.length }), confirm: t('trip.load.loadAnyway') }))) return
    setBusy(true); setMsg(null)
    try {
      if (topUp) {
        await must(supabase.rpc('trip_load_change', { p_plan: d.plan.id, p_lines: Object.entries(qty).filter(([, n]) => n > 0).map(([variant_id, n]) => ({ variant_id, qty: n })) }))
        refreshTrips(qc); setTopUp(false)
        onDone({ kind: 'success', text: t('trip.load.topUpDone', { v: d.plan.vehicle, n: casesNum(total) }) })
        return
      }
      await must(supabase.rpc('trip_load', { p_plan: d.plan.id, p_driver: driver || null,
        p_lines: Object.entries(qty).filter(([, n]) => n > 0).map(([variant_id, n]) => ({ variant_id, qty: n })),
        p_carry: carryItems.length ? carryItems.map((i) => ({ variant_id: i.variant_id, qty: onTruck(i) })) : null }))
      refreshTrips(qc); qtyDraft.clear(); driverDraft.clear()
      onDone({ kind: 'success', text: t('trip.load.done', { v: d.plan.vehicle, n: casesNum(total) }) })
    } catch (e) {
      // the server counted the godown differently from this screen (stock moved while it was open): reload the numbers and say so
      if (e instanceof Error && /NOT_ENOUGH_STOCK/.test(e.message)) refreshTrips(qc)
      setMsg({ kind: 'error', text: errorMessage(t, e) + (over.length ? ` ${overText(over)}.` : ' The godown stock changed while this screen was open: the numbers are reloaded, check the rows marked in red.') })
    } finally { setBusy(false) }
  }

  if ((started && !topUp) || (isLoaded && !editing)) {
    const items = d.items.filter((i) => i.loaded > 0)
    return (
      <div className="stack-lg trip-printable">
        <Alert msg={{ kind: 'success', text: t('trip.load.loadedNote', { v: d.plan.vehicle, n: casesNum(sumBy(items, (i) => i.loaded)) }) }} />
        {canTopUp && <div className="no-print"><button type="button" className="primary" data-testid="top-up" onClick={() => { qtyDraft.discard(startQty()); setTopUp(true) }}><PackageCheck size={18} aria-hidden="true" />{t('trip.load.topUp')}</button></div>}
        <div className="card card-flush"><ul className="plain-list trip-list">{items.map((i) => (
          <li key={i.variant_id}><span className="grow">{i.label}</span><strong className="num">{qtyText(i.loaded, i.units ?? 1, words)}</strong></li>))}</ul></div>
        <Alert msg={msg} />
        {started && <p className="cell-sub">{t(canTopUp ? 'trip.load.topUpHint' : 'trip.load.lockedHint')}</p>}
        <div className="row no-print" style={{ gap: 8, flexWrap: 'wrap' }}>
          {!started && <button type="button" onClick={() => setEditing(true)}>{t('trip.load.change')}</button>}
          {!started && <button type="button" className="danger" disabled={revert.busy} data-testid="undo-load"
            onClick={() => void revert.run('trip_undo_load', d.plan.id, t('trip.revert.load'), t('trip.revert.loadBody', { v: d.plan.vehicle, n: sumBy(items, (i) => i.loaded) }), t('trip.revert.loadDone', { v: d.plan.vehicle }), (m) => (m?.kind === 'error' ? setMsg(m) : onDone(m)))}>
            <Undo2 size={18} aria-hidden="true" />{t('trip.revert.load')}</button>}
          <button type="button" onClick={() => window.print()}><Printer size={18} aria-hidden="true" />{t('loading.print')}</button>
        </div>
        {/* Printed for the helpers: what goes on the truck, then each advance order. */}
        <div className="print-sheet" aria-hidden="true">
          <p style={{ margin: 0, fontWeight: 700 }}>{t('app.name')} · 9630012636</p>
          <h1>{d.plan.vehicle} · {d.plan.date} · {d.plan.route}</h1>
          <p>{t('loading.driver')}: {d.plan.driver ?? '—'} · {t('loading.onTruck')}: {casesNum(sumBy(items, (i) => i.loaded))}</p>
          <table><thead><tr><th>{t('loading.item')}</th><th>{t('loading.total')}</th><th>✓</th></tr></thead>
            <tbody>{items.map((i) => <tr key={i.variant_id}><td>{i.label}</td><td><b>{qtyText(i.loaded, i.units ?? 1, words)}</b></td><td></td></tr>)}</tbody></table>
          {d.orders.length > 0 && <>
            <h2>{t('loading.stopsTitle')}</h2>
            <table><thead><tr><th>{t('shops.name')}</th><th>{t('loading.items')}</th><th>{t('shop.total')}</th></tr></thead>
              <tbody>{d.orders.map((o) => <tr key={o.id}><td>{o.shop}{o.phone ? <><br />{o.phone}</> : null}</td>
                <td>{o.lines.map((l) => `${l.label} × ${l.qty}`).join(', ')}</td><td>{formatPaise(o.total_paise)}</td></tr>)}</tbody></table></>}
          <p style={{ marginTop: '10mm' }}>{t('loading.driver')}: ____________________ &nbsp; {t('loading.signLoaded')}: ____________________</p>
        </div>
      </div>
    )
  }
  const carryTotal = sumBy(carryItems, onTruck)
  const releaseCarry = async () => {
    if (!d.plan.vehicle_id || !(await confirm({ title: t('trip.carry.release'), body: t('trip.carry.releaseBody', { n: sumBy(carryItems, (i) => i.carry ?? 0) }), confirm: t('trip.carry.release') }))) return
    setBusy(true); setMsg(null)
    try { await must(supabase.rpc('truck_carry_release', { p_vehicle: d.plan.vehicle_id })); refreshTrips(qc) }
    catch (e) { setMsg({ kind: 'error', text: errorMessage(t, e) }) } finally { setBusy(false) }
  }
  return (
    <div className="stack-lg">
      <DraftNote show={qtyDraft.restored || driverDraft.restored} onFresh={() => { qtyDraft.discard(startQty()); driverDraft.discard(d.plan.driver_id ?? '') }} />
      {carryItems.length > 0 && (
        <div className="card stack carry-card" data-testid="carry-card">
          <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div><div className="cell-title">{t('trip.carry.title', { n: sumBy(carryItems, (i) => i.carry ?? 0) })}</div>
              <div className="cell-sub">{t('trip.carry.sub', { date: d.plan.carry_date ? fmt(d.plan.carry_date, true) : '' })}</div></div>
            <button type="button" className="btn-sm" disabled={busy} onClick={() => void releaseCarry()}>{t('trip.carry.release')}</button>
          </div>
          <ul className="plain-list trip-list">{carryItems.map((i) => (
            <li key={i.variant_id} data-testid="carry-row"><div className="grow"><div className="cell-title">{i.label}</div>
              {onTruck(i) < (i.carry ?? 0) && <div className="cell-sub text-warn">{t('trip.carry.missing', { n: (i.carry ?? 0) - onTruck(i) })}</div>}</div>
              <Stepper value={onTruck(i)} max={i.carry ?? 0} showZero label={`${t('trip.carry.onTruck')}: ${i.label}`}
                onChange={(v) => { const n = clamp(v, i.carry ?? 0), prev = onTruck(i); setCarryOk((s) => ({ ...s, [i.variant_id]: n })); setCarryChecked(false)
                  // the load follows the count on the truck (a missing case is not quietly replaced from the godown)
                  setQty((s) => ({ ...s, [i.variant_id]: Math.max(0, Math.min((s[i.variant_id] ?? 0) + (n - prev), i.godown + n)) })) }} />
            </li>))}</ul>
          <label className="chip"><input type="checkbox" checked={carryChecked} onChange={(e) => setCarryChecked(e.target.checked)} data-testid="carry-ok" />
            {t('trip.carry.confirm', { n: carryTotal })}</label>
        </div>)}
      {topUp && <Alert msg={{ kind: 'success', text: t('trip.load.topUpNote') }} />}
      {!topUp && d.orders.length > 0 && <Alert msg={{ kind: 'success', text: t('trip.load.prefilled', { count: d.orders.length }) }} />}
      {!topUp && <label className="field" style={{ maxWidth: 360 }}><span>{t('trip.load.driver')}</span>
        <select value={driver} onChange={(e) => setDriver(e.target.value)}>
          <option value="">{t('trip.load.noDriver')}</option>
          {drivers.data?.map((x) => <option key={x.user_id} value={x.user_id}>{x.name}</option>)}
        </select></label>}
      <div className="stack" style={{ gap: 10 }}>
        <label className="field"><span className="sr-only">{t('trip.load.search')}</span>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('trip.load.search')} aria-label={t('trip.load.search')} /></label>
        <div className="segmented" role="tablist" aria-label={t('trip.load.filter')}>
          <button type="button" role="tab" className="btn-sm" aria-selected={!brand} onClick={() => setBrand('')}>{t('trip.load.all')}</button>
          <button type="button" role="tab" className="btn-sm" aria-selected={brand === '__in'} onClick={() => setBrand('__in')}>{t('trip.load.inLoad', { n: Object.values(qty).filter((n) => n > 0).length })}</button>
          {brands.map((b) => <button key={b} type="button" role="tab" className="btn-sm" aria-selected={brand === b} onClick={() => setBrand(b)}>{b}</button>)}
        </div>
      </div>
      <div className="card card-flush">
        <ul className="plain-list trip-list">
          {rows.map((i) => {
            const n = qty[i.variant_id] ?? 0, max = cap(i)
            const u = i.units ?? 1, sp = splitQty(n, u), whole = Math.floor(max + 1e-9)
            // cases with loose pieces (owner, 2 Dec 2026), like "came back" at unloading; never above what the godown has, never below what is sold
            const setN = (q: number) => setQty((s) => ({ ...s, [i.variant_id]: round6(Math.max(Math.min(max, Math.max(0, q)), soldMin(i))) }))
            return (
              <li key={i.variant_id} className={max === 0 && n === 0 ? 'dim' : ''} data-testid="load-row">
                <div className="grow">
                  <div className="cell-title">{i.label}</div>
                  <div className="cell-sub num">{onTruck(i) > 0 ? t('trip.carry.rowSub', { t: onTruck(i), g: qtyText(i.godown, u, words) }) : t('trip.load.godown', { n: qtyText(max, u, words) })}{i.ordered > 0 && <> · <span className={i.ordered > n ? 'text-warn' : 'text-ok'}>{t('trip.load.ordered', { n: i.ordered })}</span></>}{soldMin(i) > 0 && <> · {t('trip.load.soldMin', { n: soldMin(i) })}</>}</div>
                </div>
                {n > max + 1e-6 && <div className="cell-sub text-danger" data-testid="load-over">Over: {qtyText(n, u, words)} typed, the godown has {qtyText(max, u, words)}</div>}
                {max === 0 && n === 0 ? <span className="badge">{t('trip.load.noStock')}</span>
                  : <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    <Stepper value={sp.c} max={whole} label={i.label} onChange={(v) => setN(joinQty(clamp(v, whole), sp.p, u))} />
                    {u > 1 && max > 0 && (
                      <label className="field" style={{ gap: 2 }} data-testid="load-pcs"><span className="cell-sub">{t('sales.form.pcs', { n: u })}</span>
                        <input type="number" inputMode="numeric" min={0} max={u - 1} step={1} style={{ width: 84 }} value={sp.p || ''} placeholder="0"
                          aria-label={`${t('qty.pcs')}: ${i.label}`}
                          onChange={(e) => setN(joinQty(sp.c, Math.max(0, Math.min(u - 1, Math.floor(Number(e.target.value) || 0))), u))} /></label>)}
                  </div>}
              </li>)
          })}
          {!rows.length && <li className="muted">{t('common.noMatches')}</li>}
        </ul>
      </div>
      {over.length > 0 && (
        <div className="card stack" role="alert" data-testid="load-over-box"><strong className="text-danger">{over.length} {over.length === 1 ? 'item is' : 'items are'} more than the godown has:</strong>
          <ul className="plain-list cell-sub">{over.map((i) => <li key={i.variant_id}>{i.label}: you want {qtyText(qty[i.variant_id] ?? 0, i.units ?? 1, words)}, the godown has {qtyText(cap(i), i.units ?? 1, words)}</li>)}</ul>
          <button type="button" className="btn-sm" style={{ alignSelf: 'flex-start' }} onClick={lowerOver} data-testid="load-lower">Lower them to the godown's stock</button></div>)}
      <Alert msg={msg} />
      <div className="trip-bar" data-testid="load-bar">
        <div className="grow">
          <strong className="num">{t('trip.load.cases', { n: casesNum(total) })}{capacity ? <small> / {capacity}</small> : null}</strong>
          {capacity > 0 && <div className={`bar${total > capacity ? ' bar-over' : ''}`} role="progressbar" aria-label={t('trip.load.space')} aria-valuenow={total} aria-valuemin={0} aria-valuemax={capacity}><i style={{ width: `${pct}%` }} /></div>}
          {total > capacity && capacity > 0 && <span className="cell-sub">{t('trip.load.over', { n: casesNum(total - capacity) })}</span>}
        </div>
        {(isLoaded || topUp) && <button type="button" onClick={() => { setEditing(false); setTopUp(false) }}>{t('common.cancel')}</button>}
        {carryItems.length > 0 && !carryChecked && <span className="cell-sub text-warn">{t('trip.carry.checkFirst')}</span>}
        <button type="button" className="primary" disabled={busy || total === 0 || (carryItems.length > 0 && !carryChecked)} onClick={() => void save()}>
          <PackageCheck size={18} aria-hidden="true" />{busy ? t('common.loading') : isLoaded || topUp ? t('trip.load.saveChange') : t('trip.load.loadBtn', { v: d.plan.vehicle })}</button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- unload
function UnloadStep({ d, onDone }: { d: TripDetail; onDone: (m: Msg) => void }) {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const items = d.items.filter((i) => i.loaded > 0)
  const maxBack = (i: TripDetail['items'][number]) => Math.max(0, i.loaded - i.delivered - i.billed)
  const closed = d.plan.status === 'closed'
  // what came back is counted at night, often with a phone call in between: keep the counts until they are saved
  const key = `unload:${d.plan.id}:${d.plan.unloaded_at ? 'fix' : 'new'}`
  const startBack = () => Object.fromEntries(items.map((i) => [i.variant_id, i.returned])) as Record<string, number>
  const backDraft = useDraft<Record<string, number>>(`${key}:back`, startBack, { skip: closed })
  const keepDraft = useDraft<boolean>(`${key}:keep`, d.plan.unloaded_at ? !!d.plan.kept : true, { skip: closed })
  const back = backDraft.value, setBack = backDraft.set, keep = keepDraft.value, setKeep = keepDraft.set
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const revert = useRevert()
  // Our own truck: what came back stays on it for its next trip (default), or goes into the godown.
  const canKeep = !!d.plan.vehicle_id

  if (d.plan.status === 'planning') return <div className="card"><Empty icon={<PackageOpen size={26} />} title={t('trip.unload.notLoaded')} /></div>
  const totalBack = round6(Object.values(back).reduce((a, n) => a + n, 0))
  const sold = round6(sumBy(items, (i) => i.delivered + i.billed))
  const loaded = sumBy(items, (i) => i.loaded)
  const toBill = round6(loaded - sold - totalBack)
  const allBack = items.every((i) => Math.abs((back[i.variant_id] ?? 0) - maxBack(i)) < 1e-6)
  const words = { case: t('qty.case'), cases: t('qty.cases'), pcs: t('qty.pcs') }

  const save = async () => {
    setBusy(true); setMsg(null)
    try {
      await must(supabase.rpc('trip_unload', { p_plan: d.plan.id, p_returned: items.map((i) => ({ variant_id: i.variant_id, qty: back[i.variant_id] ?? 0 })), p_keep: canKeep && keep }))
      refreshTrips(qc); backDraft.clear(); keepDraft.clear()
      const kept = canKeep && keep && totalBack > 0
      onDone({ kind: 'success', text: (toBill > 0 ? t('trip.unload.doneBill', { n: totalBack, b: toBill }) : t('trip.unload.done', { n: totalBack })) + (kept ? ' ' + t('trip.carry.keptNote', { n: totalBack }) : '') })
    } catch (e) { setMsg({ kind: 'error', text: errorMessage(t, e) }) } finally { setBusy(false) }
  }

  const savedBack = d.items.reduce((a, i) => a + i.returned, 0)
  const at = d.plan.unloaded_at ? new Date(d.plan.unloaded_at).toLocaleTimeString(i18n.language === 'hi' ? 'hi-IN' : 'en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : ''
  return (
    <div className="stack-lg">
      <DraftNote show={backDraft.restored || keepDraft.restored} onFresh={() => { backDraft.discard(startBack()); keepDraft.discard(d.plan.unloaded_at ? !!d.plan.kept : true) }} />
      {d.plan.unloaded_at
        ? <Alert msg={{ kind: 'success', text: t('trip.unload.savedNote', { at, who: '', n: savedBack }) }} />
        : <p className="muted">{t('trip.unload.hint')}</p>}
      {!closed && <button type="button" style={{ alignSelf: 'flex-start' }} onClick={() => setBack(Object.fromEntries(items.map((i) => [i.variant_id, allBack ? 0 : maxBack(i)])))}>
        <CheckCheck size={18} aria-hidden="true" />{allBack ? t('trip.unload.none') : t('trip.unload.allBack')}</button>}
      {!closed && canKeep && totalBack > 0 && (
        <div className="stack" style={{ gap: 6 }} data-testid="keep-choice">
          <span className="cell-sub">{t('trip.carry.where')}</span>
          <div className="segmented" role="radiogroup" aria-label={t('trip.carry.where')}>
            <button type="button" role="radio" className="btn-sm" aria-checked={keep} aria-selected={keep} onClick={() => setKeep(true)}>
              <Truck size={16} aria-hidden="true" />{t('trip.carry.keep')}</button>
            <button type="button" role="radio" className="btn-sm" aria-checked={!keep} aria-selected={!keep} onClick={() => setKeep(false)}>
              <PackageOpen size={16} aria-hidden="true" />{t('trip.carry.toGodown')}</button>
          </div>
        </div>)}
      <div className="card card-flush">
        <ul className="plain-list trip-list">{items.map((i) => {
          const max = maxBack(i), n = back[i.variant_id] ?? 0
          const u = i.units ?? 1, sp = splitQty(n, u)
          const setN = (q: number) => setBack((s) => ({ ...s, [i.variant_id]: Math.min(max, Math.max(0, q)) }))
          return (
            <li key={i.variant_id} data-testid="unload-row">
              <div className="grow">
                <div className="cell-title">{i.label}</div>
                {/* sold = what went out minus what came back (parchis for it are entered in the next step) */}
                <div className="cell-sub num">{t('trip.unload.rowSub', { l: i.loaded })} · <b>{t('trip.unload.rowSold', { b: qtyText(n, u, words) || 0, s: qtyText(Math.max(0, i.loaded - n), u, words) })}</b>
                  {i.delivered + i.billed > 0 ? t('trip.unload.rowBilled', { p: qtyText(i.delivered + i.billed, u, words) }) : ''}</div>
              </div>
              {closed ? <strong className="num">{qtyText(n, u, words)}</strong>
                : <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <Stepper value={sp.c} max={Math.floor(max + 1e-9)} showZero label={`${t('trip.cameBack')}: ${i.label}`} disabled={max === 0} onChange={(v) => setN(joinQty(clamp(v, Math.floor(max + 1e-9)), sp.p, u))} />
                  {u > 1 && max > 0 && (
                    <label className="field" style={{ gap: 2 }} data-testid="back-pcs"><span className="cell-sub">{t('sales.form.pcs', { n: u })}</span>
                      <input type="number" inputMode="numeric" min={0} max={u - 1} step={1} style={{ width: 84 }} value={sp.p || ''} placeholder="0"
                        aria-label={`${t('trip.cameBack')} ${t('qty.pcs')}: ${i.label}`}
                        onChange={(e) => setN(joinQty(sp.c, Math.max(0, Math.min(u - 1, Math.floor(Number(e.target.value) || 0))), u))} /></label>)}
                </div>}
            </li>)
        })}</ul>
      </div>
      <div className="card stack" style={{ gap: 6 }} data-testid="unload-summary">
        {/* cases and their ₹ value at the trade price; "came back" follows the numbers being typed */}
        <div className="row-between"><span>{t('trip.loaded')}</span><span className="num"><strong>{casesNum(loaded)}</strong> <span className="cell-sub">· {formatPaise(valueOf(items, (i) => i.loaded))}</span></span></div>
        <div className="row-between"><span>{t('trip.billedDelivered')}</span><span className="num"><strong>− {casesNum(sold)}</strong> <span className="cell-sub">· {formatPaise(valueOf(items, (i) => i.delivered + i.billed))}</span></span></div>
        <div className="row-between"><span>{t('trip.cameBack')}</span><span className="num"><strong>− {casesNum(totalBack)}</strong> <span className="cell-sub" data-testid="back-worth">· {formatPaise(valueOf(items, (i) => back[i.variant_id] ?? 0))}</span></span></div>
        <div className="row-between total-row"><span>{t('trip.unload.parchisToEnter')}</span><span className="num"><strong className={toBill > 0 ? 'text-warn' : 'text-ok'}>{casesNum(toBill)}</strong>
          <span className="cell-sub" data-testid="tobill-worth"> · {formatPaise(valueOf(items, (i) => Math.max(0, i.loaded - i.delivered - i.billed - (back[i.variant_id] ?? 0))))}</span></span></div>
      </div>
      <Alert msg={msg} />
      {!closed && d.plan.unloaded_at && <button type="button" className="danger btn-sm" style={{ alignSelf: 'flex-start' }} disabled={revert.busy || busy} data-testid="undo-unload" title={t('trip.unload.undoHint')}
        onClick={() => void revert.run('trip_undo_unload', d.plan.id, t('trip.revert.unload'), t('trip.revert.unloadBody', { n: savedBack }), t('trip.revert.unloadDone'), setMsg)}>{t('trip.revert.unload')}</button>}
      {!closed && <div className="trip-bar trip-bar-compact">
        <div className="grow"><strong className="num">{t('trip.unload.backCount', { n: casesNum(totalBack) })}</strong><span className="cell-sub">{canKeep && keep ? t('trip.carry.keepHint') : t('trip.unload.toGodown')}</span></div>
        <button type="button" className="primary" disabled={busy} onClick={() => void save()}><Undo2 size={18} aria-hidden="true" />
          {busy ? t('common.loading') : d.plan.unloaded_at ? t('trip.unload.saveFix') : canKeep && keep ? t('trip.unload.btnKeep', { n: totalBack }) : t('trip.unload.btn', { n: totalBack })}</button>
      </div>}
    </div>
  )
}

// ---------------------------------------------------------------- bills
function BillsStep({ d, onGoClose }: { d: TripDetail; onGoClose: () => void }) {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [selling, setSelling] = useState(false)
  const [formKey, setFormKey] = useState(0)
  const [saved, setSaved] = useState<Msg>(null)
  const [msg, setMsg] = useState<Msg>(null)
  const [delivering, setDelivering] = useState<TripOrder | null>(null)
  const loc = i18n.language === 'hi' ? 'hi-IN' : 'en-IN'
  const out = d.plan.status === 'loaded' || d.plan.status === 'out'
  const left = sumBy(d.items, (i) => Math.max(0, i.left))
  const pgBills = usePaged(d.bills, 20)
  // Edit a truck bill in place (wrong qty, rate, shop, cash/UPI): the full bill comes from the same list the Counter sales page uses.
  const [editing, setEditing] = useState<string | null>(null)
  const closed = d.plan.status === 'closed'
  // A truck that stays open past midnight gets bills dated the next day, so look from the trip day up to today (not the trip day only).
  const lastDay = [new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), d.plan.date].sort().pop()!
  const dayBills = useQuery({
    queryKey: ['counter-sales', d.plan.date, lastDay, 'trip'],
    queryFn: () => must<CounterBill[] | null>(supabase.rpc('counter_sales', { p_from: d.plan.date, p_to: lastDay })).then((r) => r ?? []),
    enabled: !!editing, staleTime: 0, refetchOnMount: 'always',
  })
  // GST bill on truck bills too (owner, 14 Dec 2026): each bill's shop, and the GST bills already made for these days
  const billShops = useQuery({
    queryKey: ['trip-bill-shops', d.plan.id, d.bills.map((b) => b.id).join(',')],
    enabled: d.bills.length > 0,
    queryFn: async () => new Map((await must<{ id: string; shop_id: string }[]>(supabase.from('cash_sale').select('id,shop_id').in('id', d.bills.map((b) => b.id)))).map((r) => [r.id, r.shop_id])),
  })
  const gst = useGstBills(d.plan.date, lastDay)
  const gstBy = new Map((gst.data ?? []).filter((g) => g.status === 'issued' && g.cash_sale_id).map((g) => [g.cash_sale_id!, g]))
  // never open the form on an old copy of the bill (a second edit must start from the saved numbers)
  const editBill = editing && !dayBills.isFetching ? dayBills.data?.find((b) => b.id === editing) : undefined
  const pending = d.orders.filter((o) => o.status === 'placed' || o.status === 'locked')
  const doneOrders = d.orders.filter((o) => o.status === 'delivered' || o.status === 'partially_delivered')

  const notDelivered = async (o: TripOrder) => {
    if (!(await confirm({ title: t('trip.bills.notDeliveredTitle'), body: t('trip.bills.notDeliveredBody', { shop: o.shop }), confirm: t('trip.bills.notDelivered'), danger: true }))) return
    try {
      await must(supabase.rpc('record_delivery', { p_action_id: crypto.randomUUID(), p_plan_id: d.plan.id, p_shop_id: o.shop_id, p_payment: null,
        p_lines: o.lines.map((l) => ({ variant_id: l.variant_id, qty: 0, reason: 'shop_closed' })) }))
      refreshTrips(qc); setMsg({ kind: 'success', text: t('trip.bills.markedNot', { shop: o.shop }) })
    } catch (e) { setMsg({ kind: 'error', text: errorMessage(t, e) }) }
  }

  if (d.plan.status === 'planning') return <div className="card"><Empty icon={<PackageOpen size={26} />} title={t('trip.unload.notLoaded')} /></div>
  return (
    <div className="stack-lg">
      <div className="card stack" data-testid="bill-progress">
        <div className="row-between">
          <div><strong>{left > 0 ? t('trip.bills.leftToBill', { n: casesNum(left) }) : t('trip.bills.allBilled')}</strong>
            {/* money: billed so far, and what the cases without a parchi are worth at the trade price */}
            <div className="cell-sub num" data-testid="bill-money">{t('trip.bills.money', { billed: formatPaise(sumBy(d.bills, (b) => b.total_paise) + sumBy(d.orders, (o) => o.delivered_paise)), left: formatPaise(valueOf(d.items, (i) => Math.max(0, i.left))) })}</div></div>
          {out && <button type="button" className="primary" disabled={left === 0} onClick={() => { setSaved(null); setFormKey((k) => k + 1); setSelling(true) }}>
            <Plus size={18} aria-hidden="true" />{t('trip.bills.newSale', { v: d.plan.vehicle })}</button>}
        </div>
        {left > 0 && <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>{d.items.filter((i) => i.left > 0).map((i) => <span key={i.variant_id} className="badge badge-amber">{i.label}: {qtyText(i.left, i.units ?? 1, { case: t('qty.case'), cases: t('qty.cases'), pcs: t('qty.pcs') })}{i.price_paise ? ` · ${formatPaise(Math.round(i.left * i.price_paise))}` : ''}</span>)}</div>}
        {left === 0 && out && <button type="button" style={{ alignSelf: 'flex-start' }} onClick={onGoClose}><ClipboardCheck size={18} aria-hidden="true" />{t('trip.closeTrip')}</button>}
      </div>
      <Alert msg={msg} />

      {d.orders.length > 0 && (
        <div className="stack">
          <h2>{t('trip.bills.orders', { n: d.orders.length })}</h2>
          <ul className="plain-list stack">
            {[...pending, ...doneOrders].map((o) => {
              const isDone = o.status === 'delivered' || o.status === 'partially_delivered'
              return (
                <li key={o.id} className={`card stack ${isDone ? 'dim' : ''}`} data-testid="trip-order">
                  <div className="row-between">
                    <div><div className="cell-title">{o.shop}{o.owner ? ` · ${o.owner}` : ''}</div>
                      <div className="cell-sub">{o.lines.map((l) => `${l.label} × ${l.qty}`).join(', ')}</div></div>
                    <div style={{ textAlign: 'right' }}><strong className="num">{formatPaise(isDone ? o.delivered_paise : o.total_paise)}</strong>
                      {isDone && <div><span className="badge badge-green">{t(o.status === 'delivered' ? 'trip.bills.delivered' : 'trip.bills.partly')}</span></div>}</div>
                  </div>
                  {!isDone && out && (
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <button type="button" className="btn-sm primary" onClick={() => setDelivering(o)}><Check size={16} aria-hidden="true" />{t('trip.bills.deliveredBtn')}</button>
                      <button type="button" className="btn-sm" onClick={() => setDelivering(o)}>{t('trip.bills.change')}</button>
                      <button type="button" className="btn-sm danger" onClick={() => void notDelivered(o)}><X size={16} aria-hidden="true" />{t('trip.bills.notDelivered')}</button>
                    </div>)}
                </li>)
            })}
          </ul>
        </div>
      )}

      <div className="stack">
        <h2>{t('trip.bills.title', { n: d.bills.length })}</h2>
        {d.bills.length === 0 ? <p className="muted">{t('trip.bills.none')}</p> : (
          <ul className="plain-list stack">{pgBills.rows.map((b) => (
            <li key={b.id} className="card row-between" data-testid="trip-bill">
              <div><div className="cell-title">{b.number} · {b.shop}{b.owner ? ` · ${b.owner}` : ''}</div>
                <div className="cell-sub">{new Date(b.at).toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' })} · {t('trip.load.cases', { n: b.cases })}</div></div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <div style={{ textAlign: 'right' }}><strong className="num">{formatPaise(b.total_paise)}</strong>{' '}
                  <PayBadge total={b.total_paise} paid={b.paid_paise} mode={b.mode} /></div>
                {!closed && <button type="button" className="btn-sm" data-testid="edit-trip-bill" onClick={() => { setEditing(b.id); void dayBills.refetch() }}>
                  <Pencil size={16} aria-hidden="true" />{t('common.edit')}</button>}
                {billShops.data?.get(b.id) && <GstBillButton saleId={b.id} shopId={billShops.data.get(b.id)!} bill={gstBy.get(b.id)} />}
                {/* owner 14 Dec 2026: delete a truck bill here too (admin only, asks first; not after the trip is closed and cash counted) */}
                {!closed && <DeleteButton kind="counter_sale" id={b.id} name={b.number}
                  invalidate={['trip-detail', 'trip-board', 'counter-sales', 'counter-catalog', 'stock', 'stock_move', 'month_stats']}
                  onDone={(text) => { refreshTrips(qc); setMsg({ kind: 'success', text }) }} onError={(text) => setMsg({ kind: 'error', text })} />}
              </div>
            </li>))}</ul>)}
        <Pager p={pgBills} />
        {d.bills.length > 0 && <p className="cell-sub">{t('trip.bills.editHint')}</p>}
      </div>

      <Sheet open={selling} wide title={t('trip.bills.newSale', { v: d.plan.vehicle })} onClose={() => setSelling(false)}>
        {selling && <div className="stack">
          <Alert msg={saved} />
          <CounterSaleForm key={formKey} planId={d.plan.id} vehicle={d.plan.vehicle ?? undefined} onDone={(number) => {
            if (!number) { setSelling(false); return }
            refreshTrips(qc)
            setSaved({ kind: 'success', text: t('trip.bills.saved', { n: number }) })
            setFormKey((k) => k + 1)
          }} />
        </div>}
      </Sheet>
      <Sheet open={!!editing} wide title={editBill ? t('sales.editTitle', { n: editBill.number }) : t('common.edit')} onClose={() => setEditing(null)}>
        {editing && (!editBill ? (dayBills.isError ? <Alert msg={{ kind: 'error', text: errorMessage(t, dayBills.error) }} />
          : dayBills.isFetching ? <Skeleton rows={4} /> : <Alert msg={{ kind: 'error', text: t('trip.bills.notFound') }} />)
          : <CounterSaleForm key={editBill.id} bill={editBill} onDone={(number) => {
              setEditing(null)
              if (!number) return
              refreshTrips(qc); void qc.invalidateQueries({ queryKey: ['counter-sales'] })
              setMsg({ kind: 'success', text: t('trip.bills.updated', { n: number }) })
            }} />)}
      </Sheet>
      <Sheet open={!!delivering} wide title={delivering ? `${delivering.shop}${delivering.owner ? ` · ${delivering.owner}` : ''}` : ''} onClose={() => setDelivering(null)}>
        {delivering && <DeliverForm key={delivering.id} order={delivering} planId={d.plan.id} onDone={(m) => { setDelivering(null); if (m) setMsg(m) }} />}
      </Sheet>
    </div>
  )
}

/** An advance order handed over from the truck: quantities as delivered, and how the shop paid. */
function DeliverForm({ order, planId, onDone }: { order: TripOrder; planId: string; onDone: (m?: Msg) => void }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [action] = useState(() => crypto.randomUUID())
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(order.lines.map((l) => [l.variant_id, l.qty])))
  const [pay, setPay] = useState<'cash' | 'upi' | 'credit'>('cash')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('shop_refused')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const total = order.lines.reduce((a, l) => a + (qty[l.variant_id] ?? 0) * l.price_paise, 0)
  const short = order.lines.some((l) => (qty[l.variant_id] ?? 0) < l.qty)
  const paid = pay === 'credit' ? 0 : amount.trim() === '' ? total : Math.round(Number(amount) * 100)
  const badPaid = pay !== 'credit' && (!Number.isFinite(paid) || paid < 0 || paid > total)

  const save = async () => {
    setBusy(true); setMsg(null)
    try {
      await must(supabase.rpc('record_delivery', { p_action_id: action, p_plan_id: planId, p_shop_id: order.shop_id,
        p_payment: paid > 0 ? { mode: pay, amount_paise: paid } : null,
        p_lines: order.lines.map((l) => ({ variant_id: l.variant_id, qty: qty[l.variant_id] ?? 0, reason: (qty[l.variant_id] ?? 0) < l.qty ? reason : null })) }))
      refreshTrips(qc)
      onDone({ kind: 'success', text: t('trip.bills.deliverDone', { shop: order.shop, total: formatPaise(total) }) })
    } catch (e) { setMsg({ kind: 'error', text: errorMessage(t, e) }) } finally { setBusy(false) }
  }

  return (
    <div className="stack-lg">
      <ul className="plain-list">{order.lines.map((l) => (
        <li key={l.variant_id} className="cart-line">
          <div className="grow"><div className="cell-title">{l.label}</div><div className="cell-sub num">{t('trip.load.ordered', { n: l.qty })} · {formatPaise(l.price_paise)}</div></div>
          <Stepper value={qty[l.variant_id] ?? 0} max={999} label={l.label} onChange={(v) => setQty((s) => ({ ...s, [l.variant_id]: clamp(v, 999) }))} />
        </li>))}</ul>
      {short && <label className="field"><span>{t('trip.bills.whyLess')}</span>
        <select value={reason} onChange={(e) => setReason(e.target.value)}>
          {['shop_refused', 'out_of_stock', 'damaged', 'shop_closed', 'other'].map((r) => <option key={r} value={r}>{t(`trip.reasons.${r}`)}</option>)}
        </select></label>}
      <fieldset className="days"><legend className="cell-title" style={{ marginBottom: 6 }}>{t('sales.form.pay')}</legend>
        {(['cash', 'upi', 'credit'] as const).map((m) => <label key={m} className="day-toggle"><input type="radio" name="dl-pay" checked={pay === m} onChange={() => setPay(m)} />
          <span>{m === 'cash' ? t('driver.cash') : m === 'upi' ? 'UPI' : t('trip.bills.udhaar')}</span></label>)}
      </fieldset>
      {pay !== 'credit' && <label className="field" style={{ maxWidth: 220 }}><span>{t('trip.bills.amountPaid')}</span>
        <input type="number" inputMode="decimal" min={0} value={amount} placeholder={String(total / 100)} aria-invalid={badPaid} onChange={(e) => setAmount(e.target.value)} /></label>}
      {pay !== 'credit' && paid < total && !badPaid && <p className="cell-sub">{t('trip.bills.restUdhaar', { r: formatPaise(total - paid) })}</p>}
      <div className="row-between total-row"><span>{t('shop.total')}</span><strong className="num">{formatPaise(total)}</strong></div>
      <Alert msg={msg} />
      <div className="sheet-foot">
        <button type="button" onClick={() => onDone()}>{t('common.cancel')}</button>
        <button type="button" className="primary" disabled={busy || badPaid} onClick={() => void save()}><Check size={18} aria-hidden="true" />{busy ? t('common.loading') : t('trip.bills.confirmDeliver')}</button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- close
function CloseStep({ d, onUnload, onBills, onDone }: { d: TripDetail; onUnload: () => void; onBills: () => void; onDone: (m: Msg) => void }) {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const loc = i18n.language === 'hi' ? 'hi-IN' : 'en-IN'
  const short = d.items.filter((i) => i.left > 0)
  const left = sumBy(short, (i) => i.left)
  const sales = sumBy(d.bills, (b) => b.total_paise) + sumBy(d.orders, (o) => o.delivered_paise)
  const revert = useRevert()

  if (d.plan.status === 'closed') {
    const s = d.plan.short_cases ?? 0
    return (
      <div className="card stack" data-testid="trip-closed">
        <Alert msg={s > 0 ? { kind: 'error', text: t('trip.close.closedShort', { n: s }) } : { kind: 'success', text: t('trip.close.closedOk') }} />
        {d.plan.closed_at && <p className="cell-sub">{t('trip.close.closedAt', { at: new Date(d.plan.closed_at).toLocaleString(loc, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) })}</p>}
        {d.plan.close_note && <p>{t('trip.reasonWas', { r: d.plan.close_note })}</p>}
        <div className="row-between total-row"><span>{t('trip.sales')}</span><strong className="num">{formatPaise(sales)}</strong></div>
        <Alert msg={msg} />
        {d.plan.unloaded_at && <button type="button" className="danger" style={{ alignSelf: 'flex-start' }} disabled={revert.busy} data-testid="reopen-trip"
          onClick={() => void revert.run('trip_reopen', d.plan.id, t('trip.revert.reopen'), t('trip.revert.reopenBody', { v: d.plan.vehicle }), t('trip.revert.reopenDone', { v: d.plan.vehicle }), setMsg)}>
          <Undo2 size={18} aria-hidden="true" />{t('trip.revert.reopen')}</button>}
      </div>)
  }
  if (d.plan.status === 'planning') return <div className="card"><Empty icon={<PackageOpen size={26} />} title={t('trip.unload.notLoaded')} /></div>
  if (!d.plan.unloaded_at) return (
    <div className="card stack">
      <Alert msg={{ kind: 'warn', text: t('trip.close.unloadFirst') }} />
      <button type="button" className="primary" style={{ alignSelf: 'flex-start' }} onClick={onUnload}><Undo2 size={18} aria-hidden="true" />{t('trip.truckBack')}</button>
    </div>)

  const close = async () => {
    setBusy(true); setMsg(null)
    try {
      await must(supabase.rpc('trip_close', { p_plan: d.plan.id, p_reason: reason.trim() || null }))
      refreshTrips(qc)
      onDone(left > 0 ? { kind: 'warn', text: t('trip.close.doneShort', { v: d.plan.vehicle, n: left }) } : { kind: 'success', text: t('trip.close.done', { v: d.plan.vehicle }) })
    } catch (e) { setMsg({ kind: 'error', text: errorMessage(t, e) }) } finally { setBusy(false) }
  }
  const pendingOrders = d.orders.filter((o) => o.status === 'locked' || o.status === 'placed').length
  return (
    <div className="stack-lg">
      {left === 0 ? <Alert msg={{ kind: 'success', text: t('trip.close.allMatch') }} /> : (
        <div className="card stack trip-short" data-testid="short-box">
          <strong className="text-danger">{t('trip.close.short', { n: left })}</strong>
          <ul className="plain-list cell-sub">{short.map((i) => <li key={i.variant_id}>{i.label}: {i.left}</li>)}</ul>
          <p className="cell-sub">{t('trip.close.shortHint')}</p>
          <button type="button" style={{ alignSelf: 'flex-start' }} onClick={onBills}><Receipt size={18} aria-hidden="true" />{t('trip.close.enterParchis')}</button>
          <label className="field"><span>{t('trip.close.reason')} *</span>
            <textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={t('trip.close.reasonPh')} /></label>
        </div>
      )}
      {pendingOrders > 0 && <Alert msg={{ kind: 'warn', text: t('trip.close.ordersOpen', { count: pendingOrders }) }} />}
      <div className="row-between total-row"><span>{t('trip.sales')}</span><strong className="num">{formatPaise(sales)}</strong></div>
      <Alert msg={msg} />
      <button type="button" className={left > 0 ? 'danger-solid' : 'primary'} style={{ alignSelf: 'flex-start' }} disabled={busy || (left > 0 && reason.trim().length < 3)} onClick={() => void close()}>
        <ClipboardCheck size={18} aria-hidden="true" />{busy ? t('common.loading') : left > 0 ? t('trip.close.closeShort', { n: left }) : t('trip.closeTrip')}</button>
    </div>
  )
}
