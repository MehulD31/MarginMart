// Bank statement reading and matching (owner, 19 Dec 2026). Pure helpers (no database, no file API) so they are unit-tested in
// bankStatement.test.ts. The page is BankPage.tsx; the database side is supabase/migrations/20261219000100_bank_statements.sql.

export type BankAccount = 'fortifit' | 'kdfoods'
export const ACCOUNTS: { id: BankAccount; label: string; hint: string }[] = [
  { id: 'fortifit', label: 'Fortifit account', hint: 'old account' },
  { id: 'kdfoods', label: 'KD Foods account', hint: 'current account' },
]

export interface StatementLine { date: string; narration: string; ref: string; chequeNo: string | null; creditPaise: number; key: string; bounced?: boolean }

/** CSV text to rows. Handles quoted cells with commas and quotes; tab-separated files too. */
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, '')
  const first = t.split(/\r?\n/, 1)[0] ?? ''
  const sep = (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? '\t' : ','
  const rows: string[][] = []
  let row: string[] = [], cell = '', q = false
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++ } else q = false } else cell += c
    } else if (c === '"') q = true
    else if (c === sep) { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += c
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const pad = (n: number) => String(n).padStart(2, '0')

/** A statement date (Date from Excel, 13/12/2026, 13-12-26, 13 Dec 2026, 13-Dec-2026, 2026-12-13) as YYYY-MM-DD, or null. */
export function parseDate(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`
  const s = String(v ?? '').trim()
  if (!s) return null
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/^(\d{1,2})[/\-. ]([A-Za-z]{3,9}|\d{1,2})[/\-. ,]+(\d{2}|\d{4})\b/)
  if (!m) return null
  const d = Number(m[1])
  const mo = /^\d+$/.test(m[2]) ? Number(m[2]) : MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1
  let y = Number(m[3]); if (y < 100) y += 2000
  if (!mo || mo > 12 || d < 1 || d > 31) return null
  return `${y}-${pad(mo)}-${pad(d)}`
}

/** "1,23,456.50", 1234.5, "1,000.00 Cr" to paise. Empty or unreadable = 0. */
export function parseAmount(v: unknown): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : 0
  const s = String(v ?? '').replace(/[,₹\s]/g, '').replace(/(cr|dr)\.?$/i, '').replace(/^rs\.?/i, '')
  const n = Number(s)
  return Number.isFinite(n) && s !== '' ? Math.round(n * 100) : 0
}

const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9/ ]+/g, ' ').replace(/\s+/g, ' ').trim()

interface Cols { head: number; date: number; narr: number; ref: number; credit: number; debit: number; amount: number; flag: number; balance: number }

/** Find the header row and which column is which. Works with a separate Credit/Deposit column, or with Amount + Dr/Cr. */
export function findColumns(rows: unknown[][]): Cols | null {
  for (let r = 0; r < Math.min(rows.length, 80); r++) {
    const h = rows[r].map(norm)
    const find = (re: RegExp, not?: RegExp) => h.findIndex((c) => c !== '' && re.test(c) && !(not && not.test(c)))
    const date = find(/date/)
    if (date < 0) continue
    const credit = find(/deposit|credit|\bcr amount|received/, /debit|withdraw|dr\/cr|cr\/dr/)
    const amount = credit < 0 ? find(/^amount|amount \(/) : -1
    const flag = amount >= 0 ? find(/dr\/cr|cr\/dr|^type$|credit\/debit|debit\/credit|^dr cr$/) : -1
    if (credit < 0 && (amount < 0 || flag < 0)) continue
    const narr = find(/narration|description|particular|remark|details/)
    const ref = find(/chq|cheque|ref|instrument/, /^date/)
    const balance = find(/balance/)
    const debit = find(/withdraw|debit/, /credit|dr\/cr|cr\/dr/)
    return { head: r, date, narr: narr === ref ? -1 : narr, ref, credit, debit, amount, flag, balance }
  }
  return null
}

/** Words that say "this credit is a cheque". */
export const looksLikeCheque = (narration: string, ref = '') => /\b(chq|cheque|chk|clg|clearing|cts)\b/i.test(`${narration} ${ref}`)

/** "CLG/MIRAL SUPER BAZAR/079327/CAB/30.11.2026" (ICICI clearing credit): who wrote the cheque, its number, the bank it was drawn on. */
export function clgParts(narration: string): { party: string; chequeNo: string; bank: string } | null {
  // a PDF may have put a space inside the number or the date when its cell wrapped ("079 327"): numbers and dates never have spaces
  const flat = narration.replace(/\s+/g, ' ').replace(/(?<=[\d/.])\s+(?=[\d/.])/g, '')
  const m = flat.match(/\bCLG\s*\/\s*(.+?)\s*\/\s*(\d{6})\s*\/\s*([A-Z0-9 ]{2,12}?)\s*\/\s*\d{2}\.\d{2}\.\d{4}/i)
  return m && /[1-9]/.test(m[2]) ? { party: m[1].trim(), chequeNo: m[2], bank: m[3].trim() } : null
}

/** The 6-digit cheque number from the narration ("CHQ DEP 123456") or the reference column, else null. */
export function chequeNoOf(narration: string, ref: string): string | null {
  const six = (s: string) => { const d = s.replace(/\D/g, ''); const n = d.slice(-6); return d.length >= 6 && /[1-9]/.test(n) ? n : null }
  const clg = clgParts(narration)
  if (clg) return clg.chequeNo
  const m = narration.match(/\b(?:chq|cheque|chk)\b[^0-9]{0,20}?(\d{6,})/i)
  if (m) return six(m[1])
  if (/^\d{6,}$/.test(ref.trim()) && looksLikeCheque(narration, ref)) return six(ref)
  return null
}

/** Credit lines of a statement from its rows (header row found by itself). Debits are dropped. */
export function linesFromRows(rows: unknown[][]): { lines: StatementLine[]; found: boolean; bounced: StatementLine[] } {
  const c = findColumns(rows)
  if (!c) return { lines: [], found: false, bounced: [] }
  const out: StatementLine[] = []
  const rejects: { amount: number; no: number }[] = []
  const seen = new Map<string, number>()
  for (const r of rows.slice(c.head + 1)) {
    const date = parseDate(r[c.date])
    if (!date) continue
    // a returned cheque: "REJECT:408:FUNDS INSUFFICIENT" takes the same amount back out; the number is the cheque's last digits
    const debit = c.debit >= 0 ? parseAmount(r[c.debit]) : 0
    const text = String(r[c.narr] ?? '')
    if (debit > 0 && /reject|return|bounce|unpaid|dishon/i.test(text)) {
      const no = text.match(/(\d{3,6})/)
      if (no) rejects.push({ amount: debit, no: Number(no[1]) })
    }
    let credit = 0
    if (c.credit >= 0) credit = parseAmount(r[c.credit])
    else if (/^cr/.test(norm(r[c.flag]))) credit = parseAmount(r[c.amount])
    if (credit <= 0) continue
    const narration = String(r[c.narr] ?? '').replace(/\s+/g, ' ').trim()
    const ref = c.ref >= 0 ? String(r[c.ref] ?? '').trim() : ''
    const base = [date, credit, ref, norm(narration), c.balance >= 0 ? String(r[c.balance] ?? '').replace(/[,\s]/g, '') : ''].join('|')
    const n = (seen.get(base) ?? 0) + 1; seen.set(base, n)
    out.push({ date, narration, ref, chequeNo: chequeNoOf(narration, ref), creditPaise: credit, key: n > 1 ? `${base}|${n}` : base })
  }
  const bounced: StatementLine[] = []
  for (const x of rejects) {
    const i = out.findIndex((l) => l.chequeNo !== null && Number(l.chequeNo) === x.no && l.creditPaise === x.amount)
    if (i >= 0) bounced.push(...out.splice(i, 1).map((l) => ({ ...l, bounced: true })))
  }
  return { lines: out, found: true, bounced }
}

// ---------------------------------------------------------------- matching a credit to a shop

/** Words in a narration or shop name that do not identify anyone. */
const STOP = new Set(['CHQ', 'CHEQUE', 'CHK', 'DEP', 'DEPOSIT', 'CLG', 'CLEARING', 'CTS', 'TRANSFER', 'BANK', 'NEFT', 'IMPS', 'RTGS', 'UPI', 'FROM', 'THE', 'AND', 'BRANCH',
  'CASH', 'INWARD', 'OUTWARD', 'NAME', 'ACCOUNT', 'SELF', 'BHILAI', 'DURG', 'RAIPUR', 'KIRANA', 'STORE', 'STORES', 'GENERAL', 'TRADERS', 'TRADING', 'ENTERPRISES', 'ENTERPRISE',
  'SHOP', 'DAILY', 'NEEDS', 'JUICE', 'CORNER', 'CORNEE', 'BAR', 'WINES', 'WINE', 'AGENCY', 'AGENCIES', 'MART', 'CENTRE', 'CENTER', 'POINT', 'PVT', 'LTD', 'SBIN', 'HDFC', 'ICIC', 'UTIB', 'PUNB', 'CNRB', 'BARB'])
const tokens = (s: string) => new Set(s.toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP.has(w)))

export interface ShopLite { id: string; name: string; owner_name?: string | null }
/** A saved bill (counter sale or truck parchi) as far as matching needs it. */
export interface BillLite { id: string; number: string; shop_id: string; total_paise: number; cash_in_paise: number; payment_mode: string; created_at: string }
/** `open`: a bill of exactly this amount is still unpaid, so this cheque pays it. `paid`: a bill of exactly this amount was already saved
 *  as paid (cash or UPI, 18 Dec: the cheque was entered as cash on the bill), so striking the khata off would pay it twice. */
export interface BillHint { kind: 'open' | 'paid'; bill: BillLite }
export interface Suggestion { shopId: string; nameHits: number; dueMatch: boolean; confident: boolean; why: string; hint: BillHint | null }

/** The bill a cheque of `amountPaise` credited on `date` most likely belongs to, among one shop's bills (the cheque is never older than its bill). */
export function billHint(bills: BillLite[] | undefined, amountPaise: number, date: string, due: number): BillHint | null {
  const same = (bills ?? []).filter((b) => b.total_paise === amountPaise && b.created_at.slice(0, 10) <= date).sort((a, b) => b.created_at.localeCompare(a.created_at))
  const open = same.find((b) => b.total_paise - b.cash_in_paise === amountPaise)
  if (open && due >= amountPaise) return { kind: 'open', bill: open }
  const paid = same.find((b) => b.cash_in_paise >= b.total_paise)
  return paid ? { kind: 'paid', bill: paid } : null
}

/** Best shop for a credit: words shared with the shop's name or owner, whether the shop's due is exactly this amount, and whether the shop has a
 *  bill of exactly this amount. `confident` = safe to pre-select: two shared words, or one word plus the same due or a same-amount unpaid bill,
 *  and never when that bill was already saved as paid. Everything else is a hint; the owner confirms every line. */
export function suggestShop(narration: string, amountPaise: number, shops: ShopLite[], dueByShop: Map<string, number>,
  billsByShop?: Map<string, BillLite[]>, date = '9999-12-31'): Suggestion | null {
  const who = clgParts(narration)?.party ?? narration   // for a clearing credit only the name on the cheque counts, not the bank code
  const nt = tokens(who)
  const squashed = who.toUpperCase().replace(/[^A-Z0-9]/g, '')   // a PDF can lose the spaces in a wrapped name: "MIRALSUPERBAZAR"
  let best: Suggestion | null = null, tie = false
  const dueOnly: string[] = []
  const score = (x: Suggestion) => x.nameHits * 2 + (x.dueMatch ? 1 : 0) + (x.hint?.kind === 'open' ? 4 : x.hint ? 3 : 0)
  for (const s of shops) {
    const st = new Set([...tokens(s.name), ...tokens(s.owner_name ?? '')])
    let hits = 0; for (const w of st) if (nt.has(w) || (w.length >= 4 && squashed.includes(w))) hits++
    const dueMatch = dueByShop.get(s.id) === amountPaise
    const hint = billHint(billsByShop?.get(s.id), amountPaise, date, dueByShop.get(s.id) ?? 0)
    if (!hits) { if (dueMatch) dueOnly.push(s.id); continue }
    const sure = hits >= 2 || dueMatch || hint?.kind === 'open'
    const cand: Suggestion = { shopId: s.id, nameHits: hits, dueMatch, hint, confident: sure && hint?.kind !== 'paid',
      why: hint?.kind === 'paid' ? `bill ${hint.bill.number} of this amount was saved as paid` : hint ? `name + unpaid bill ${hint.bill.number}` : hits >= 2 ? 'name matches' : dueMatch ? 'name + due match' : 'name matches in part' }
    if (!best || score(cand) > score(best)) { best = cand; tie = false } else if (score(cand) === score(best)) tie = true
  }
  if (best && tie) return { ...best, confident: false, why: 'several shops look alike' }
  if (best) return best
  if (dueOnly.length === 1) return { shopId: dueOnly[0], nameHits: 0, dueMatch: true, confident: false, why: 'due is exactly this amount', hint: null }
  return null
}
