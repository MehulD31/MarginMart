import { BAND, candidates, type PriceRow } from '../../shared/parchiPrice.js'
import { paySplit, type ScanSlip } from '../../shared/parchiScan.js'
import type { SalePrefill } from './CounterSaleForm'

// Scan parchis -> the app's own shops, products and "Enter as parchi" form (owner, 22 Dec 2026). Pure helpers, no screen code.

/** What a written name is remembered under: lower case, no spaces or punctuation (Hindi letters and marks stay). */
export const aliasKey = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '').slice(0, 120)

/** The product a scanned line most likely is: what the manager linked before, else the one price-list product that fits the name and the rate.
 *  Several fit (400 ml Pepsi / 7UP / Mirinda, cans) = null, the manager picks. */
export function autoVariant(item: string, rate: number | null, catalog: PriceRow[], alias: Map<string, string>): string | null {
  const a = alias.get(aliasKey(item))
  if (a && catalog.some((c) => c.variant_id === a)) return a
  const c = candidates(item, catalog).filter((r) => r.variant_id)
  if (!c.length) return null
  if (c.length === 1) return c[0].variant_id ?? null
  if (rate === null || !(rate > 0)) return null
  const fit = c.filter((r) => { const p = r.trade_paise / 100; return rate >= p * (1 - BAND.below) - 0.5 && rate <= p * (1 + BAND.above) + 1 })
  return fit.length === 1 ? fit[0].variant_id ?? null : null
}

/** A stable uuid from a hex hash, so entering the same scanned parchi twice gives the same bill action id (the database then refuses a second bill). */
export const uuidFromHex = (hex: string) => {
  const h = (hex + '0'.repeat(32)).slice(0, 32).split('')
  h[12] = '4'; h[16] = '89ab'[parseInt(h[16], 16) % 4]
  const s = h.join('')
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`
}

type ShopRow = SalePrefill['shop']
type PrefillSlip = Pick<ScanSlip, 'items' | 'total' | 'paidAmount' | 'balance' | 'paid' | 'payment' | 'date'> & { items: (ScanSlip['items'][number] & { variantId?: string | null })[] }

/** The bill form's starting values from a checked parchi, or the reason it cannot be filled yet. */
export function buildPrefill(s: PrefillSlip, shop: ShopRow, action: string, day: string): { prefill: SalePrefill } | { problem: string } {
  const rows = s.items.filter((i) => (i.item ?? '').trim() || i.qty || i.rate || i.amount)
  if (!rows.length) return { problem: 'This parchi has no lines.' }
  const lines: SalePrefill['lines'] = []
  let sum = 0
  for (const [k, i] of rows.entries()) {
    if (!i.variantId) return { problem: `Pick the product for line ${k + 1} (${i.item || 'blank'}).` }
    if (!i.qty || i.qty <= 0) return { problem: `Line ${k + 1} has no quantity.` }
    const rate = i.rate ?? (i.amount !== null ? i.amount / i.qty : null)
    if (rate === null || !(rate > 0)) return { problem: `Line ${k + 1} has no rate.` }
    const r = Math.round(rate * 100) / 100
    lines.push({ variant_id: i.variantId, qty: i.qty, rate: String(r) }); sum += i.qty * r
  }
  const total = s.total ?? sum
  const discount = sum - total > 0.5 ? Math.round((sum - total) * 100) / 100 : 0
  const p = paySplit(s)
  const out: SalePrefill = { action, shop, lines, mode: 'cash', pay: 'full', day: s.date ?? day, ...(discount ? { discount: String(discount) } : {}) }
  const part = (got: number, mode: SalePrefill['mode']) => { out.mode = mode; if (p.credit > 0.5) { if (got > 0.5) { out.pay = 'part'; out.recv = String(got) } else out.pay = 'none' } }
  if (p.mode === 'online') part(p.online, 'upi')
  else if (p.mode === 'cheque') part(p.cheque, 'cheque')
  else if (p.mode === 'mixed') {
    if (p.cash > 0.5 && p.online > 0.5) { out.pay = 'part'; out.recv = String(p.cash); out.upiRest = true }
    else if (p.online > 0.5) out.mode = 'upi'
  } else part(p.cash, 'cash')
  return { prefill: out }
}
