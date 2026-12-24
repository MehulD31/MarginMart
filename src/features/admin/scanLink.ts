import { BAND, candidates, type PriceRow } from '../../shared/parchiPrice.js'
import { paySplit, type ScanSlip } from '../../shared/parchiScan.js'
import type { SalePrefill } from './CounterSaleForm'

// Scan parchis -> the app's own shops, products and "Enter as parchi" form (owner, 22 Dec 2026). Pure helpers, no screen code.

/** What a written name is remembered under: lower case, no spaces or punctuation (Hindi letters and marks stay). */
export const aliasKey = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '').slice(0, 120)

/** The product a scanned line most likely is: what the manager linked before, else the one price-list product that fits the name and the rate.
 *  Several fit (400 ml Pepsi / 7UP / Mirinda, cans) = null, the manager picks. */
export function autoVariant(item: string, rate: number | null, catalog: PriceRow[], alias: Map<string, string>): string | null {
  if (isPoolText(item) && poolMembers(catalog).length) return POOL_ID   // 400 ml, any flavour: one pool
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

/** What one product costs per case and how many pieces a case has (to tell "6 × 32" = 6 loose pieces from "6 × 768" = 6 cases). */
export interface UnitInfo { casePrice: number; units: number }
/** True when a line's rate is a per-piece rate and so its qty is loose pieces (owner, 24 Dec 2026: cans are written "6 × 32" = 6 pieces of a 24 case,
 *  case price 775). The rate must be far under the case price and close to case price / pieces; whole pieces only. */
export function piecesMode(qty: number | null, rate: number | null, u: UnitInfo | null | undefined) {
  if (!u || u.units <= 1 || !qty || !rate || Math.abs(qty - Math.round(qty)) > 1e-9) return false
  const per = u.casePrice / u.units
  return rate < u.casePrice * 0.5 && Math.abs(rate - per) <= per * 0.15 + 0.5
}
/** The bill form's starting values from a checked parchi, or the reason it cannot be filled yet. `unit` tells a product's case price and pieces. */
export function buildPrefill(s: PrefillSlip, shop: ShopRow, action: string, day: string, unit?: (variantId: string) => UnitInfo | null): { prefill: SalePrefill } | { problem: string } {
  const rows = s.items.filter((i) => (i.item ?? '').trim() || i.qty || i.rate || i.amount)
  if (!rows.length) return { problem: 'This parchi has no lines.' }
  const lines: SalePrefill['lines'] = []
  let sum = 0
  for (const [k, i] of rows.entries()) {
    if (!i.variantId) return { problem: `Pick the product for line ${k + 1} (${i.item || 'blank'}).` }
    if (!i.qty || i.qty <= 0) return { problem: `Line ${k + 1} has no quantity.` }
    const rate = i.rate ?? (i.amount !== null ? i.amount / i.qty : null)
    if (rate === null || !(rate > 0)) return { problem: `Line ${k + 1} has no rate.` }
    const u = unit?.(i.variantId) ?? null
    if (piecesMode(i.qty, rate, u)) {   // loose pieces: the bill line is a fraction of a case at the case rate
      const q = Math.round((i.qty / u!.units) * 1e6) / 1e6, r = Math.round(rate * u!.units * 100) / 100
      lines.push({ variant_id: i.variantId, qty: q, rate: String(r) }); sum += q * r
      continue
    }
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

/** The action id of the UPI payment that goes with a cash + online bill: fixed for that bill, so it can never be recorded twice. */
export const restAction = (a: string) => {
  const h = a.replace(/-/g, ''); const r = h.slice(16) + h.slice(0, 16)
  return `${r.slice(0, 8)}-${r.slice(8, 12)}-4${r.slice(13, 16)}-a${r.slice(17, 20)}-${r.slice(20, 32)}`
}

// ---- Save scan = enter the day (owner, 22 Dec 2026) ----
// "Parchi amount is entered by hand, so it can't be wrong; the AI scan should be corrected." A parchi that already has its bill in the app takes
// that bill's shop, items, total and payment, and the written names are learned from it. A parchi with no bill becomes a bill when the scan is saved.

export interface AppBill { id: string; number: string; shop_id: string; total_paise: number; paid_paise?: number | null; mode: 'cash' | 'upi' | 'cheque'
  lines: { variant_id: string; item: string; qty: number; price_paise: number }[] }
type SlipLine = ScanSlip['items'][number] & { variantId?: string | null }
type BillSlip = Omit<ScanSlip, 'items'> & { items: SlipLine[] }

/** The parchi as the app bill says it is (the app bill was entered by hand and is right). */
export function fromBill<S extends BillSlip>(s: S, b: AppBill): S {
  const total = b.total_paise / 100
  const paid = b.paid_paise == null ? total : b.paid_paise / 100
  const payment = b.mode === 'upi' ? 'online' : b.mode === 'cheque' ? 'cheque' : paid < total - 0.5 ? 'credit' : 'cash'
  const items = b.lines.map((l) => ({ item: l.item, qty: l.qty, unit: null, rate: l.price_paise / 100, amount: Math.round(l.qty * l.price_paise) / 100, doubt: false, variantId: l.variant_id }))
  return { ...s, items, total, payment, paidAmount: payment === 'credit' ? paid : null, balance: payment === 'credit' ? Math.round((total - paid) * 100) / 100 : null, paid: null, flags: [] }
}

/** What the scan learns from a parchi whose bill is in the app: written item -> product, when the line is clear (same product picked, or one bill line with that amount). */
export function learnItems(s: { items: SlipLine[] }, b: AppBill): { written: string; variant: string }[] {
  const out: { written: string; variant: string }[] = []
  for (const i of s.items) {
    if (!aliasKey(i.item)) continue
    if (i.variantId && b.lines.some((l) => l.variant_id === i.variantId)) { out.push({ written: i.item, variant: i.variantId }); continue }
    const amt = i.amount ?? (i.qty !== null && i.rate !== null ? i.qty * i.rate : null)
    if (amt === null) continue
    const same = b.lines.filter((l) => Math.abs((l.qty * l.price_paise) / 100 - amt) <= 1)
    if (same.length === 1) out.push({ written: i.item, variant: same[0].variant_id })
  }
  return out
}

export interface BillArgs { rpc: 'counter_sale_save_dated' | 'counter_sale_save_cheque'; args: Record<string, unknown>; upiRestPaise: number }
/** The exact save call a parchi becomes (same RPCs as the bill form), or why it cannot be made yet. `planId` = the chosen vehicle's loading. */
export function billArgs(p: SalePrefill, o: { planId?: string | null; today: string; cheque?: { no: string; bank: string; date: string; party: string } }): BillArgs {
  const p_lines = p.lines.map((l) => ({ variant_id: l.variant_id, qty: l.qty, price_paise: Math.round(Number(l.rate) * 100) }))
  const sub = p_lines.reduce((a, l) => a + Math.round(l.qty * l.price_paise), 0)
  const p_discount = Math.max(0, Math.round(Number(p.discount || 0) * 100))
  const total = sub - p_discount
  const received = p.pay === 'none' ? 0 : p.pay === 'part' ? Math.round(Number(p.recv || 0) * 100) : null
  // a truck bill keeps its trip's day; a counter bill for today keeps the current time
  const p_day = o.planId || !p.day || p.day === o.today ? null : p.day
  const base = { p_id: null, p_action: p.action, p_shop: p.shop.id, p_lines, p_discount, p_plan: o.planId ?? null, p_day }
  if (p.mode === 'cheque') {
    const c = o.cheque!
    return { rpc: 'counter_sale_save_cheque', upiRestPaise: 0,
      args: { ...base, p_amount: received, p_cheque: { no: c.no.trim(), bank: c.bank.trim(), date: c.date, party: c.party.trim() || null } } }
  }
  return { rpc: 'counter_sale_save_dated', upiRestPaise: p.upiRest && received !== null ? Math.max(0, total - received) : 0,
    args: { ...base, p_mode: p.mode, p_account: null, p_received: received } }
}

/** Truck stock check over all the new bills together: variant -> pieces short (only the short ones). */
export function truckShort(bills: { lines: { variant_id: string; qty: number }[] }[], left: Map<string, number>): Map<string, number> {
  const need = new Map<string, number>()
  for (const b of bills) for (const l of b.lines) need.set(l.variant_id, (need.get(l.variant_id) ?? 0) + l.qty)
  const short = new Map<string, number>()
  for (const [v, n] of need) { const have = left.get(v) ?? 0; if (n > have + 1e-9) short.set(v, Math.round((n - have) * 1000) / 1000) }
  return short
}

// ---- 400 ml as one pool (owner, 24 Dec 2026) ----
// The manager writes "400 (P)", "400 (D)", "400 (MD)", "400 (7up)" or "400 (Mix)" and the truck was loaded with the flavours together, so the
// parchi line is picked as "400 ml PET (all flavours)" and stock is counted for all flavours together. On Save the bill takes the written flavour
// first and any other 400 ml flavour that still has stock for the rest (most left first). The page never asks which flavour to fill.
export const POOL_ID = 'pool:400'
export const POOL_LABEL = '400 ml PET (all flavours)'
/** "400", "400 (P)", "400ml mix": a 400 ml PET line (not a can, not 1400 / 4000). */
export const isPoolText = (t: string | null | undefined) => /(^|[^\d.])400(?!\d)/.test(String(t ?? '')) && !/\bcan\b|कैन/i.test(String(t ?? ''))
export interface PoolMember { id: string; label: string; units: number }
/** The 400 ml PET variants of the price list. */
export const poolMembers = (cat: { variant_id?: string; label: string; units?: number }[]): PoolMember[] =>
  cat.filter((c) => c.variant_id && /400\s?ml\s?PET/i.test(c.label)).map((c) => ({ id: c.variant_id!, label: c.label, units: c.units ?? 30 }))
/** Which flavour the manager's letters name: P = Pepsi, D / MD = Mountain Dew, 7up, Mirinda. null = Mix or nothing (any flavour). */
export function flavourOf(text: string | null | undefined): RegExp | null {
  const t = String(text ?? '').toLowerCase().replace(/400/g, ' ')
  if (/7\s?up|सेवन/.test(t)) return /^7\s?up/i
  if (/mirinda|मिरिंडा|\bmir\b/.test(t)) return /^mirinda/i
  if (/\bm\.?d\.?\b|dew|ड्यू|\bd\b/.test(t)) return /dew/i
  if (/\bp\b|pepsi|पेप्सी/.test(t) && !/black/.test(t)) return /^pepsi(?! black)/i
  return null
}
export interface SaleLine { variant_id: string; qty: number; rate: string }
/** Turns pool lines into real bill lines out of what is left (`avail`: variant -> cases, changed as it is used) and takes the other lines off `avail`.
 *  `texts[i]` is what was written on line i. A line short of stock is a problem, never a silent change. */
export function expandPool(lines: SaleLine[], texts: string[], avail: Map<string, number>, members: PoolMember[]): { lines: SaleLine[] } | { problem: string } {
  const out: SaleLine[] = []
  for (const [k, l] of lines.entries()) {
    if (l.variant_id !== POOL_ID) { avail.set(l.variant_id, Math.max(0, (avail.get(l.variant_id) ?? 0) - l.qty)); out.push(l); continue }
    if (!members.length) return { problem: 'No 400 ml products found in the price list.' }
    const units = members[0].units
    const want = flavourOf(texts[k])
    const left = (m: PoolMember) => Math.floor((avail.get(m.id) ?? 0) * m.units + 1e-6)
    const order = [...members.filter((m) => want?.test(m.label)), ...members.filter((m) => !want?.test(m.label)).sort((a, b) => left(b) - left(a))]
    let need = Math.round(l.qty * units)
    const total = members.reduce((a, m) => a + left(m), 0)
    if (need > total) return { problem: `400 ml: only ${Math.round((total / units) * 100) / 100} cases left of all flavours together, this parchi needs ${l.qty}.` }
    const parts = new Map<string, number>()
    for (const m of order) { if (need <= 0) break; const t = Math.min(need, left(m)); if (t > 0) { parts.set(m.id, (parts.get(m.id) ?? 0) + t); need -= t; avail.set(m.id, (avail.get(m.id) ?? 0) - t / m.units) } }
    for (const [id, pcs] of parts) out.push({ variant_id: id, qty: Math.round((pcs / units) * 1e6) / 1e6, rate: l.rate })
  }
  return { lines: out }
}