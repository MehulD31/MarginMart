import { describe, expect, it } from 'vitest'
import { inWords, toBills } from './parchiPrint'

const row = (o: Record<string, unknown>) => ({ id: 'x', bill_no: '100', slip_date: '2026-12-09', shop_text: 'Shop', shop_roman: null, total_paise: 251500,
  paid_paise: null, balance_paise: null, created_at: '2026-12-10T00:00:00Z', scan_batch: { day: '2026-12-09' },
  lines: [{ item: 'Sting', qty: 1, unit: null, rate: 525, amount: 525, doubt: false }, { item: 'Rest', qty: 1, unit: null, rate: 1990, amount: 1990, doubt: false }], ...o })

describe('parchi print', () => {
  it('writes amounts in words', () => {
    expect(inWords(2515)).toBe('Two Thousand Five Hundred Fifteen Only')
    expect(inWords(24500)).toBe('Twenty Four Thousand Five Hundred Only')
    expect(inWords(150000)).toBe('One Lakh Fifty Thousand Only')
  })
  it('no paid amount means the whole total is balance', () => {
    const [b] = toBills([row({})] as never, '2026-12-01', '2026-12-31')
    expect(b).toMatchObject({ total: 2515, paid: 0, balance: 2515, check: false })
  })
  it('flags a bill whose items do not add up, keeps the latest copy, drops other months', () => {
    const bills = toBills([row({ total_paise: 230300 }), row({ id: 'y', created_at: '2026-12-11T00:00:00Z' }), row({ id: 'z', slip_date: '2026-11-30' })] as never, '2026-12-01', '2026-12-31')
    expect(bills.map((b) => [b.id, b.check])).toEqual([['y', false]])
  })
})
