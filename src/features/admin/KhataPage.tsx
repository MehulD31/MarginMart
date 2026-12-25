import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { BookOpen, IndianRupee, Phone, Wallet } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { must, mustAll, useRoutes, type Shop } from '../../shared/api/db'
import { useAuth } from '../../shared/api/auth'
import { formatPaise, rupeesToPaise } from '../../shared/money'
import { useCreditStatus, useLedger, type LedgerEntry } from '../../shared/ledger'
import { errorMessage } from '../../shared/ui/errors'
import { useDraft, useRemembered } from '../../shared/ui/draft'
import { DraftNote } from '../../shared/ui/DraftNote'
import { Alert, Empty, PageHeader, Sheet, Skeleton, type Msg } from '../../shared/ui/kit'
import { BalanceCards, LedgerList } from '../../shared/ui/Khata'
import { Pager } from '../../shared/ui/Pager'
import { usePaged } from '../../shared/ui/paging'
import { MONEY_KEYS, useMoneyPayments } from './money'
import { PaidIntoSelect } from './PaidIntoSelect'
import { chequeProblem, emptyCheque, type ChequeDraft, type PayMode } from './cheque'
import { ChequeFields } from './ChequeFields'

interface Row { shop: Shop; balance: number; overdue: number; lastPay: string | null }

const useKhata = () => useQuery({
  queryKey: ['khata-list'],
  queryFn: async (): Promise<Row[]> => {
    const [shops, bal] = await Promise.all([
      mustAll<Shop>((a, b) => supabase.from('shop').select('*').order('name').order('id').range(a, b)),
      mustAll<{ shop_id: string; balance_paise: number; overdue_paise: number; last_payment_at: string | null }>((a, b) => supabase.from('v_shop_balance').select('*').order('shop_id').range(a, b)),
    ])
    const b = new Map(bal.map((x) => [x.shop_id, x]))
    return shops.map((s) => ({ shop: s, balance: b.get(s.id)?.balance_paise ?? 0, overdue: b.get(s.id)?.overdue_paise ?? 0, lastPay: b.get(s.id)?.last_payment_at ?? null }))
  },
})

type Filter = 'due' | 'day' | 'overdue' | 'all' | 'received'
interface OpenItem { shop_id: string; shop: string; at: string; kind: string; label: string; charge_paise: number; remaining_paise: number; paid_paise: number; days: number; cash_sale_id: string | null }
const useOpenItems = (shop?: string) => useQuery({
  queryKey: ['khata-open', shop ?? 'all'],
  queryFn: () => must<OpenItem[]>(supabase.rpc('khata_open_items', { p_shop: shop ?? null })),
})
const istDay = (shift = 0) => { const d = new Date(Date.now() + shift * 86400000); return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) }

interface PayDraft { action: string; mode: PayMode; account: string; amount: string; ref: string; note: string; cheque?: ChequeDraft }
export default function KhataPage() {
  const { t } = useTranslation()
  const list = useKhata()
  const routes = useRoutes()
  const [filter, setFilter] = useRemembered<Filter>('view:khata:filter', 'due')
  const [q, setQ] = useRemembered('view:khata:q', '')
  const [open, setOpen] = useState<Shop | null>(null)
  const [span, setSpan] = useRemembered<'0' | '7' | '30'>('view:khata:span', '0')
  const routeName = new Map(routes.data?.map((r) => [r.id, r.name]))
  const rows = useMemo(() => (list.data ?? [])
    .filter((r) => filter === 'all' || (filter === 'due' ? r.balance > 0 : r.overdue > 0))
    .filter((r) => !q || `${r.shop.name} ${r.shop.phone ?? ''}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => b.overdue - a.overdue || b.balance - a.balance), [list.data, filter, q])
  const totals = (list.data ?? []).reduce((a, r) => ({ due: a.due + Math.max(0, r.balance), overdue: a.overdue + r.overdue, adv: a.adv + Math.max(0, -r.balance) }), { due: 0, overdue: 0, adv: 0 })

  const pg = usePaged(rows)
  return (
    <section className="stack-lg">
      <PageHeader title={t('khata.title')} sub={t('khata.adminSub')} />
      <div className="stats">
        <div className="stat kpi kpi-amber"><span className="kpi-icon" aria-hidden="true"><IndianRupee size={18} /></span><div className="label">{t('khata.totalDue')}</div><div className="value num">{formatPaise(totals.due)}</div></div>
        <div className="stat kpi kpi-amber"><span className="kpi-icon" aria-hidden="true"><Wallet size={18} /></span><div className="label">{t('khata.overdue')}</div><div className="value num">{formatPaise(totals.overdue)}</div></div>
        <div className="stat kpi kpi-green"><span className="kpi-icon" aria-hidden="true"><Wallet size={18} /></span><div className="label">{t('khata.advances')}</div><div className="value num">{formatPaise(totals.adv)}</div></div>
      </div>
      <input type="search" aria-label={t('shops.searchLabel')} placeholder={t('shops.searchLabel')} value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 420 }} />
      <div className="segmented" role="tablist" aria-label={t('khata.title')} style={{ flexWrap: 'wrap' }}>
        {(['due', 'day', 'overdue', 'all', 'received'] as const).map((f) => <button key={f} type="button" role="tab" className="btn-sm" aria-selected={filter === f} onClick={() => setFilter(f)}>{t(`khata.filter.${f}`)}</button>)}
      </div>
      {filter === 'day' ? <DayView shops={list.data ?? []} q={q} onOpen={setOpen} /> : filter === 'received' ? <Received span={Number(span)} setSpan={(n) => setSpan(String(n) as '0' | '7' | '30')} q={q} /> : list.isLoading ? <Skeleton rows={4} /> : rows.length === 0 ? (
        <div className="card"><Empty icon={<BookOpen size={26} />} title={t('khata.nothingDue')} /></div>
      ) : (
        <div className="table-wrap"><table className="table-stack">
          <thead><tr><th scope="col">{t('shops.name')}</th><th scope="col">{t('khata.due')}</th><th scope="col">{t('khata.overdue')}</th><th scope="col"><span className="sr-only">{t('common.actions')}</span></th></tr></thead>
          <tbody>{pg.rows.map((r) => (
            <tr key={r.shop.id}>
              <td className="lead"><div className="cell-title">{r.shop.name}</div><div className="cell-sub">{routeName.get(r.shop.route_id)}{r.lastPay ? ` · ${t('khata.lastPaid', { date: new Date(r.lastPay).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) })}` : ''}</div></td>
              <td data-label={t('khata.due')} className="num"><strong>{r.balance < 0 ? `${t('khata.advance')} ${formatPaise(-r.balance)}` : formatPaise(r.balance)}</strong></td>
              <td data-label={t('khata.overdue')} className="num">{r.overdue > 0 ? <span className="badge badge-red">{formatPaise(r.overdue)}</span> : '—'}</td>
              <td className="actions">
                {r.shop.phone && <a className="button btn-sm" href={`tel:+91${r.shop.phone}`} aria-label={`${t('shops.call')} ${r.shop.name}`}><Phone size={16} aria-hidden="true" /></a>}
                <button type="button" className="btn-sm" onClick={() => setOpen(r.shop)}>{t('khata.open')}</button>
              </td>
            </tr>))}
          </tbody>
        </table><Pager p={pg} /></div>
      )}
      <Sheet open={!!open} wide title={open?.name} onClose={() => setOpen(null)}>
        {open && <ShopKhata shop={open} />}
      </Sheet>
    </section>
  )
}

const dayKey = (at: string) => new Date(at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const dayLabel = (day: string, long = false) => new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', long ? { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short' })

/** Pick a day at the top and see which shops still owe money from that day's bills. */
function DayView({ shops, q, onOpen }: { shops: Row[]; q: string; onOpen: (s: Shop) => void }) {
  const { t } = useTranslation()
  const items = useOpenItems()
  const [range, setRange] = useState<{ from: string; to: string } | null>(null)
  const data = items.data ?? []
  const totals = new Map<string, number>()
  for (const i of data) totals.set(dayKey(i.at), (totals.get(dayKey(i.at)) ?? 0) + i.remaining_paise)
  const days = [...totals.keys()].sort().reverse()
  const latest = days[0] ?? istDay(0)
  const from = range?.from ?? latest, to = range?.to ?? latest
  const single = from === to
  const setFrom = (v: string) => v && setRange({ from: v, to: v > to ? v : to })
  const setTo = (v: string) => v && setRange({ from: v < from ? v : from, to: v })
  const preset = (n: number) => setRange({ from: istDay(-n), to: istDay(0) })
  const shopById = new Map(shops.map((r) => [r.shop.id, r.shop]))
  const per = new Map<string, { shop_id: string; name: string; due: number; bills: OpenItem[] }>()
  for (const i of data.filter((x) => { const k = dayKey(x.at); return k >= from && k <= to })) {
    const e = per.get(i.shop_id) ?? { shop_id: i.shop_id, name: i.shop, due: 0, bills: [] }
    e.due += i.remaining_paise; e.bills.push(i); per.set(i.shop_id, e)
  }
  const rows = [...per.values()].filter((r) => !q || r.name.toLowerCase().includes(q.toLowerCase())).sort((a, b) => b.due - a.due)
  const total = rows.reduce((a, r) => a + r.due, 0)
  if (items.isLoading) return <Skeleton rows={4} />
  return (
    <div className="stack" data-testid="day-view">
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field"><span>{t('khata.openBills.from')}</span><input type="date" value={from} max={istDay(0)} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="field"><span>{t('khata.openBills.to')}</span><input type="date" value={to} max={istDay(0)} onChange={(e) => setTo(e.target.value)} /></label>
        {[7, 30].map((n) => <button key={n} type="button" className="btn-sm" onClick={() => preset(n)}>{t('khata.received.span' + n)}</button>)}
      </div>
      <div className="segmented" role="tablist" aria-label={t('khata.openBills.pickDay')} style={{ overflowX: 'auto', flexWrap: 'nowrap' }}>
        {days.slice(0, 14).map((d) => <button key={d} type="button" role="tab" className="btn-sm" aria-selected={single && d === from} onClick={() => setRange({ from: d, to: d })} style={{ whiteSpace: 'nowrap' }}>{dayLabel(d)} · {formatPaise(totals.get(d) ?? 0)}</button>)}
      </div>
      <div className="stat kpi kpi-amber"><span className="kpi-icon" aria-hidden="true"><IndianRupee size={18} /></span><div className="label">{single ? dayLabel(from, true) : `${dayLabel(from)} → ${dayLabel(to)}`} · {t('khata.openBills.dayTotal')}</div><div className="value num" data-testid="day-total">{formatPaise(total)}</div><div className="cell-sub">{t('khata.openBills.shops', { n: rows.length })}</div></div>
      {rows.length === 0 ? <div className="card"><Empty icon={<BookOpen size={26} />} title={t('khata.openBills.noneDay')} /></div> : (
        <div className="card card-flush"><ul className="plain-list">{rows.map((r) => (
          <li key={r.shop_id} className="row-between" style={{ gap: 12, padding: '12px 16px', alignItems: 'flex-start' }}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="cell-title" style={{ overflowWrap: 'anywhere' }}>{r.name}</div>
              <div className="cell-sub">{r.bills.map((b) => b.label).join(', ')}</div>
            </div>
            <strong className="num">{formatPaise(r.due)}</strong>
            {shopById.get(r.shop_id) && <button type="button" className="btn-sm" onClick={() => onOpen(shopById.get(r.shop_id)!)}>{t('khata.open')}</button>}
          </li>))}</ul></div>)}
    </div>
  )
}

/** Every payment that came in (at the bill or later on the Khata), newest first. */
function Received({ span, setSpan, q }: { span: number; setSpan: (n: number) => void; q: string }) {
  const { t } = useTranslation()
  const pay = useMoneyPayments(istDay(-span), istDay(0))
  const rows = (pay.data ?? []).filter((p) => !q || p.shop.toLowerCase().includes(q.toLowerCase()))
  const sum = rows.reduce((a, p) => a + p.amount_paise, 0)
  const pg = usePaged(rows)
  return (
    <div className="stack">
      <div className="segmented" role="tablist" aria-label={t('khata.received.period')} style={{ flexWrap: 'wrap' }}>
        {[0, 7, 30].map((n) => <button key={n} type="button" role="tab" className="btn-sm" aria-selected={span === n} onClick={() => setSpan(n)}>{t(`khata.received.span${n}`)}</button>)}
      </div>
      <div className="stat kpi kpi-green"><span className="kpi-icon" aria-hidden="true"><Wallet size={18} /></span><div className="label">{t('khata.received.total')}</div><div className="value num" data-testid="received-total">{formatPaise(sum)}</div></div>
      {pay.isLoading ? <Skeleton rows={4} /> : rows.length === 0 ? <div className="card"><Empty icon={<BookOpen size={26} />} title={t('khata.received.none')} /></div> : (
        <div className="card card-flush"><ul className="plain-list" data-testid="received-list">{pg.rows.map((p) => (
          <li key={p.kind + p.ref_id} className="row-between" style={{ gap: 12, padding: '12px 16px', alignItems: 'flex-start' }}>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="cell-title" style={{ overflowWrap: 'anywhere' }}>{p.shop}</div>
              <div className="cell-sub">{p.kind === 'counter_sale' ? t('khata.received.atBill', { n: p.number }) : t('khata.received.later')} · {p.mode === 'upi' ? 'UPI' : p.mode === 'cheque' ? t('cheque.mode') : t('driver.cash')}{p.account && p.account_kind !== 'cash' ? ` · ${p.account}` : ''}</div>
              <div className="cell-sub">{new Date(p.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</div>
            </div>
            <strong className="num">{formatPaise(p.amount_paise)}</strong>
          </li>))}</ul><Pager p={pg} /></div>)}
    </div>
  )
}

function OpenBills({ shopId }: { shopId: string }) {
  const { t } = useTranslation()
  const items = useOpenItems(shopId)
  if (!items.data?.length) return null
  // Group the unpaid bills by the (IST) day they were made, oldest day first, with each day's due on top.
  const byDay = new Map<string, OpenItem[]>()
  for (const i of [...items.data].sort((a, b) => a.at.localeCompare(b.at))) {
    const k = new Date(i.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    byDay.set(k, [...(byDay.get(k) ?? []), i])
  }
  return (
    <div className="card stack" data-testid="open-bills">
      <h2>{t('khata.openBills.title')}</h2>
      <p className="muted">{t('khata.openBills.hint')}</p>
      {[...byDay.entries()].map(([day, list]) => {
        const sum = list.reduce((a, i) => a + i.remaining_paise, 0)
        const days = Math.max(...list.map((i) => i.days))
        return (
          <div key={day} className="stack" data-testid="open-day">
            <div className="row-between" style={{ gap: 8, alignItems: 'baseline' }}>
              <div><div className="cell-title">{new Date(`${day}T12:00:00+05:30`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</div>
                <div className="cell-sub">{t('khata.openBills.days', { n: days })} · {t('khata.openBills.bills', { n: list.length })}</div></div>
              <span className={`badge ${days > 7 ? 'badge-red' : 'badge-amber'}`}>{t('khata.openBills.dayDue', { a: formatPaise(sum) })}</span>
            </div>
            <ul className="plain-list">{list.map((i) => (
              <li key={(i.cash_sale_id ?? i.label) + i.at} className="row-between" style={{ gap: 8, alignItems: 'flex-start' }}>
                <div><div className="cell-title">{i.label}</div>
                  <div className="cell-sub">{i.paid_paise > 0 ? t('khata.openBills.paidOf', { p: formatPaise(i.paid_paise), t: formatPaise(i.charge_paise) }) : formatPaise(i.charge_paise)}</div></div>
                <strong className="num">{formatPaise(i.remaining_paise)}</strong>
              </li>))}</ul>
          </div>)
      })}
    </div>
  )
}

function ShopKhata({ shop }: { shop: Shop }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const { profile } = useAuth()
  const isAdmin = profile?.role === 'admin'
  const status = useCreditStatus(shop.id)
  const ledger = useLedger(shop.id)
  // The payment being typed for this shop is kept until it is saved. Its action id is kept too, so if a save was cut off and you
  // tap Save again after reopening, the server still counts that payment only once.
  const freshPay = (): PayDraft => ({ action: crypto.randomUUID(), mode: 'cash', account: '', amount: '', ref: '', note: '' })
  const draft = useDraft<PayDraft>(`khata-pay:${shop.id}`, freshPay)
  const { mode, account, amount, ref, note } = draft.value
  const upd = <K extends keyof PayDraft>(k: K) => (v: PayDraft[K]) => draft.set((p) => ({ ...p, [k]: v }))
  const setMode = upd('mode'), setAccount = upd('account'), setAmount = upd('amount'), setRef = upd('ref'), setNote = upd('note')
  const [voiding, setVoiding] = useState<LedgerEntry | null>(null)
  const [reason, setReason] = useState('')
  const [opening, setOpening] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const refresh = () => ['ledger', 'credit-status', 'khata-list', 'khata-open', ...MONEY_KEYS].forEach((k) => void qc.invalidateQueries({ queryKey: [k] }))

  const run = async (fn: () => PromiseLike<{ error: unknown }>, ok: string) => {
    setBusy(true); setMsg(null)
    const { error } = await fn()
    setBusy(false)
    if (error) setMsg({ kind: 'error', text: errorMessage(t, error) }); else { setMsg({ kind: 'success', text: ok }); refresh() }
    return !error
  }
  const paise = rupeesToPaise(Number(amount) || 0)
  // Cheque (owner, 14 Dec 2026): the khata goes down now; the Cheques page follows it until it clears (a bounce puts it back)
  const today = istDay()
  const cheque = draft.value.cheque ?? emptyCheque(today)
  const chequeBad = mode === 'cheque' ? chequeProblem(cheque, today) : null
  const pay = async () => {
    const call = mode === 'cheque'
      ? () => supabase.rpc('cheque_receive', { p_action: draft.value.action, p_shop: shop.id, p_amount: paise, p_no: cheque.no.trim(), p_bank: cheque.bank.trim(),
        p_date: cheque.date, p_party: cheque.party.trim() || null, p_note: note || null, p_cash_sale: null })
      : () => supabase.rpc('record_payment_into', { p_action_id: draft.value.action, p_shop_id: shop.id, p_mode: mode, p_amount_paise: paise, p_upi_ref: ref || null, p_note: note || null, p_account: account || null })
    if (await run(call, t(mode === 'cheque' ? 'cheque.saved' : 'khata.paymentSaved'))) {
      void qc.invalidateQueries({ queryKey: ['cheques'] })
      draft.discard(freshPay())
    }
  }

  return (
    <div className="stack-lg">
      <BalanceCards status={status.data} />
      <OpenBills shopId={shop.id} />
      <Alert msg={msg} />
      <div className="card stack">
        <h2>{t('khata.recordPayment')}</h2>
        <DraftNote show={draft.restored} onFresh={() => draft.discard(freshPay())} />
        <fieldset className="days"><legend className="sr-only">{t('driver.payMode')}</legend>
          {(['cash', 'upi', 'cheque'] as const).map((m) => <label key={m} className="day-toggle"><input type="radio" name="kmode" checked={mode === m} onChange={() => setMode(m)} data-testid={`kmode-${m}`} />
            <span>{m === 'cash' ? t('driver.cash') : m === 'upi' ? 'UPI' : t('cheque.mode')}</span></label>)}
        </fieldset>
        <div className="form-grid">
          <label className="field"><span>{mode === 'cheque' ? t('cheque.amount') : t('driver.amountReceived')}</span><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} /></label>
          {mode === 'upi' ? <label className="field"><span>{t('driver.upiRef')}</span><input maxLength={40} value={ref} onChange={(e) => setRef(e.target.value)} /></label>
            : <label className="field"><span>{t('khata.note')} <span className="hint">({t('common.optional')})</span></span><input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></label>}
          {mode !== 'cheque' && <PaidIntoSelect value={account} mode={mode} onChange={setAccount} id="khata-paid-into" />}
        </div>
        {mode === 'cheque' && <ChequeFields value={cheque} onChange={(c) => draft.set((p) => ({ ...p, cheque: { ...(p.cheque ?? emptyCheque(today)), ...c } }))} shopId={shop.id} today={today} showErrors={paise > 0} />}
        <div className="row"><button type="button" className="primary" disabled={busy || paise <= 0 || !!chequeBad} onClick={() => void pay()}>
          {mode === 'cheque' ? t('cheque.save', { amount: formatPaise(paise) }) : t('driver.saveCollection', { amount: formatPaise(paise) })}</button></div>
      </div>
      {isAdmin && (
        <details className="card">
          <summary className="cell-title" style={{ cursor: 'pointer' }}>{t('khata.openingTitle')}</summary>
          <div className="stack" style={{ marginTop: 12 }}>
            <p className="muted">{t('khata.openingHint')}</p>
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <label className="field grow"><span>{t('khata.openingAmount')}</span><input inputMode="decimal" value={opening} onChange={(e) => setOpening(e.target.value.replace(/[^\d.-]/g, ''))} /></label>
              <button type="button" disabled={busy || !Number(opening)} onClick={() => void run(() => supabase.rpc('set_opening_balance', { p_shop_id: shop.id, p_amount_paise: rupeesToPaise(Number(opening)) }), t('khata.openingSaved')).then((ok) => ok && setOpening(''))}>{t('common.save')}</button>
            </div>
          </div>
        </details>
      )}
      <h2>{t('khata.entries')}</h2>
      <LedgerList entries={ledger.data} loading={ledger.isLoading} onVoid={isAdmin ? setVoiding : undefined} />
      <Sheet open={!!voiding} title={t('khata.voidTitle')} onClose={() => setVoiding(null)}>
        {voiding && <div className="stack">
          <p className="muted">{t('khata.voidHint', { amount: formatPaise(Math.abs(voiding.amount_paise)) })}</p>
          <label className="field"><span>{t('khata.voidReason')}</span><input maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <div className="sheet-foot">
            <button type="button" onClick={() => setVoiding(null)}>{t('common.cancel')}</button>
            <button type="button" className="danger-solid" disabled={busy || !reason.trim()} onClick={() => void run(() => supabase.rpc('void_ledger_entry', { p_entry_id: voiding.id, p_reason: reason.trim() }), t('khata.voidDone')).then((ok) => { if (ok) { setVoiding(null); setReason('') } })}>{t('khata.void')}</button>
          </div>
        </div>}
      </Sheet>
    </div>
  )
}
