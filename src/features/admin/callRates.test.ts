import { describe, expect, it } from 'vitest'
import { listMap, rateRows, type BuyRate } from './callRates'

const b = (o: Partial<BuyRate>): BuyRate => ({ v: 'a', n: 'Aquafina 1L', u: 12, r: 25000, q: 3, at: '2026-12-20', lo: 25000, hi: 25000, c: 1, ...o })

describe('rateRows', () => {
  it('flags a rate below the list price', () => {
    const [r] = rateRows([b({ r: 24000 })], listMap([{ variant_id: 'a', trade_paise: 25000 }]))
    expect(r.delta).toBe(-1000)
    expect(r.qty).toContain('3')
  })
  it('flags a rate above the list price', () => {
    const [r] = rateRows([b({ r: 26000 })], listMap([{ variant_id: 'a', trade_paise: 25000 }]))
    expect(r.delta).toBe(1000)
  })
  it('has no delta when the product is not on the list', () => {
    expect(rateRows([b({})], new Map())[0].delta).toBeNull()
  })
  it('shows the highest rate only when it is above the last one', () => {
    expect(rateRows([b({ r: 24000, hi: 25000 })], new Map())[0].paidUp).toBe(25000)
    expect(rateRows([b({})], new Map())[0].paidUp).toBeNull()
  })
  it('handles no items', () => {
    expect(rateRows(undefined, new Map())).toEqual([])
  })
})
