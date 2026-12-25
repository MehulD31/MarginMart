import { useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, FileUp, Landmark, RotateCcw, Undo2, X } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { must, mustAll } from '../../shared/api/db'
import { formatPaise } from '../../shared/money'
import { errorMessage } from '../../shared/ui/errors'
import { useConfirm } from '../../shared/ui/confirm'
import { usePaged } from '../../shared/ui/paging'
import { Pager } from '../../shared/ui/Pager'
import { Alert, Empty, PageHeader, Skeleton, type Msg } from '../../shared/ui/kit'
import { MONEY_KEYS } from './money'
import { CHEQUE_KEYS } from './cheque'
import { ACCOUNTS, linesFromRows, looksLikeCheque, parseCsv, suggestShop, billHint, type BankAccount, type BillLite } from './bankStatement'
import { pdfToRows } from './pdfStatement'
import { todayIST } from './opsData'

// Bank statement (owner, 19 Dec 2026): upload each bank account's statement every ~5 days. Credits that look like cheques are matched to
// the shop that paid, and after the owner confirms, that shop's khata goes down. The first upload of each account is the clean-up of
// every cheque received before this page existed. Nothing changes a khata until "Strike off" is confirmed.
interface Line { id: string; account: BankAccount; txn_date: string; narration: string; ref: string; cheque_no: string | null; credit_paise: number
  status: 'new' | 'applied' | 'ignored'; shop_id: string | null; applied_at: string | null }
interface Statement { id: string; account: BankAccount; file_name: string; date_from: string | null; date_to: string | null; lines: number; new_lines: number; created_at: string }
interface ShopRow { id: string; name: string; owner_name: string | null; locality: string | null; code: string | null }
type View = 'match' | 'done' | 'ignored'
type Pick = { text: string; on: boolean }

const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
const KEYS = ['bank-lines', 'bank-statements', 'khata-list', 'khata-open', 'ledger', 'credit-status', ...CHEQUE_KEYS, ...MONEY_KEYS]

async function sha256(buf: ArrayBuffer) {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** One file to credit lines. PDF (bank statement), Excel (.xlsx) and CSV are read; anything else says what to do. */
async function readStatement(file: File) {
  const name = file.name.toLowerCase()
  if (name.endsWith('.xls')) throw new Error('Old .xls files are not read. Open it in Excel and Save As .xlsx (or CSV), then upload again.')
  const buf = await file.arrayBuffer()
  let sheets: unknown[][][]
  if (name.endsWith('.xlsx')) {
    const ExcelJS = (await import('exceljs')).default
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buf)
    sheets = wb.worksheets.map((ws) => {
      const rows: unknown[][] = []
      ws.eachRow({ includeEmpty: false }, (row) => {
        rows.push((row.values as unknown[]).slice(1).map((v) => {
          if (v && typeof v === 'object' && !(v instanceof Date)) {
            const o = v as { result?: unknown; richText?: { text: string }[]; text?: string }
            return o.result ?? o.richText?.map((x) => x.text).join('') ?? o.text ?? ''
          }
          return v
        }))
      })
      return rows
    })
  } else if (name.endsWith('.pdf')) {
    const pdfjs = await import('pdfjs-dist')
    pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
    sheets = [await pdfToRows(buf, pdfjs)]
  } else sheets = [parseCsv(new TextDecoder('utf-8').decode(buf))]
  for (const rows of sheets) { const r = linesFromRows(rows); if (r.found) return { ...r, hash: await sha256(buf) } }
  throw new Error('Could not find the columns. The file needs a Date column and a Deposit / Credit column (or Amount with Dr/Cr).')
}

export default function BankPage() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [msg, setMsg] = useState<Msg>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [view, setView] = useState<View>('match')
  const [showAll, setShowAll] = useState(false)
  const [picks, setPicks] = useState<Record<string, Pick>>({})
  const files = useRef<Record<string, HTMLInputElement | null>>({})

  const lines = useQuery({ queryKey: ['bank-lines'], queryFn: () => must<Line[]>(supabase.from('bank_line').select('*').order('txn_date', { ascending: false }).range(0, 4999)) })
  const stmts = useQuery({ queryKey: ['bank-statements'], queryFn: () => must<Statement[]>(supabase.from('bank_statement').select('*').order('created_at', { ascending: false }).limit(30)) })
  const shops = useQuery({ queryKey: ['bank-shops'], queryFn: async () => ({
    shops: await mustAll<ShopRow>((a, b) => supabase.from('shop').select('id, name, owner_name, locality, code').order('name').order('id').range(a, b)),
    due: await must<{ shop_id: string; balance_paise: number }[]>(supabase.from('v_shop_balance').select('shop_id, balance_paise')) }) })

  const bills = useQuery({ queryKey: ['bank-bills'], queryFn: () => must<BillLite[]>(supabase.from('cash_sale').select('id, number, shop_id, total_paise, cash_in_paise, payment_mode, created_at')
    .is('voided_at', null).gte('created_at', new Date(Date.now() - 150 * 864e5).toISOString()).range(0, 4999)) })
  const shopList = useMemo(() => shops.data?.shops ?? [], [shops.data])
  const dueBy = useMemo(() => new Map((shops.data?.due ?? []).map((d) => [d.shop_id, Number(d.balance_paise)])), [shops.data])
  const label = useMemo(() => {
    const dup = new Map<string, number>(); for (const s of shopList) dup.set(s.name, (dup.get(s.name) ?? 0) + 1)
    return new Map(shopList.map((s) => [s.id, `${s.name}${s.locality ? ` · ${s.locality}` : ''}${(dup.get(s.name) ?? 0) > 1 ? ` · #${s.code ?? s.id.slice(0, 4)}` : ''}`]))
  }, [shopList])
  const idOf = useMemo(() => new Map([...label].map(([id, l]) => [l.toLowerCase(), id])), [label])

  const all = lines.data ?? []
  const isChq = (l: Line) => !!l.cheque_no || looksLikeCheque(l.narration, l.ref)
  const open = all.filter((l) => l.status === 'new')
  const shown = open.filter((l) => showAll || isChq(l))
  const hidden = open.length - shown.length
  const list = view === 'match' ? shown : all.filter((l) => l.status === (view === 'done' ? 'applied' : 'ignored'))
  const pg = usePaged(list, 25)

  const billsBy = useMemo(() => { const m = new Map<string, BillLite[]>(); for (const b of bills.data ?? []) m.set(b.shop_id, [...(m.get(b.shop_id) ?? []), b]); return m }, [bills.data])
  const sug = useMemo(() => new Map(open.map((l) => [l.id, suggestShop(l.narration, l.credit_paise, shopList, dueBy, billsBy, l.txn_date)])), [open, shopList, dueBy, billsBy])
  /** For the shop picked on a line: a bill of exactly this amount that is still unpaid (this cheque pays it) or was already saved as paid. */
  const hintOf = (l: Line, sid: string | null) => (sid ? billHint(billsBy.get(sid), l.credit_paise, l.txn_date, dueBy.get(sid) ?? 0) : null)
  const pickOf = (l: Line): Pick => {
    if (picks[l.id]) return picks[l.id]
    const s = sug.get(l.id)
    return s?.confident ? { text: label.get(s.shopId) ?? '', on: true } : { text: '', on: false }
  }
  const setPick = (id: string, p: Partial<Pick>) => setPicks((x) => ({ ...x, [id]: { ...({ text: '', on: false } as Pick), ...x[id], ...p } }))
  const refresh = () => KEYS.forEach((k) => void qc.invalidateQueries({ queryKey: [k] }))

  const upload = async (account: BankAccount, file: File | undefined) => {
    if (!file) return
    setMsg(null); setBusy(account)
    try {
      const r = await readStatement(file)
      if (!r.lines.length) { setMsg({ kind: 'warn', text: 'No credit lines found in this file.' }); return }
      const n = r.bounced.length
      const back = n ? ` ${n} cheque${n > 1 ? 's' : ''} came back (rejected) and ${n > 1 ? 'were' : 'was'} left out: ${r.bounced.map((b) => `${formatPaise(b.creditPaise)} ${b.narration.split('/')[1] ?? ''}`).join(', ')}. Take that cheque again from the shop.` : ''
      const res = await must<{ repeat: boolean; lines: number; new_lines: number }>(supabase.rpc('bank_import', {
        p_account: account, p_file_name: file.name, p_file_hash: r.hash,
        p_lines: r.lines.map((l) => ({ date: l.date, narration: l.narration, ref: l.ref, cheque_no: l.chequeNo, credit_paise: l.creditPaise, key: l.key })) }))
      setMsg(res.repeat ? { kind: 'warn', text: 'This exact file was uploaded before. Nothing changed.' }
        : { kind: 'success', text: `${res.lines} credit lines read, ${res.new_lines} new${res.lines > res.new_lines ? ` (${res.lines - res.new_lines} were already there from an earlier upload)` : ''}. Check the matches below, then Strike off.${back}` })
      setView('match'); refresh()
    } catch (e) { setMsg({ kind: 'error', text: e instanceof Error && !/^[A-Z_]+$/.test(e.message) ? e.message : errorMessage(t, e) }) }
    finally { setBusy(null); const el = files.current[account]; if (el) el.value = '' }
  }

  const ready = shown.filter((l) => { const p = pickOf(l); return p.on && idOf.has(p.text.trim().toLowerCase()) })
  const strike = async () => {
    const total = ready.reduce((a, l) => a + l.credit_paise, 0)
    const shopsHit = new Set(ready.map((l) => idOf.get(pickOf(l).text.trim().toLowerCase()))).size
    const twice = ready.filter((l) => hintOf(l, idOf.get(pickOf(l).text.trim().toLowerCase()) ?? null)?.kind === 'paid').length
    const sample = ready.slice(0, 6).map((l) => `${pickOf(l).text.split(' · ')[0]} ${formatPaise(l.credit_paise)}`).join('; ')
    if (!(await confirm({ title: `Strike off ${ready.length} payments?`, confirm: 'Yes, strike off', danger: twice > 0,
      body: `${twice ? `WARNING: ${twice} of these look already paid (the bill was saved as paid), so they would be paid twice. ` : ''}${formatPaise(total)} across ${shopsHit} shops. Each shop's Khata goes down by its amount. ${sample}${ready.length > 6 ? ` and ${ready.length - 6} more` : ''}. You can undo any line later from Done.` }))) return
    setBusy('apply'); setMsg(null)
    let ok = 0; const bad: string[] = []
    for (const l of ready) {
      try { await must(supabase.rpc('bank_apply', { p_line: l.id, p_shop: idOf.get(pickOf(l).text.trim().toLowerCase()) })); ok++ }
      catch (e) { bad.push(`${dmy(l.txn_date)} ${formatPaise(l.credit_paise)}: ${errorMessage(t, e)}`) }
    }
    setBusy(null); refresh()
    setMsg(bad.length ? { kind: 'warn', text: `${ok} struck off, ${bad.length} failed. ${bad.slice(0, 3).join(' | ')}` } : { kind: 'success', text: `${ok} payments struck off. The shops' Khata is lower now.` })
  }

  const one = async (fn: string, args: Record<string, unknown>, ask?: { title: string; body: string }) => {
    if (ask && !(await confirm({ ...ask, confirm: 'Yes' }))) return
    try { await must(supabase.rpc(fn, args)); refresh() } catch (e) { setMsg({ kind: 'error', text: errorMessage(t, e) }) }
  }

  const today = todayIST()
  const age = (a: BankAccount) => { const s = (stmts.data ?? []).find((x) => x.account === a); return s ? Math.round((Date.parse(today) - Date.parse(s.created_at.slice(0, 10))) / 864e5) : null }

  return (
    <section className="stack-lg">
      <PageHeader title="Bank statement" sub="Upload each account's statement (Excel or CSV) every 5 days. Cheque credits are matched to the shop that paid and struck off its Khata." />
      <Alert msg={msg} />
      {(lines.isError || stmts.isError) && <Alert msg={{ kind: 'error', text: errorMessage(t, lines.error ?? stmts.error) }} />}

      <div className="stack" style={{ gap: 10 }}>
        {ACCOUNTS.map((a) => {
          const last = (stmts.data ?? []).find((x) => x.account === a.id); const d = age(a.id)
          return (
            <div key={a.id} className="card row-between" style={{ gap: 12, flexWrap: 'wrap' }} data-testid={`bank-${a.id}`}>
              <div>
                <div className="cell-title"><Landmark size={16} aria-hidden="true" /> {a.label} <span className="cell-sub">({a.hint})</span></div>
                <div className="cell-sub">{last ? `Last upload ${dmy(last.created_at.slice(0, 10))}${last.date_from ? ` · covers ${dmy(last.date_from)} to ${dmy(last.date_to ?? last.date_from)}` : ''}` : 'Not uploaded yet'}</div>
                {(d === null || d > 5) && <span className="badge badge-amber">{d === null ? 'Upload the statement to start' : `${d} days since the last upload`}</span>}
              </div>
              <label className="button primary" aria-disabled={busy !== null}>
                <FileUp size={16} aria-hidden="true" />{busy === a.id ? 'Reading...' : 'Upload statement'}
                <input ref={(el) => { files.current[a.id] = el }} type="file" accept=".csv,.xlsx,.xls,.pdf,.txt" disabled={busy !== null} style={{ display: 'none' }}
                  data-testid={`bank-file-${a.id}`} onChange={(e) => void upload(a.id, e.target.files?.[0])} />
              </label>
            </div>)
        })}
      </div>

      <div className="segmented" role="tablist">
        {([['match', `To match (${shown.length})`], ['done', `Done (${all.filter((l) => l.status === 'applied').length})`], ['ignored', `Ignored (${all.filter((l) => l.status === 'ignored').length})`]] as const).map(([v, text]) => (
          <button key={v} type="button" role="tab" className="btn-sm" aria-selected={view === v} onClick={() => setView(v)}>{text}</button>))}
      </div>

      {view === 'match' && (
        <div className="row-between" style={{ gap: 10, flexWrap: 'wrap' }}>
          <label className="day-toggle"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
            <span>Show all credits{hidden > 0 && !showAll ? ` (${hidden} more: UPI, NEFT, cash)` : ''}</span></label>
          <button type="button" className="primary" disabled={!ready.length || busy !== null} onClick={() => void strike()} data-testid="bank-strike">
            <Check size={16} aria-hidden="true" /> Strike off {ready.length} selected{ready.length ? ` · ${formatPaise(ready.reduce((a, l) => a + l.credit_paise, 0))}` : ''}</button>
        </div>)}

      {lines.isLoading || shops.isLoading ? <Skeleton rows={4} /> : !list.length ? (
        <Empty icon={<Landmark size={24} />} title={view === 'match' ? (all.length ? 'Everything is matched.' : 'Upload a statement to begin.') : 'Nothing here yet.'} />
      ) : (
        <div className="table-wrap">
          <table className="dense table-stack" style={{ width: '100%' }}>
            <thead><tr><th scope="col">Date</th><th scope="col" className="num">Amount</th><th scope="col">Bank says</th>
              <th scope="col">{view === 'match' ? 'Shop that paid' : 'Shop'}</th><th scope="col" /></tr></thead>
            <tbody>{pg.rows.map((l) => {
              const p = pickOf(l); const s = sug.get(l.id)
              const sid = idOf.get(p.text.trim().toLowerCase()) ?? l.shop_id ?? null
              const hint = view === 'match' ? hintOf(l, sid) : null
              return (
                <tr key={l.id}>
                  <td className="num" data-label="Date">{dmy(l.txn_date)}<div className="cell-sub">{l.account === 'fortifit' ? 'Fortifit' : 'KD Foods'}</div></td>
                  <td className="num" data-label="Amount"><b>{formatPaise(l.credit_paise)}</b></td>
                  <td data-label="Bank says"><div style={{ wordBreak: 'break-word' }}>{l.narration || '—'}</div>
                    <div className="cell-sub">{l.cheque_no ? `Cheque ${l.cheque_no}` : isChq(l) ? 'Cheque (no number)' : 'Not marked as cheque'}</div></td>
                  <td data-label="Shop">
                    {view === 'match' ? (<div style={{ flex: '1 1 240px', minWidth: 0 }}>
                      <input list="bank-shops" style={{ width: '100%' }} value={p.text} placeholder="Type the shop name" aria-label="Shop that paid" data-testid="bank-shop"
                        onChange={(e) => setPick(l.id, { text: e.target.value, on: idOf.has(e.target.value.trim().toLowerCase()) })} />
                      {sid && <div className="cell-sub">Due now {formatPaise(dueBy.get(sid) ?? 0)} → after {formatPaise((dueBy.get(sid) ?? 0) - l.credit_paise)}</div>}
                      {sid && hint?.kind === 'open' && <span className="badge badge-blue">Pays unpaid bill {hint.bill.number}</span>}
                      {sid && hint?.kind === 'paid' && <span className="badge badge-amber" data-testid="bank-already">Bill {hint.bill.number} ({dmy(hint.bill.created_at.slice(0, 10))}) of exactly this amount was already saved as paid ({hint.bill.payment_mode}). Striking off would pay it twice.</span>}
                      {sid && !hint && (dueBy.get(sid) ?? 0) < l.credit_paise && <span className="badge badge-amber">More than this shop's due. Right shop?</span>}
                      {!p.text && s && !s.confident && <button type="button" className="btn-sm" style={{ marginTop: 4 }} onClick={() => setPick(l.id, { text: label.get(s.shopId) ?? '', on: true })}>
                        Maybe {label.get(s.shopId)?.split(' · ')[0]} ({s.why})</button>}
                    </div>) : <b>{label.get(l.shop_id ?? '') ?? '—'}</b>}
                  </td>
                  <td className="actions">
                    {view === 'match' && <>
                      <label className="day-toggle" title="Include in Strike off"><input type="checkbox" checked={p.on && !!sid} disabled={!sid} onChange={(e) => setPick(l.id, { on: e.target.checked })} /><span>Strike</span></label>
                      <button type="button" className="icon-btn" title="Not a customer cheque, hide" aria-label="Ignore" onClick={() => void one('bank_ignore', { p_line: l.id, p_ignore: true })}><X size={15} aria-hidden="true" /></button>
                    </>}
                    {view === 'done' && <button type="button" className="btn-sm" onClick={() => void one('bank_undo', { p_line: l.id },
                      { title: 'Undo this strike off?', body: `${formatPaise(l.credit_paise)} goes back on ${label.get(l.shop_id ?? '') ?? 'the shop'}'s Khata.` })}><Undo2 size={14} aria-hidden="true" /> Undo</button>}
                    {view === 'ignored' && <button type="button" className="btn-sm" onClick={() => void one('bank_ignore', { p_line: l.id, p_ignore: false })}><RotateCcw size={14} aria-hidden="true" /> Bring back</button>}
                  </td>
                </tr>)
            })}</tbody>
          </table>
          <datalist id="bank-shops">{shopList.map((s) => <option key={s.id} value={label.get(s.id)} />)}</datalist>
          <Pager p={pg} />
        </div>
      )}
    </section>
  )
}
