// Pure helpers for ParchiPrintPage (kept apart so they can be tested without the app).
import type { ScanLine } from '../../shared/parchiScan.js'

export interface SlipRow { id: string; bill_no: string | null; slip_date: string | null; shop_text: string; shop_roman: string | null
  total_paise: number | null; paid_paise: number | null; balance_paise: number | null; lines: ScanLine[] | null; created_at: string
  scan_batch: { day: string; vehicle: string | null } | null; bill_id?: string | null }
export interface PrintBill { id: string; no: string; date: string; shop: string; lines: ScanLine[]; total: number; paid: number; balance: number; check: boolean; vehicle: string }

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
      check: Math.abs(sum - total) > 0.5, vehicle: r.scan_batch?.vehicle || 'No vehicle', at: r.created_at }
    const key = bill.no ? `${date}|${bill.no}` : r.id
    const old = seen.get(key)
    if (!old || old.at < bill.at) seen.set(key, bill)
  }
  return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date) || (Number(a.no) || 0) - (Number(b.no) || 0))
}

/** The bill book a bill number is from: 1-100 = book 1 (001), 101-200 = book 2 (002) ... Not a number = null. */
export const bookOf = (no: string) => { const n = Number(no.replace(/\D/g, '')); return n > 0 ? Math.ceil(n / 100) : null }
export const bookName = (b: number) => String(b).padStart(3, '0')
export interface BookCheck { book: number; from: number; to: number; scanned: number; first: string; last: string; days: string[]; vehicles: string[]
  /** numbers between the lowest and highest scanned page that are not in the app */ missing: number[]
  /** numbers saved more than once (on different days) */ twice: number[] }
/** Paper vs app for each bill book: how many pages are scanned, which numbers in between are missing, which are saved twice, and which vehicles' scans they came in. */
export function bookChecks(bills: PrintBill[]): BookCheck[] {
  const books = new Map<number, PrintBill[]>()
  for (const b of bills) { const k = bookOf(b.no); if (k !== null) books.set(k, [...(books.get(k) ?? []), b]) }
  return [...books.entries()].sort((a, b) => a[0] - b[0]).map(([book, list]) => {
    const count = new Map<number, number>()
    for (const b of list) { const n = Number(b.no.replace(/\D/g, '')); count.set(n, (count.get(n) ?? 0) + 1) }
    const nums = [...count.keys()].sort((a, b) => a - b)
    const missing: number[] = []
    for (let n = nums[0]; n <= nums[nums.length - 1]; n++) if (!count.has(n)) missing.push(n)
    const dates = list.map((b) => b.date).sort()
    return { book, from: (book - 1) * 100 + 1, to: book * 100, scanned: nums.length, first: dates[0], last: dates[dates.length - 1], days: [...new Set(dates)],
      vehicles: [...new Set(list.map((b) => b.vehicle))].sort(), missing, twice: nums.filter((n) => (count.get(n) ?? 0) > 1) }
  })
}
/** Which vehicles had a loading on the days a book's parchis are dated: [vehicle, days it loaded, of how many], most days first. */
export function loadedOn(days: string[], loads: Map<string, string[]>): { vehicle: string; hit: number; of: number }[] {
  const hit = new Map<string, number>()
  for (const d of days) for (const v of new Set(loads.get(d) ?? [])) hit.set(v, (hit.get(v) ?? 0) + 1)
  return [...hit.entries()].map(([vehicle, n]) => ({ vehicle, hit: n, of: days.length })).sort((a, b) => b.hit - a.hit || a.vehicle.localeCompare(b.vehicle))
}

/** [1,2,3,5,7,8] -> ["1–3", "5", "7–8"] */
export function ranges(ns: number[]): string[] {
  const s = [...new Set(ns)].sort((a, b) => a - b), out: string[] = []
  for (let i = 0; i < s.length; i++) { let j = i; while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++; out.push(i === j ? `${s[i]}` : `${s[i]}–${s[j]}`); i = j }
  return out
}
/** The day's parchis grouped by the vehicle they were scanned under: count, total, bill numbers as ranges and the books they come from. */
export function byVehicle(bills: PrintBill[]) {
  const m = new Map<string, PrintBill[]>()
  for (const b of bills) m.set(b.vehicle, [...(m.get(b.vehicle) ?? []), b])
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([vehicle, list]) => {
    const nums = list.map((b) => Number(b.no.replace(/\D/g, ''))).filter((n) => n > 0)
    return { vehicle, bills: list, total: list.reduce((a, b) => a + b.total, 0), ranges: nums.length ? ranges(nums) : ['—'],
      books: [...new Set(nums.map((n) => Math.ceil(n / 100)))].sort((a, b) => a - b) }
  })
}
/** A bill entered in the app (counter_sales), in the same shape. Paid = what was received (all of it unless a part payment was recorded); the rest is balance. */
export interface AppSale { id: string; number: string; at: string; shop: string; total_paise: number; paid_paise?: number; discount_paise?: number
  voided: boolean; lines: { item: string; qty: number; price_paise: number }[]; vehicle?: string | null }
const istDay = (at: string) => new Date(at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
export function fromApp(sales: AppSale[], from: string, to: string): PrintBill[] {
  return sales.filter((s) => !s.voided).map((s) => {
    const lines: ScanLine[] = s.lines.map((l) => ({ item: l.item, qty: Math.round(l.qty * 100) / 100, unit: null, rate: l.price_paise / 100, amount: Math.round(l.qty * l.price_paise) / 100, doubt: false }))
    const total = s.total_paise / 100, paid = (s.paid_paise ?? s.total_paise) / 100
    if (s.discount_paise) lines.push({ item: 'Discount', qty: null, unit: null, rate: null, amount: -s.discount_paise / 100, doubt: false })
    return { id: s.id, no: s.number, date: istDay(s.at), shop: s.shop, lines, total, paid, balance: Math.max(total - paid, 0), check: false, vehicle: s.vehicle || 'Counter' }
  }).filter((b) => b.date >= from && b.date <= to)
}
/** App bills plus scanned parchis that did not become / match an app bill (so nothing is printed twice). */
export function mergeBills(app: PrintBill[], scans: PrintBill[], linked: Set<string>): PrintBill[] {
  return [...app, ...scans.filter((b) => !linked.has(b.id))].sort((a, b) => a.date.localeCompare(b.date) || a.vehicle.localeCompare(b.vehicle) || (Number(a.no.replace(/\D/g, '')) || 0) - (Number(b.no.replace(/\D/g, '')) || 0))
}