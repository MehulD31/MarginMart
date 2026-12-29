import { describe, expect, it } from 'vitest'
import { bankText, bounceText, chequeText, dayText, fieldText, gstAutoText, rs, smartText, stockText, weekText } from './report.mjs'

const empty = { day: '2026-11-08', counter: { bills: 0, cases: 0, total_paise: 0, cash_paise: 0, upi_paise: 0, margin_paise: 0, below_cost_lines: 0 },
  route: { bills: 0, cases: 0, total_paise: 0 }, collected: { cash_paise: 0, upi_paise: 0 }, top_items: [], trucks: [], open_orders_tomorrow: 0 }

describe('rs', () => {
  it('formats paise as Indian rupees', () => {
    expect(rs(12345600)).toBe('₹1,23,456')
    expect(rs(null)).toBe('₹0')
  })
})

describe('dayText', () => {
  it('says plainly when nothing happened', () => {
    const { text, cases } = dayText(empty)
    expect(cases).toBe(0)
    expect(text).toContain('Abhi tak koi bikri ya vasooli nahi.')
    expect(text).not.toContain('Counter:')
  })
  it('adds counter + route cases and flags closing problems', () => {
    const d = { ...empty, counter: { ...empty.counter, bills: 2, cases: 30, total_paise: 1500000, cash_paise: 1000000, upi_paise: 500000, margin_paise: 60000, below_cost_lines: 1 },
      route: { bills: 3, cases: 20, total_paise: 1000000 },
      top_items: [{ item: 'Sting Sting', cases: 25 }],
      trucks: [{ route: 'V1', status: 'out', closed: false }, { route: 'V2', status: 'closed', closed: true, cash_received: true, expected_cash_paise: 500000, handed_cash_paise: 450000 }] }
    const { text, cases } = dayText(d)
    expect(cases).toBe(50)
    expect(text).toContain('Kul 50 peti · ₹25,000')
    expect(text).toContain('Sabse zyada: Sting 25')
    expect(text).toContain('V1: truck abhi tak close nahi hua')
    expect(text).toContain('V2: cash ₹500 kam')
    expect(text).toContain('1 line buy price se kam')
  })
  it('shows a truck closed with cases short in red, with the vehicle and reason', () => {
    const d = { ...empty, trucks: [{ route: 'Direct sales', vehicle: 'Vehicle 1', status: 'closed', closed: true, cash_received: true, expected_cash_paise: 0, handed_cash_paise: 0, short_cases: 3, close_note: '2 broken, 1 missing' },
      { route: 'R2', vehicle: 'Vehicle 2', status: 'closed', closed: true, cash_received: true, short_cases: 0 }] }
    const { text } = dayText(d)
    expect(text).toContain('🔴 Vehicle 1: 3 peti kam (2 broken, 1 missing)')
    expect(text).not.toContain('Vehicle 2')
  })})

describe('weekText', () => {
  it('compares with last week and links sleeping shops', () => {
    const day = (iso, cases) => ({ ...empty, day: iso, counter: { ...empty.counter, cases, total_paise: cases * 50000 } })
    const w = { end: '2026-11-07', days: [day('2026-11-01', 10), day('2026-11-02', 30)], prev_week_counter_cases: 20, prev_week_route_cases: 0, new_shops: 1,
      today: { dues: { total_paise: 0, overdue_paise: 0, top: [] } } }
    const { text, cases } = weekText(w, [{ name: 'Gupta', locality: 'Supela', days: 12, phone: '9876543210' }], () => 'LINK')
    expect(cases).toBe(40)
    expect(text).toContain('40 peti (pichhla hafta 20, +100%)')
    expect(text).toContain('Best din: 2 Nov (30 peti)')
    expect(text).toContain('• Gupta · Supela: 12 din\n  LINK')
  })
})

describe('smartText', () => {
  it('lists late shops with their usual order, run-outs and untapped areas', () => {
    const s = { name: 'Gupta Store', owner: 'Ramesh', phone: '9876543210', gap: 4, lateBy: 2, since: 6, likely: [{ label: 'Sting PET 250ml (Red)', qty: 5 }], recommend: [{ label: 'Nimbooz 345ml' }] }
    const a = { kpi: { all: { bills: 5 } }, callToday: [s], dueSoon: [], sold: [{ label: 'Nimbooz 345ml', coverDays: 2, onHand: 10, reorder: 40 }], deadStock: [], prospects: [{ area: 'Supela' }], totalShops: 700, buyers: 16 }
    const text = smartText(a, () => 'LINK')
    expect(text).toContain('Gupta Store · Ramesh (2 din late)')
    expect(text).toContain('LINK')
    expect(text).toContain('~2 din (10 peti), 40 mangao')
    expect(text).toContain('Supela')
  })
  it('says nothing when there are no bills', () => { expect(smartText({ kpi: { all: { bills: 0 } } })).toBeNull() })
})

describe('bank statement (morning)', () => {
  const s = (account, created_at) => ({ account, created_at: `${created_at}T05:00:00Z` })
  it('asks for the first uploads, then every 5 days, and counts cheques waiting', () => {
    expect(bankText([], 0, '2026-12-20')).toContain('KD Foods account ka statement abhi tak upload nahi hua')
    expect(bankText([], 0, '2026-12-20')).toContain('Fortifit account ka purana statement')
    expect(bankText([s('kdfoods', '2026-12-10'), s('fortifit', '2026-12-10')], 0, '2026-12-17')).toContain('7 din se upload nahi hua')
    expect(bankText([s('kdfoods', '2026-12-18'), s('fortifit', '2026-12-10')], 3, '2026-12-20')).toBe('\n🏦 Bank statement (website → Bank statement):\n• 3 cheque credit abhi dukan se match nahi hue')
  })
  it('says nothing when all is up to date', () => {
    expect(bankText([s('kdfoods', '2026-12-18'), s('fortifit', '2026-12-10')], 0, '2026-12-20')).toBeNull()
  })
})
describe('cheques (morning, events)', () => {
  const x = (o) => ({ shop: 'Sao Kirana', amount_paise: 600000, bank: 'SBI', cheque_no: '123456', cheque_date: '2026-12-14', days: 0, ...o })
  it('deposit today, date soon, not cleared, expiring', () => {
    const t = chequeText({ deposit: [x(), x({ shop: 'Rainbow Bar', days: -2, cheque_date: '2026-12-12' })], soon: [x({ days: 1, cheque_date: '2026-12-15' })],
      uncleared: [x({ shop: 'Punjab Bar' })], expiring: [x({ days: -85, cheque_date: '2026-09-20' })] })
    expect(t).toContain('Aaj bank me jama karo (2 cheque, ₹12,000)')
    expect(t).toContain('• Sao Kirana: ₹6,000 · SBI 123456')
    expect(t).toContain('date 12 Dec nikal gayi (2 din)')
    expect(t).toContain('15 Dec (kal)')
    expect(t).toContain('clear hua?')
    expect(t).toContain('3 mahine me cheque bekaar')
    expect(t.startsWith('\n🏦')).toBe(true)
  })
  it('only a soon cheque: no blank line at the top of the block', () => { expect(chequeText({ deposit: [], soon: [x({ days: 2 })] }).startsWith('\n⏰')).toBe(true) })
  it('nothing to do -> null', () => { expect(chequeText({ deposit: [], soon: [], uncleared: [], expiring: [] })).toBeNull(); expect(chequeText(null)).toBeNull() })
  it('bounce alert puts it back on the khata', () => {
    expect(bounceText(x({ reason: 'insufficient funds' }))).toContain('Cheque bounce: Sao Kirana · ₹6,000 · SBI 123456\nKaaran: insufficient funds')
  })
})

describe('GST bill made by itself', () => {
  it('names the bill, shop, amount and parchi', () => {
    expect(gstAutoText({ status: 'issued', number: 'KD/26-27/0001', buyer: { name: 'Gandhi Paan Masala' }, total_paise: 5445000, parchi_no: 'KD-00511' }))
      .toContain('GST bill KD/26-27/0001 bana: Gandhi Paan Masala · ₹54,450 (parchi KD-00511)')
  })
  it('says which items need an HSN', () => { expect(gstAutoText({ status: 'missing', parchi_no: 'KD-00050', items: ['Ad Rush Can'] })).toContain('Ad Rush Can') })
})

describe('stock value (weekly)', () => {
  const totals = { bought_paise: 209429247, bought_cases: 6116, sold_cost_paise: 135670936, sold_cases: 3495.08, truck_paise: 9559257, truck_cases: 288.5,
    left_paise: 64453489, left_cases: 2338.42, gap_cases: 0, gap_paise: 16802 }
  it('bought, sold, on trucks, left, and old open trips (9 Dec numbers)', () => {
    const text = stockText({ totals, today: '2026-12-09', open_trips: [{ date: '2026-12-08', vehicle: 'Vehicle 2' }, { date: '2026-12-09', vehicle: 'Vehicle 1' }] })
    expect(text).toContain('Khareeda: ₹20,94,292.47 (6116 peti)')
    expect(text).toContain('Godown me bacha: ₹6,44,534.89 (2338.4 peti)')
    expect(text).toContain('Har peti ka hisaab mil gaya')
    expect(text).toContain('1 purani trip close nahi hui: 8 Dec Vehicle 2')
  })
  it('flags a gap', () => { expect(stockText({ totals: { ...totals, gap_cases: 12, gap_paise: 600000 } })).toContain('12 peti (₹6,000) ka hisaab nahi mila') })
  it('nothing before the first purchase', () => { expect(stockText({ totals: { bought_paise: 0 } })).toBeNull() })
})
describe('fieldText', () => {
  it('is empty on a day with no field work', () => expect(fieldText({ visits: 0, new_shops: 0, people: [] })).toBe(''))
  it('lists visits, results and people', () => {
    const s = fieldText({ visits: 5, shops_visited: 4, converted: 1, converted_paise: 52000, new_shops: 2, results: { later: 2, order: 1, closed: 0 },
      people: [{ name: 'Happy', visits: 5, shops: 4, added: 2, orders: 1, order_paise: 52000 }] })
    expect(s).toContain('<b>5</b> visit (4 dukan)')
    expect(s).toContain('₹520')
    expect(s).toContain('baad me 2, order mila 1')
    expect(s).not.toContain('band')
    expect(s).toContain('Happy: 5 visit, 2 nayi dukan, 1 order')
  })
})
