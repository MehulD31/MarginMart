import { describe, expect, it } from 'vitest'
import { aliasKey, autoVariant, buildPrefill, uuidFromHex } from './scanLink'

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
