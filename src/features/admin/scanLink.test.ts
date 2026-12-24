import { describe, expect, it } from 'vitest'
import { POOL_ID, piecesMode, aliasKey, autoVariant, billArgs, expandPool, flavourOf, isPoolText, poolMembers, buildPrefill, fromBill, learnItems, restAction, truckShort, uuidFromHex } from './scanLink'

const cat = [
  { variant_id: 'v-tetra', label: 'Slice Tetra 125 ml', trade_paise: 31500 },
  { variant_id: 'v-aq', label: 'Aquafina 1 L', trade_paise: 14000 },
]
const shop = { id: 's1', name: 'Om Juice', phone: null, locality: null, owner_name: null }
const line = (o: Record<string, unknown>) => ({ item: 'x', qty: 1, unit: null, rate: 100, amount: 100, doubt: false, variantId: 'v', ...o })
const slip = (o: Record<string, unknown> = {}) => ({ items: [line({})], total: 100, paidAmount: null, balance: null, paid: null, payment: null, date: '2026-12-21', ...o }) as never

describe('aliasKey', () => {
  it('ignores case, spaces and punctuation, keeps Hindi', () => {
    expect(aliasKey(' A.F ')).toBe('af')
    expect(aliasKey('टेट्रा पैक')).toBe('टेट्रापैक')
  })
})
describe('autoVariant', () => {
  it('uses a remembered link first', () => expect(autoVariant('zzz', 1, cat, new Map([['zzz', 'v-aq']]))).toBe('v-aq'))
  it('ignores a link to a product no longer in the list', () => expect(autoVariant('zzz', 1, cat, new Map([['zzz', 'gone']]))).toBeNull())
  it('picks the single fitting product', () => expect(autoVariant('Tetra', 315, cat, new Map())).toBe('v-tetra'))
  it('leaves unknown names for the manager', () => expect(autoVariant('qwerty', 50, cat, new Map())).toBeNull())
})
describe('uuidFromHex', () => {
  it('is stable and uuid shaped', () => {
    const a = uuidFromHex('ab'.repeat(32))
    expect(a).toBe(uuidFromHex('ab'.repeat(32)))
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})
describe('buildPrefill', () => {
  it('fills a cash bill', () => {
    const r = buildPrefill(slip(), shop, 'act', '2026-12-21')
    expect('prefill' in r && r.prefill).toMatchObject({ mode: 'cash', pay: 'full', lines: [{ variant_id: 'v', qty: 1, rate: '100' }], day: '2026-12-21' })
  })
  it('asks for a product when one is missing', () => {
    expect(buildPrefill(slip({ items: [line({ variantId: null })] }), shop, 'a', 'd')).toHaveProperty('problem')
  })
  it('turns a lower written total into a discount', () => {
    const r = buildPrefill(slip({ total: 90 }), shop, 'a', 'd')
    expect('prefill' in r && r.prefill.discount).toBe('10')
  })
  it('maps online to upi and baki to unpaid', () => {
    const on = buildPrefill(slip({ payment: 'online' }), shop, 'a', 'd'), cr = buildPrefill(slip({ payment: 'credit' }), shop, 'a', 'd')
    expect('prefill' in on && on.prefill.mode).toBe('upi')
    expect('prefill' in cr && cr.prefill.pay).toBe('none')
  })
  it('cash + online: cash part received, the rest goes in as UPI', () => {
    const r = buildPrefill(slip({ payment: 'mixed', paidAmount: 30 }), shop, 'a', 'd')
    expect('prefill' in r && r.prefill).toMatchObject({ mode: 'cash', pay: 'part', recv: '30', upiRest: true })
  })
  it('cheque: the bill opens on cheque', () => {
    const r = buildPrefill(slip({ payment: 'cheque' }), shop, 'a', 'd')
    expect('prefill' in r && r.prefill).toMatchObject({ mode: 'cheque', pay: 'full' })
  })
  it('keeps the part paid in cash', () => {
    const r = buildPrefill(slip({ payment: 'credit', paidAmount: 40, balance: 60 }), shop, 'a', 'd')
    expect('prefill' in r && r.prefill).toMatchObject({ pay: 'part', recv: '40' })
  })
})

describe('the app bill corrects the scan', () => {
  const bill = { id: 'b1', number: 'C-12', shop_id: 's1', total_paise: 81000, paid_paise: 81000, mode: 'cash' as const,
    lines: [{ variant_id: 'v400', item: 'Pepsi 400ml', qty: 1, price_paise: 53000 }, { variant_id: 'vaq', item: 'Aquafina 1L', qty: 2, price_paise: 14000 }] }
  const read = { ...(slip({ total: 530, items: [line({ item: '1100 (Mix)', qty: 1, rate: 530, amount: 530, variantId: null }), line({ item: 'A.F', qty: 2, rate: 1110, amount: 280, variantId: null })] }) as object), shop: 'x', shopRoman: null, flags: [], doubt: [], note: null, billNo: '629' } as never
  it('takes the bill total, items and payment', () => {
    const s = fromBill(read, bill) as unknown as { total: number; items: { variantId: string; rate: number }[]; payment: string }
    expect(s.total).toBe(810); expect(s.items.map((i) => i.variantId)).toEqual(['v400', 'vaq']); expect(s.items[1].rate).toBe(140); expect(s.payment).toBe('cash')
  })
  it('a part-paid bill becomes baki with the cash part', () => {
    const s = fromBill(read, { ...bill, paid_paise: 30000 }) as unknown as { payment: string; paidAmount: number; balance: number }
    expect(s).toMatchObject({ payment: 'credit', paidAmount: 300, balance: 510 })
  })
  it('learns written names from lines it can place', () => {
    expect(learnItems(read, bill)).toEqual([{ written: '1100 (Mix)', variant: 'v400' }, { written: 'A.F', variant: 'vaq' }])
  })
})

describe('a parchi becomes a bill', () => {
  const p = { action: 'a', shop, lines: [{ variant_id: 'v', qty: 2, rate: '315' }], mode: 'cash' as const, pay: 'full' as const, day: '2026-12-21' }
  it('a truck bill keeps the trip day and goes on the loading', () => {
    expect(billArgs(p, { planId: 'plan', today: '2026-12-22' })).toMatchObject({ rpc: 'counter_sale_save_dated', args: { p_plan: 'plan', p_day: null, p_mode: 'cash', p_received: null, p_lines: [{ price_paise: 31500 }] } })
  })
  it('a counter bill of an earlier day carries its date', () => expect(billArgs(p, { today: '2026-12-22' }).args.p_day).toBe('2026-12-21'))
  it('cash + online: cash received, the rest as UPI', () => {
    expect(billArgs({ ...p, pay: 'part', recv: '300', upiRest: true }, { today: '2026-12-21' })).toMatchObject({ upiRestPaise: 33000, args: { p_received: 30000 } })
  })
  it('cheque uses the cheque save with its details', () => {
    expect(billArgs({ ...p, mode: 'cheque' }, { today: 'x', cheque: { no: '123456', bank: ' SBI ', date: '2026-12-21', party: '' } }))
      .toMatchObject({ rpc: 'counter_sale_save_cheque', args: { p_amount: null, p_cheque: { no: '123456', bank: 'SBI', party: null } } })
  })
  it('truck stock is checked over all new bills together', () => {
    expect([...truckShort([{ lines: [{ variant_id: 'v', qty: 2 }] }, { lines: [{ variant_id: 'v', qty: 2 }] }], new Map([['v', 3]]))]).toEqual([['v', 1]])
  })
  it('the UPI part has its own fixed action id', () => {
    const a = '0123abcd-4567-4ef0-89ab-cdef01234567'
    expect(restAction(a)).toBe(restAction(a)); expect(restAction(a)).not.toBe(a)
  })
})

describe('400 ml as one pool', () => {
  const cat = [
    { variant_id: 'p7', label: '7UP 400ml PET All Flavours', trade_paise: 53000, units: 30 }, { variant_id: 'pm', label: 'Mirinda 400ml PET All Flavours', trade_paise: 53000, units: 30 },
    { variant_id: 'pd', label: 'Mountain Dew 400ml PET All Flavours', trade_paise: 53000, units: 30 }, { variant_id: 'pp', label: 'Pepsi 400ml PET All Flavours', trade_paise: 53000, units: 30 },
    { variant_id: 'pb', label: 'Pepsi Black 400ml PET All Flavours', trade_paise: 53000, units: 30 }, { variant_id: 'can', label: 'Mirinda 300ml Can', trade_paise: 53000, units: 24 },
  ]
  const members = poolMembers(cat)
  it('knows what a 400 line is', () => {
    expect(['400 (P)', '400 (MD)', '400 (Mix)', '400', '400ml'].every(isPoolText)).toBe(true)
    expect(['Aquafina 1L', '1400', '4000', 'Mirinda 400 can'].some(isPoolText)).toBe(false)
    expect(members.map((m) => m.id)).toEqual(['p7', 'pm', 'pd', 'pp', 'pb'])
  })
  it('a 400 line is picked as the pool, whatever the price', () => {
    expect(autoVariant('400 (P)', 530, cat, new Map())).toBe(POOL_ID)
    expect(autoVariant('400 (Mix)', 520, cat, new Map([['400mix', 'pp']]))).toBe(POOL_ID)
  })
  it('letters name the flavour', () => {
    const f = (t: string) => cat.find((c) => flavourOf(t)?.test(c.label))?.variant_id ?? null
    expect([f('400 (P)'), f('400 (D)'), f('400 (MD)'), f('400 (7up)'), f('400 (Mirinda)'), f('400 (Mix)'), f('400')]).toEqual(['pp', 'pd', 'pd', 'p7', 'pm', null, null])
  })
  const lines = (qty: number): { variant_id: string; qty: number; rate: string }[] => [{ variant_id: POOL_ID, qty, rate: '530' }]
  it('takes the written flavour first, then the flavour with most left', () => {
    const avail = new Map([['pp', 2], ['pd', 6], ['p7', 5], ['pm', 5]])
    expect(expandPool(lines(3), ['400 (P)'], avail, members)).toEqual({ lines: [{ variant_id: 'pp', qty: 2, rate: '530' }, { variant_id: 'pd', qty: 1, rate: '530' }] })
    expect(avail.get('pp')).toBe(0); expect(avail.get('pd')).toBe(5)
  })
  it('Mix takes the flavour with the most left', () => {
    expect(expandPool(lines(1), ['400 (Mix)'], new Map([['pp', 2], ['pd', 6], ['p7', 5]]), members)).toEqual({ lines: [{ variant_id: 'pd', qty: 1, rate: '530' }] })
  })
  it('works in pieces and stops when all flavours together are short', () => {
    const r = expandPool(lines(0.5), ['400 (D)'], new Map([['pd', 0.2], ['pp', 1]]), members) as { lines: { variant_id: string; qty: number }[] }
    expect(r.lines.map((l) => l.variant_id)).toEqual(['pd', 'pp']); expect(r.lines.reduce((a, l) => a + l.qty, 0)).toBeCloseTo(0.5, 5)
    expect(expandPool(lines(3), ['400'], new Map([['pd', 1], ['pp', 1]]), members)).toMatchObject({ problem: expect.stringContaining('only 2 cases left') })
  })
  it('other lines just come off the stock', () => {
    const avail = new Map([['x', 3]])
    expect(expandPool([{ variant_id: 'x', qty: 2, rate: '100' }], ['x'], avail, members)).toEqual({ lines: [{ variant_id: 'x', qty: 2, rate: '100' }] })
    expect(avail.get('x')).toBe(1)
  })
})
describe('loose pieces', () => {
  const can = { casePrice: 775, units: 24 }
  const unit = (id: string) => (id === 'can' ? can : id === 'aq' ? { casePrice: 140, units: 12 } : null)
  const slip = (qty: number, rate: number, v: string) => ({ items: [{ item: 'Can (M-P)', qty, unit: null, rate, amount: qty * rate, doubt: false, variantId: v }], total: qty * rate, paidAmount: null, balance: null, paid: null, payment: null, date: '2026-12-22' }) as never
  it('knows 6 x 32 on a can is 6 pieces, and 6 x 768 is 6 cases', () => {
    expect(piecesMode(6, 32, can)).toBe(true); expect(piecesMode(6, 768, can)).toBe(false); expect(piecesMode(6, 775, can)).toBe(false)
    expect(piecesMode(1, 530, { casePrice: 530, units: 30 })).toBe(false); expect(piecesMode(1.5, 32, can)).toBe(false); expect(piecesMode(6, 32, null)).toBe(false)
  })
  it('the bill line is a fraction of a case at the case rate, and the total still adds up', () => {
    const r = buildPrefill(slip(6, 32, 'can'), shop, 'a', 'd', unit)
    expect('prefill' in r && r.prefill).toMatchObject({ lines: [{ variant_id: 'can', qty: 0.25, rate: '768' }] })
    expect('prefill' in r && r.prefill.discount).toBeUndefined()
  })
  it('without unit info nothing changes', () => {
    const r = buildPrefill(slip(6, 32, 'can'), shop, 'a', 'd')
    expect('prefill' in r && r.prefill).toMatchObject({ lines: [{ qty: 6, rate: '32' }] })
  })
})