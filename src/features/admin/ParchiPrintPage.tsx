import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { FileDown, Printer } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { Alert, Empty, PageHeader, Skeleton } from '../../shared/ui/kit'
import { errorMessage } from '../../shared/ui/errors'
import { useTranslation } from 'react-i18next'
import { daysIn, dmy, inWords, money, pad, shift, toBills, type PrintBill, type SlipRow } from './parchiPrint'
import { todayIST } from './opsData'
// Parchi print (owner, Dec 2026): every scanned parchi of the month, day by day, printed clean on the KD Foods bill template.
// Pick a day on the left (or the whole month) and press Download PDF; the browser's "Save as PDF" makes the file for the accountant.
// Read only: it shows what Scan parchis saved and never changes anything.

function useMonthSlips(month: string) {
  const from = `${month}-01`, to = `${month}-${pad(daysIn(month))}`
  return useQuery({
    queryKey: ['parchi_print', month],
    queryFn: async () => {
      const { data, error } = await supabase.from('scan_slip')
        .select('id, bill_no, slip_date, shop_text, shop_roman, total_paise, paid_paise, balance_paise, lines, created_at, scan_batch!inner(day)')
        .gte('scan_batch.day', shift(from, -10)).lte('scan_batch.day', shift(to, 10)).limit(5000)
      if (error) throw error
      return toBills((data ?? []) as unknown as SlipRow[], from, to)
    },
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
  const q = useMonthSlips(month)
  const bills = useMemo(() => q.data ?? [], [q.data])
  const byDay = useMemo(() => {
    const m = new Map<string, PrintBill[]>()
    for (const b of bills) m.set(b.date, [...(m.get(b.date) ?? []), b])
    return m
  }, [bills])
  const shown = day === 'all' ? bills : byDay.get(day) ?? []
  const days = Array.from({ length: daysIn(month) }, (_, i) => `${month}-${pad(i + 1)}`)
  const checks = shown.filter((b) => b.check).length
  const print = () => {
    const old = document.title
    document.title = `KD Foods parchis ${day === 'all' ? month : dmy(day).replaceAll('/', '-')}`   // becomes the PDF file name
    window.print()
    document.title = old
  }
  return (
    <div className="stack-lg">
      <PageHeader title="Parchi print" sub="Scanned parchis day by day on the KD Foods bill. Pick a day, then Download PDF (choose “Save as PDF”) and send it to the accountant."
        actions={<button type="button" className="primary" disabled={!shown.length} onClick={print}><FileDown size={18} aria-hidden="true" />Download PDF</button>} />
      <label className="row" style={{ gap: 8 }}>Month
        <input type="month" value={month} onChange={(e) => { if (e.target.value) { setMonth(e.target.value); setDay('all') } }} />
      </label>
      {q.error && <Alert msg={{ kind: 'error', text: errorMessage(t, q.error) }} />}
      <div className="pp-wrap">
        <nav className="pp-days" aria-label="Days">
          <button type="button" className={day === 'all' ? 'on' : ''} onClick={() => setDay('all')}>Whole month <span>{bills.length}</span></button>
          {days.map((d) => {
            const n = byDay.get(d)?.length ?? 0
            return <button key={d} type="button" className={day === d ? 'on' : ''} disabled={!n} onClick={() => setDay(d)}>{dmy(d)} <span>{n || ''}</span></button>
          })}
        </nav>
        <section className="pp-list">
          {q.isLoading ? <Skeleton rows={4} /> : !shown.length ? <Empty icon={<Printer size={28} />} title="No scanned parchis for this day" /> : (
            <>
              <p className="muted">{shown.length} parchi{shown.length === 1 ? '' : 's'} · total ₹{money(shown.reduce((a, b) => a + b.total, 0))}
                {checks > 0 && <> · <b style={{ color: '#b42318' }}>{checks} to check</b> (items do not add up to the total, fix them in Scan parchis)</>}</p>
              <div className="pp-grid">{shown.map((b) => <div key={b.id} className={b.check ? 'pp-card pp-check' : 'pp-card'}><Invoice b={b} /></div>)}</div>
            </>
          )}
        </section>
      </div>
      {createPortal(<div className="pp-print">{shown.map((b) => <Invoice key={b.id} b={b} />)}</div>, document.body)}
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
