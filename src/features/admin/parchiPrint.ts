// Pure helpers for ParchiPrintPage (kept apart so they can be tested without the app).
import type { ScanLine } from '../../shared/parchiScan.js'

export interface SlipRow { id: string; bill_no: string | null; slip_date: string | null; shop_text: string; shop_roman: string | null
  total_paise: number | null; paid_paise: number | null; balance_paise: number | null; lines: ScanLine[] | null; created_at: string
  scan_batch: { day: string } | null }
export interface PrintBill { id: string; no: string; date: string; shop: string; lines: ScanLine[]; total: number; paid: number; balance: number; check: boolean }

export const pad = (n: number) => String(n).padStart(2, '0')
export const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
export const money = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })
export const daysIn = (month: string) => new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()
export const shift = (iso: string, days: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10) }

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
const two = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`)
const three = (n: number) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', two(n % 100)].filter(Boolean).join(' ')
/** 2515 -> "Two Thousand Five Hundred Fifteen Only" (Indian grouping: lakh, crore). */
export function inWords(amount: number): string {
  let n = Math.floor(Math.abs(amount))
  if (n === 0) return 'Zero Only'
  const parts: string[] = []
  const crore = Math.floor(n / 1e7); n %= 1e7
  const lakh = Math.floor(n / 1e5); n %= 1e5
  const thousand = Math.floor(n / 1e3); n %= 1e3
  if (crore) parts.push(`${three(crore)} Crore`)
  if (lakh) parts.push(`${two(lakh)} Lakh`)
  if (thousand) parts.push(`${two(thousand)} Thousand`)
  if (n) parts.push(three(n))
  return `${parts.join(' ')} Only`
}

/** One printable bill per parchi. No paid amount on the paper = the whole total is balance. Same bill number on the same day saved twice = keep the latest. */
export function toBills(rows: SlipRow[], from: string, to: string): PrintBill[] {
  const seen = new Map<string, PrintBill & { at: string }>()
  for (const r of rows) {
    const date = r.slip_date ?? r.scan_batch?.day ?? null
    if (!date || date < from || date > to) continue
    const lines = (r.lines ?? []).filter((l) => (l.item ?? '').trim() !== '' || l.amount !== null)
    const sum = lines.reduce((a, l) => a + (l.amount ?? 0), 0)
    const total = r.total_paise !== null ? r.total_paise / 100 : sum
    const paid = r.paid_paise !== null ? r.paid_paise / 100 : 0
    const balance = r.balance_paise !== null ? r.balance_paise / 100 : Math.max(total - paid, 0)
    const bill = { id: r.id, no: r.bill_no ?? '', date, shop: (r.shop_text || r.shop_roman || '').trim(), lines, total, paid, balance,
      check: Math.abs(sum - total) > 0.5, at: r.created_at }
    const key = bill.no ? `${date}|${bill.no}` : r.id
    const old = seen.get(key)
    if (!old || old.at < bill.at) seen.set(key, bill)
  }
  return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date) || (Number(a.no) || 0) - (Number(b.no) || 0))
}
