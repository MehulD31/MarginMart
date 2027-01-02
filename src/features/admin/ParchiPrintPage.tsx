import { useMemo, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { FileDown, Printer } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { Alert, Empty, PageHeader, Skeleton } from '../../shared/ui/kit'
import { errorMessage } from '../../shared/ui/errors'
import { useTranslation } from 'react-i18next'
import { bookChecks, bookName, byVehicle, daysIn, dmy, fromApp, loadedOn, mergeBills, type AppSale, inWords, money, pad, shift, toBills, type PrintBill, type SlipRow } from './parchiPrint'
import { todayIST } from './opsData'
import type { TripDetail, TripHistoryRow } from './trips'
// Parchi print (owner, Dec 2026): every scanned parchi of the month, day by day, printed clean on the KD Foods bill template.
// Pick a day on the left (or the whole month) and press Download PDF; the browser's "Save as PDF" makes the file for the accountant.
// Read only: it shows what Scan parchis saved and never changes anything.

function useMonthSlips(month: string) {
  const from = `${month}-01`, to = `${month}-${pad(daysIn(month))}`
  return useQuery({
    queryKey: ['parchi_print', month],
    queryFn: async () => {
      const { data, error } = await supabase.from('scan_slip')
        .select('id, bill_id, bill_no, slip_date, shop_text, shop_roman, total_paise, paid_paise, balance_paise, lines, created_at, scan_batch!inner(day, vehicle)')
        .gte('scan_batch.day', shift(from, -10)).lte('scan_batch.day', shift(to, 10)).limit(5000)
      if (error) throw error
      // every bill entered in the app this month (same list as Sales), plus scanned parchis that never became an app bill
      // counter_sales returns at most 500 bills, newest first, so a whole month comes back cut off: ask one day at a time
      const dayList = Array.from({ length: daysIn(month) }, (_, i) => `${month}-${pad(i + 1)}`)
      const perDay = await Promise.all(dayList.map((d) => supabase.rpc('counter_sales', { p_from: d, p_to: d })))
      const failed = perDay.find((r) => r.error)
      if (failed?.error) throw failed.error
      const full = dayList.find((_, i) => ((perDay[i].data ?? []) as unknown[]).length >= 500)
      if (full) throw new Error(`More than 500 bills on ${dmy(full)}: that day is cut off, tell the developer`)
      const sales = { data: perDay.flatMap((r) => (r.data ?? []) as AppSale[]) }
      // The vehicle of a bill = the loading (trip) it was made on, as the Loading page shows it: every trip of the month, and the bills on each.
      const trips = await supabase.rpc('trip_history', { p_from: shift(from, -1), p_to: to })
      if (trips.error) throw trips.error
      const details = await Promise.all(((trips.data ?? []) as TripHistoryRow[]).map((t) => supabase.rpc('trip_detail', { p_plan: t.id })))
      const onTrip = new Map<string, string>()
      for (const d of details) {
        const td = d.data as TripDetail | null
        if (d.error || !td) continue
        for (const b of td.bills) onTrip.set(b.id, td.plan.vehicle ?? 'No vehicle')
      }
      for (const s of sales.data) { const v = onTrip.get(s.id); if (v) s.vehicle = v }
      const rows = (data ?? []) as unknown as SlipRow[]
      const scanned = toBills(rows, from, to)
      const linkedSlip = new Set(rows.filter((r) => r.bill_id).map((r) => r.id))
      return mergeBills(fromApp((sales.data ?? []) as AppSale[], from, to), scanned, linkedSlip)
    },
  })
}

/** Loadings (route_day_plan) of the month: date -> vehicles that went out that day, as "name (reg no)". */
function useMonthLoads(month: string) {
  const from = `${month}-01`, to = `${month}-${pad(daysIn(month))}`
  return useQuery({
    queryKey: ['parchi_print_loads', month],
    queryFn: async () => {
      const { data, error } = await supabase.from('route_day_plan').select('date, vehicle:vehicle_id(name, reg_no)').gte('date', from).lte('date', to).not('vehicle_id', 'is', null)
      if (error) throw error
      const m = new Map<string, string[]>()
      for (const r of (data ?? []) as unknown as { date: string; vehicle: { name: string; reg_no: string | null } | null }[]) {
        if (!r.vehicle) continue
        const v = r.vehicle.name   // same name Scan parchis saves, so the two can be compared
        m.set(r.date, [...new Set([...(m.get(r.date) ?? []), v])].sort())
      }
      return m
    },
  })
}

/** This month and the 11 before it, newest first: "December 2026" ... */
const monthOptions = () => {
  const [y, m] = todayIST().split('-').map(Number)
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - i, 1))
    return { value: d.toISOString().slice(0, 7), label: d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }) }
  })
}

function Logo() {
  return (
    <svg viewBox="0 0 100 100" width="62" height="62" aria-hidden="true">
      <polygon points="50,4 92,27 92,73 50,96 8,73 8,27" fill="#1f3f7a" />
      <polygon points="50,12 84,31 50,50 16,31" fill="#fff" />
      <polygon points="14,37 46,55 46,87 14,69" fill="#fff" />
      <polygon points="86,37 54,55 54,87 86,69" fill="#fff" />
      <text x="50" y="38" textAnchor="middle" fontSize="20" fontWeight="700" fill="#1f3f7a">K</text>
      <text x="30" y="75" textAnchor="middle" fontSize="20" fontWeight="700" fill="#1f3f7a">D</text>
      <text x="70" y="75" textAnchor="middle" fontSize="20" fontWeight="700" fill="#1f3f7a">F</text>
    </svg>
  )
}

/** The KD Foods bill book page, filled in. */
export function Invoice({ b }: { b: PrintBill }) {
  const rows = Array.from({ length: Math.max(12, b.lines.length) }, (_, i) => b.lines[i])
  return (
    <article className="kd-inv">
      <div className="kd-top"><span>GSTIN : 22CLYPD2589N1ZC</span><u>INVOICE</u><span>Mob.: 9630012636</span></div>
      <div className="kd-head">
        <Logo />
        <div className="kd-name"><strong>KD FOODS</strong><span>Plot No. - 10/C, Heavy Industrial Area,</span><span>Hathkhoj, Bhilai, Distt.-Durg (C.G.) 490023</span></div>
      </div>
      <div className="kd-band">Authorised Distributor of Varun Beverages (Deals in all Pepsi Products)</div>
      <div className="kd-meta">
        <div className="kd-line"><span>No. <b className="kd-no">{b.no}</b></span><span>Date <b>{dmy(b.date)}</b></span></div>
        <div className="kd-line"><span>Shri <b>{b.shop}</b></span></div>
        <div className="kd-line"><span>Add</span><span>Mob.</span></div>
      </div>
      <table className="kd-tab">
        <colgroup><col style={{ width: '9%' }} /><col style={{ width: '48%' }} /><col style={{ width: '11%' }} /><col style={{ width: '12%' }} /><col style={{ width: '20%' }} /></colgroup>
        <thead><tr><th>Sl.</th><th>Description</th><th>Qty.</th><th>Rate</th><th>Amount</th></tr></thead>
        <tbody>
          {rows.map((l, i) => (
            <tr key={i}><td className="c">{i + 1}</td><td>{l?.item ?? ''}</td>
              <td className="c">{l && l.qty !== null ? `${l.qty}${l.unit && l.unit !== 'pc' ? ` ${l.unit}` : ''}` : ''}</td>
              <td className="r">{l && l.rate !== null ? money(l.rate) : ''}</td><td className="r">{l && l.amount !== null ? money(l.amount) : ''}</td></tr>
          ))}
        </tbody>
      </table>
      <div className="kd-foot">
        <div className="kd-words">Words Rs. <b>{inWords(b.total)}</b></div>
        <table className="kd-sum"><tbody>
          <tr><th>Total</th><td>{money(b.total)}</td></tr>
          <tr><th>Paid</th><td>{b.paid ? money(b.paid) : ''}</td></tr>
          <tr><th>Bal.</th><td>{b.balance ? money(b.balance) : ''}</td></tr>
        </tbody></table>
      </div>
      <div className="kd-sign">For, KD Foods</div>
    </article>
  )
}

export default function ParchiPrintPage() {
  const { t } = useTranslation()
  const [month, setMonth] = useState(todayIST().slice(0, 7))
  const [day, setDay] = useState<string | 'all'>('all')
  const [vehicle, setVehicle] = useState('all')
  const [tab, setTab] = useState<'print' | 'books'>('print')
  const q = useMonthSlips(month)
  const all = useMemo(() => q.data ?? [], [q.data])
  const vehicles = useMemo(() => [...new Set(all.map((b) => b.vehicle))].sort(), [all])
  const bills = useMemo(() => (vehicle === 'all' ? all : all.filter((b) => b.vehicle === vehicle)), [all, vehicle])
  const books = useMemo(() => bookChecks(all), [all])
  const loads = useMonthLoads(month).data ?? new Map<string, string[]>()
  const fleetQ = useQuery({ queryKey: ['parchi_print_fleet'], queryFn: async () => {
    const { data, error } = await supabase.from('vehicle').select('name, reg_no').eq('active', true).order('name')
    if (error) throw error
    return (data ?? []) as { name: string; reg_no: string | null }[]
  } })
  const fleet = fleetQ.data ?? []
  const byDay = useMemo(() => {
    const m = new Map<string, PrintBill[]>()
    for (const b of bills) m.set(b.date, [...(m.get(b.date) ?? []), b])
    return m
  }, [bills])
  const shown = day === 'all' ? bills : byDay.get(day) ?? []
  const days = Array.from({ length: daysIn(month) }, (_, i) => `${month}-${pad(i + 1)}`)
  const checks = shown.filter((b) => b.check).length
  // what goes into the PDF: the chosen day, or (Download whole month) every day of the month in date order, each day vehicle by vehicle
  const [printMonth, setPrintMonth] = useState(false)
  const monthInOrder = days.flatMap((d) => byVehicle(byDay.get(d) ?? []).flatMap((g) => g.bills))
  const toPrint = printMonth || day === 'all' ? monthInOrder : byVehicle(shown).flatMap((g) => g.bills)
  const print = (whole: boolean) => {
    const old = document.title
    document.title = `KD Foods parchis ${whole || day === 'all' ? month : dmy(day).replaceAll('/', '-')}${vehicle === 'all' ? '' : ` ${vehicle}`}`   // becomes the PDF file name
    flushSync(() => setPrintMonth(whole))
    window.print()
    document.title = old
    setPrintMonth(false)
  }
  return (
    <div className="stack-lg">
      <PageHeader title="Parchi print" sub="Every bill of the month (entered in the app or scanned), day by day and vehicle by vehicle, on the KD Foods bill. Pick a day, then Download PDF (choose “Save as PDF”) and send it to the accountant."
        actions={<div className="row" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="primary" disabled={!shown.length} onClick={() => print(false)}><FileDown size={18} aria-hidden="true" />{day === 'all' ? 'Download PDF (whole month)' : `Download PDF (${dmy(day)})`}</button>
          {day !== 'all' && <button type="button" disabled={!bills.length} onClick={() => print(true)}><FileDown size={18} aria-hidden="true" />Download whole month ({bills.length} bills)</button>}
        </div>} />
      <div className="row-wrap" style={{ background: '#f2f4f7', padding: 12, borderRadius: 10 }}>
        <label className="stack" style={{ gap: 4 }}><b>Month</b>
          <select value={month} onChange={(e) => { setMonth(e.target.value); setDay('all'); setVehicle('all') }}>
            {monthOptions().map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </label>
        <label className="stack" style={{ gap: 4 }}><b>Day</b>
          <select value={day} onChange={(e) => setDay(e.target.value)}>
            <option value="all">Whole month ({bills.length})</option>
            {days.map((d) => <option key={d} value={d}>{dmy(d)} ({byDay.get(d)?.length ?? 0} bills)</option>)}
          </select>
        </label>
        <label className="stack" style={{ gap: 4 }}><b>Vehicle</b>
          <select value={vehicle} onChange={(e) => setVehicle(e.target.value)}>
            <option value="all">All vehicles</option>
            {[...new Set([...fleet.map((f) => f.name), ...vehicles])].sort().map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
      </div>
      <div className="row" role="tablist" style={{ gap: 8 }}>
        <button type="button" role="tab" aria-selected={tab === 'print'} className={tab === 'print' ? 'primary' : ''} onClick={() => setTab('print')}>Bills</button>
        <button type="button" role="tab" aria-selected={tab === 'books'} className={tab === 'books' ? 'primary' : ''} onClick={() => setTab('books')}>Book check</button>
      </div>
      {q.error && <Alert msg={{ kind: 'error', text: errorMessage(t, q.error) }} />}
      <div className="pp-wrap">
        <nav className="pp-days" aria-label="Days">
          <button type="button" className={day === 'all' ? 'on' : ''} onClick={() => setDay('all')}>Whole month <span>{bills.length}</span></button>
          {days.map((d) => {
            const n = byDay.get(d)?.length ?? 0, loaded = (loads.get(d) ?? []).length > 0
            const open = n > 0 || (tab === 'books' && loaded)
            return <button key={d} type="button" className={day === d ? 'on' : ''} disabled={!open} onClick={() => setDay(d)}
              title={loaded && !n ? 'Vehicles loaded, no parchis scanned' : undefined}>{dmy(d)} <span style={loaded && !n ? { color: '#b42318' } : undefined}>{n || (loaded && tab === 'books' ? '0' : '')}</span></button>
          })}
        </nav>
        <section className="pp-list">
          {tab === 'books' ? (q.isLoading ? <Skeleton rows={4} /> : day === 'all'
            ? <MonthVehicles days={days} byDay={byDay} loads={loads} fleet={fleet} books={books} onDay={setDay} />
            : <DayVehicles bills={shown} loaded={loads.get(day) ?? []} fleet={fleet} />)
          : q.isLoading ? <Skeleton rows={4} /> : !shown.length ? <Empty icon={<Printer size={28} />} title="No bills for this day" /> : (
            <>
              <p className="muted">{shown.length} parchi{shown.length === 1 ? '' : 's'} · total ₹{money(shown.reduce((a, b) => a + b.total, 0))}
                {checks > 0 && <> · <b style={{ color: '#b42318' }}>{checks} to check</b> (items do not add up to the total, fix them in Scan parchis)</>}</p>
              {day !== 'all' && <p className="muted">Loading that day: <b>{(loads.get(day) ?? []).join(', ') || 'no vehicle loaded'}</b></p>}
              {byVehicle(shown).map((g) => (
                <div key={g.vehicle} className="stack">
                  <h3 style={{ margin: '12px 0 0' }}>{g.vehicle} · {g.bills.length} parchi{g.bills.length === 1 ? '' : 's'} · ₹{money(g.total)}</h3>
                  <p className="muted" style={{ margin: 0 }}>Numbers {g.ranges.join(', ')}{g.books.length ? ` · book ${g.books.map(bookName).join(', ')}` : ''}</p>
                  <div className="pp-grid">{g.bills.map((b) => <div key={b.id} className={b.check ? 'pp-card pp-check' : 'pp-card'}><Invoice b={b} /></div>)}</div>
                </div>
              ))}
            </>
          )}
        </section>
      </div>
      {createPortal(<div className="pp-print">{toPrint.map((b) => <Invoice key={b.id} b={b} />)}</div>, document.body)}
      <style>{CSS}</style>
    </div>
  )
}

const CSS = `
.pp-wrap{display:grid;grid-template-columns:170px 1fr;gap:16px;align-items:start}
.pp-days{display:flex;flex-direction:column;gap:2px;position:sticky;top:8px;max-height:80vh;overflow:auto}
.pp-days button{display:flex;justify-content:space-between;padding:6px 10px;border-radius:8px;background:transparent;border:0;text-align:left;cursor:pointer}
.pp-days button.on{background:#1f3f7a;color:#fff}
.pp-days button:disabled{opacity:.4;cursor:default}
.pp-days span{font-weight:600}
.pp-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:16px}
.pp-card{background:#fff;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.15)}
.pp-check{outline:3px solid #f04438}
@media (max-width:700px){.pp-wrap{grid-template-columns:1fr}.pp-days{flex-direction:row;overflow-x:auto;position:static}.pp-days button{white-space:nowrap}}
.pp-print{display:none}
.kd-inv{color:#1f3f7a;font:12px/1.3 Arial,Helvetica,sans-serif;border:1.5px solid #1f3f7a;padding:0;background:#fff;display:flex;flex-direction:column}
.kd-inv b{color:#111;font-weight:600}
.kd-top{display:flex;justify-content:space-between;padding:4px 8px;font-weight:700;font-size:11px}
.kd-head{display:flex;align-items:center;gap:10px;padding:2px 8px 6px}
.kd-name{display:flex;flex-direction:column;align-items:center;flex:1;text-align:center}
.kd-name strong{font-size:28px;letter-spacing:1px;font-weight:900}
.kd-band{border-top:1.5px solid #1f3f7a;border-bottom:1.5px solid #1f3f7a;text-align:center;padding:4px;font-weight:600;font-size:11px}
.kd-meta{padding:8px 8px 4px}
.kd-line{display:flex;justify-content:space-between;gap:10px;font-size:14px;font-weight:600;padding:4px 0;border-bottom:1px dotted #1f3f7a}
.kd-no{color:#c0262d!important;font-size:16px}
.kd-tab{width:100%;border-collapse:collapse;table-layout:fixed}
.kd-tab th,.kd-tab td{border:1px solid #1f3f7a;padding:3px 5px;height:22px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.kd-tab td{color:#111}
.kd-tab th{font-size:13px}
.kd-tab td.c{text-align:center}.kd-tab td.r{text-align:right}
.kd-tab td:first-child{color:#1f3f7a;font-weight:700}
.kd-foot{display:flex;justify-content:space-between;align-items:flex-start}
.kd-words{padding:8px;font-weight:600;flex:1}
.kd-sum{border-collapse:collapse;width:32%}
.kd-sum th,.kd-sum td{border:1px solid #1f3f7a;padding:3px 5px;height:22px}
.kd-sum th{text-align:center;width:40%}.kd-sum td{text-align:right;color:#111;font-weight:600}
.kd-sign{text-align:right;padding:14px 10px 8px;font-weight:700;font-size:14px}
@media print{
  @page{size:A5 portrait;margin:6mm}
  body>*:not(.pp-print){display:none!important}
  .pp-print{display:block!important}
  .pp-print .kd-inv{break-after:page;page-break-after:always;min-height:196mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .pp-print .kd-inv:last-child{break-after:auto;page-break-after:auto}
  .pp-print .kd-tab th,.pp-print .kd-tab td,.pp-print .kd-sum th,.pp-print .kd-sum td{height:7.2mm}
}
`

/** Paper book vs app: one row per bill book seen this month, with the vehicles that had a loading on the days its parchis are dated. */
function BookTable({ books, loads }: { books: ReturnType<typeof bookChecks>; loads: Map<string, string[]> }) {
  if (!books.length) return <Empty icon={<Printer size={28} />} title="No bills this month" />
  const list = (ns: number[]) => (ns.length > 15 ? `${ns.slice(0, 15).join(', ')} … (+${ns.length - 15})` : ns.join(', '))
  return (
    <div className="stack">
      <p className="muted">Each book has 100 pages. <b>Loaded on those days</b>: the vehicles that had a loading on the dates written on this book’s parchis.
        Green = it loaded on every one of those days, so the book is most likely with that vehicle. <b>Missing</b>: numbers between the first and last
        scanned page that are not in the app yet (scan them, or they are cancelled pages). More than one <b>vehicle (scan)</b> means pages were scanned under different vehicles.</p>
      <div className="table-wrap"><table>
        <thead><tr><th>Book</th><th>Bills</th><th>Scanned</th><th>Dates</th><th>Vehicle (scan)</th><th>Loaded on those days</th><th>Missing</th><th>Saved twice</th></tr></thead>
        <tbody>{books.map((b) => {
          const hits = loadedOn(b.days, loads)
          return (
            <tr key={b.book}>
              <td><b>{bookName(b.book)}</b></td><td>{b.from}–{b.to}</td><td>{b.scanned} / 100</td>
              <td>{dmy(b.first)} – {dmy(b.last)}</td>
              <td style={b.vehicles.length > 1 ? { color: '#b42318', fontWeight: 600 } : undefined}>{b.vehicles.join(', ')}{b.vehicles.length > 1 ? ' ⚠' : ''}</td>
              <td>{hits.length ? hits.map((x) => (
                <div key={x.vehicle} style={x.hit === x.of ? { color: '#067647', fontWeight: 600 } : undefined}>{x.vehicle}: {x.hit}/{x.of} days</div>
              )) : '—'}</td>
              <td style={b.missing.length ? { color: '#b42318' } : undefined}>{b.missing.length ? list(b.missing) : '✓ none'}</td>
              <td style={b.twice.length ? { color: '#b42318' } : undefined}>{b.twice.length ? list(b.twice) : '—'}</td>
            </tr>
          )
        })}
        </tbody>
      </table></div>
    </div>
  )
}

type Fleet = { name: string; reg_no: string | null }[]
const vName = (f: Fleet, name: string) => { const v = f.find((x) => x.name === name); return v?.reg_no ? `${name} (${v.reg_no})` : name }
/** Every vehicle (all of the fleet, plus any other name a scan used) in a stable order. */
const allVehicles = (fleet: Fleet, extra: string[]) => [...new Set([...fleet.map((v) => v.name), ...extra])].sort()

/** One day: every vehicle, whether it loaded, and which parchi numbers came in under it. */
function DayVehicles({ bills, loaded, fleet }: { bills: PrintBill[]; loaded: string[]; fleet: Fleet }) {
  const groups = new Map(byVehicle(bills).map((g) => [g.vehicle, g]))
  return (
    <div className="pp-grid">
      {allVehicles(fleet, [...groups.keys(), ...loaded]).map((v) => {
        const g = groups.get(v), went = loaded.includes(v)
        const warn = went !== !!g   // loaded but no parchis, or parchis but no loading
        return (
          <div key={v} className="card stack" style={{ padding: 12, border: `2px solid ${warn ? '#f04438' : g ? '#12b76a' : '#d0d5dd'}`, borderRadius: 10 }}>
            <strong>{vName(fleet, v)}</strong>
            <span>Loading: <b>{went ? 'yes' : 'no'}</b></span>
            <span>Parchis: <b>{g?.bills.length ?? 0}</b>{g ? ` · ₹${money(g.total)}` : ''}</span>
            {g && <span>Numbers: <b>{g.ranges.join(', ')}</b></span>}
            {g && !!g.books.length && <span>Book: <b>{g.books.map(bookName).join(', ')}</b></span>}
            {warn && <span style={{ color: '#b42318' }}>{went ? 'Loaded but no parchis scanned for this day' : 'Parchis scanned but no loading this day'}</span>}
          </div>
        )
      })}
    </div>
  )
}

/** Whole month: one row per day, one column per vehicle: parchi count and numbers, or "loaded, not scanned". Then the book check table. */
function MonthVehicles({ days, byDay, loads, fleet, books, onDay }: { days: string[]; byDay: Map<string, PrintBill[]>; loads: Map<string, string[]>
  fleet: Fleet; books: ReturnType<typeof bookChecks>; onDay: (d: string) => void }) {
  const names = allVehicles(fleet, [...[...byDay.values()].flat().map((b) => b.vehicle), ...[...loads.values()].flat()])
  return (
    <div className="stack-lg">
      <p className="muted">Every day of the month. Red = the vehicle loaded but none of its parchis are scanned for that day (scan them in Scan parchis), or parchis were scanned under a vehicle that did not load.</p>
      <div className="table-wrap"><table>
        <thead><tr><th>Date</th>{names.map((v) => <th key={v}>{vName(fleet, v)}</th>)}</tr></thead>
        <tbody>{days.map((d) => {
          const groups = new Map(byVehicle(byDay.get(d) ?? []).map((g) => [g.vehicle, g])), went = loads.get(d) ?? []
          return (
            <tr key={d}>
              <td><button type="button" className="link" onClick={() => onDay(d)}>{dmy(d)}</button></td>
              {names.map((v) => {
                const g = groups.get(v), l = went.includes(v)
                if (!g && !l) return <td key={v} className="muted">—</td>
                if (!g) return <td key={v} style={{ color: '#b42318' }}>loaded, 0 scanned</td>
                return <td key={v} style={!l ? { color: '#b42318' } : undefined}><b>{g.bills.length}</b> · {g.ranges.join(', ')}{!l ? ' (no loading)' : ''}</td>
              })}
            </tr>
          )
        })}</tbody>
      </table></div>
      <h3 style={{ margin: 0 }}>Books</h3>
      <BookTable books={books} loads={loads} />
    </div>
  )
}