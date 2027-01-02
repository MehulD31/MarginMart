import { describe, expect, it } from 'vitest'
import { bookChecks, byVehicle, fromApp, inWords, loadedOn, mergeBills, ranges, toBills } from './parchiPrint'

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
  it('book check: pages missing in between, saved twice, scanned under two vehicles', () => {
    const v = (vehicle: string) => ({ day: '2026-12-09', vehicle })
    const bills = toBills([row({ id: 'a', bill_no: '317', slip_date: '2026-12-11', scan_batch: v('Sanjay Kumar') }),
      row({ id: 'b', bill_no: '320', slip_date: '2026-12-12', scan_batch: v('Sanjay Kumar') }),
      row({ id: 'c', bill_no: '320', slip_date: '2026-12-13', scan_batch: v('Sanjay D') }),
      row({ id: 'd', bill_no: '55', slip_date: '2026-12-01', scan_batch: v('Sanjay Kumar') })] as never, '2026-12-01', '2026-12-31')
    const [b1, b4] = bookChecks(bills)
    expect(b1).toMatchObject({ book: 1, scanned: 1, missing: [], vehicles: ['Sanjay Kumar'] })
    const loads = new Map([['2026-12-11', ['91']], ['2026-12-12', ['91', '96']], ['2026-12-13', ['91']]])
    expect(loadedOn(b4.days, loads)).toEqual([{ vehicle: '91', hit: 3, of: 3 }, { vehicle: '96', hit: 1, of: 3 }])
    expect(b4).toMatchObject({ book: 4, from: 301, to: 400, scanned: 2, missing: [318, 319], twice: [320], vehicles: ['Sanjay D', 'Sanjay Kumar'],
      first: '2026-12-11', last: '2026-12-13' })
  })
  it('groups a day by vehicle with number ranges', () => {
    expect(ranges([5, 1, 2, 3, 7, 8])).toEqual(['1–3', '5', '7–8'])
    const v = (vehicle: string) => ({ day: '2026-12-11', vehicle })
    const bills = toBills([row({ id: 'a', bill_no: '317', scan_batch: v('91') }), row({ id: 'b', bill_no: '318', scan_batch: v('91') }),
      row({ id: 'c', bill_no: '178', scan_batch: v('96') })] as never, '2026-12-01', '2026-12-31')
    expect(byVehicle(bills).map((g) => [g.vehicle, g.bills.length, g.ranges, g.books])).toEqual([['91', 2, ['317–318'], [4]], ['96', 1, ['178'], [2]]])
  })
  it('app bills: IST date, part payment leaves a balance, voided ones dropped, linked scans not printed twice', () => {
    const sale = (o: object) => ({ id: 's1', number: 'C-12', at: '2026-12-05T20:00:00Z', shop: 'Chai Hunt', total_paise: 66000, voided: false, vehicle: '91',
      lines: [{ item: 'Kesar Badam', qty: 1, price_paise: 52000 }, { item: 'Aura 1L', qty: 1, price_paise: 14000 }], ...o })
    const [b] = fromApp([sale({ paid_paise: 16000 }), sale({ id: 's2', voided: true })], '2026-12-01', '2026-12-31')
    expect(b).toMatchObject({ date: '2026-12-06', total: 660, paid: 160, balance: 500, vehicle: '91' })
    expect(b.lines.map((l) => l.amount)).toEqual([520, 140])
    const scans = toBills([row({ id: 'linked' }), row({ id: 'free', bill_no: '101' })] as never, '2026-12-01', '2026-12-31')
    expect(mergeBills([b], scans, new Set(['linked'])).map((x) => x.id)).toEqual(['s1', 'free'])
  })
})