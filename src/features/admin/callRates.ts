// Call sheet: the rate a shop pays per product, so the caller never quotes lower (owner, 26 Dec 2026).
// Data comes from the shop_buy_rates RPC; the list price from counter_catalog (trade_paise per case).
import { qtyText } from '../../shared/cases'

export type BuyRate = { v: string; n: string; u: number; r: number; q: number; at: string; lo: number; hi: number; c: number }
export type ListRow = { variant_id?: string | null; trade_paise: number }

export type RateRow = {
  key: string
  name: string
  rate: number // last rate, paise per case
  qty: string // "3 cases"
  at: string // yyyy-mm-dd
  delta: number | null // paise vs today's list price (negative = below list)
  paidUp: number | null // highest rate ever paid in the window, only when above the last one
  buys: number
}

export function rateRows(items: BuyRate[] | undefined, list: Map<string, number>): RateRow[] {
  return (items ?? []).map((b) => {
    const lp = list.get(b.v)
    return {
      key: b.v,
      name: b.n,
      rate: b.r,
      qty: qtyText(b.q, b.u || 1, { case: 'case', cases: 'cases', pcs: 'pcs' }),
      at: b.at,
      delta: lp != null && lp > 0 ? b.r - lp : null,
      paidUp: b.hi > b.r ? b.hi : null,
      buys: b.c,
    }
  })
}

export function listMap(rows: ListRow[] | undefined): Map<string, number> {
  const m = new Map<string, number>()
  for (const r of rows ?? []) if (r.variant_id) m.set(r.variant_id, r.trade_paise)
  return m
}
