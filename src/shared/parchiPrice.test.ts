import { describe, expect, it } from 'vitest'
import { candidates, checkRate, priceFlags } from './parchiPrice.js'

// A slice of the real price list (counter_catalog, 21 Dec 2026): label, trade price in rupees.
const L = (label: string, rs: number) => ({ label, trade_paise: rs * 100 })
const CAT = [
  L('Aquafina 1L', 140), L('Aquafina 250ml', 180), L('Aquafina 500ml', 190), L('300ml Soda', 195), L('750ml Soda', 380),
  L('Pepsi 400ml PET All Flavours', 530), L('7UP 400ml PET All Flavours', 530), L('Mirinda 400ml PET All Flavours', 530), L('Mountain Dew 400ml PET All Flavours', 530),
  L('Pepsi 300ml Can', 775), L('7UP 300ml Can', 775), L('Pepsi 330ml Can', 850), L('Ad Rush Can', 1051),
  L('Slice Tetra 125ml', 315), L('Mix Fruit / Apple / Litchi Tetra 125ml', 300), L('Tropicana Tetra 180ml', 420),
  L('Kesar Badam Creambell Kesar Badam 180ml', 539), L('Chocolate Creambell Milk 180ml', 615), L('Pista Creambell Milk 180ml', 615),
  L('Nimbooz 345ml', 535), L('Sting PET 250ml (Red)', 525), L('Sting 200ml RGB CSD', 262), L('Sting Classic 180ml', 715),
]

describe('what the manager writes -> price-list rows', () => {
  it('finds the rows for the short names', () => {
    expect(candidates('A.F', CAT).map((r) => r.label)).toContain('Aquafina 1L')
    expect(candidates('A.F 500 ml', CAT).map((r) => r.label)).toEqual(['Aquafina 500ml'])
    expect(candidates('1 Ltr. Aqua', CAT).map((r) => r.label)).toEqual(['Aquafina 1L'])
    expect(candidates('400 (P.D)', CAT)).toHaveLength(4)
    expect(candidates('tetra पेक', CAT).some((r) => r.label === 'Slice Tetra 125ml')).toBe(true)
    expect(candidates('क्रीम बेल', CAT).map((r) => r.label)).toContain('Pista Creambell Milk 180ml')
    expect(candidates('Kashar', CAT)).toHaveLength(1)
    for (const n of ['Nibos', 'NiBoos', 'Niboos']) expect(candidates(n, CAT).map((r) => r.label)).toEqual(['Nimbooz 345ml'])
    expect(candidates('Sting', CAT).length).toBeGreaterThan(1)
    expect(candidates('Soda', CAT)).toHaveLength(2)
  })
  it('an item nobody can place gets no candidates', () => {
    expect(candidates('100 (Mix)', CAT)).toEqual([])
    expect(candidates('टेंड्रा पेज', CAT).every((c) => /tetra/i.test(c.label))).toBe(true)   // a misread Tetra pack (owner, 22 Dec: it is Slice Tetra)
    expect(candidates('', CAT)).toEqual([])
  })
})

describe('the rates written on 21 Dec 2026', () => {
  const fine: [string, number][] = [
    ['A.F', 140], ['A.F', 130], ['1 Ltr. Aqua', 140], ['A.F 500 ml', 180], ['tetra पेक', 315], ['Soda', 380], ['SoDa', 380],
    ['Nibos', 500], ['Nibos', 530], ['NiBoos', 530], ['Kashar', 510], ['Kashar', 530], ['kesor Badam', 520], ['Sting', 525], ['Sting', 520], ['Sting', 510], ['Sting', 500],
    ['400 (P.D)', 530], ['400 (Mix)', 525], ['400 (M)', 530], ['Can', 750], ['क्रीम बेल', 615], ['100 (Mix)', 525],
  ]
  it.each(fine)('%s at ₹%i is accepted', (item, rate) => { expect(checkRate(item, rate, CAT).ok).toBe(true) })

  it('queries the misread digits and says what the list says', () => {
    expect(checkRate('A.F', 110, CAT)).toMatchObject({ ok: false, suggest: 140, label: 'Aquafina 1L' })      // bill 631, 630
    expect(checkRate('A.F', 1110, CAT)).toMatchObject({ ok: false })
    expect(checkRate('Sting', 5250, CAT).ok).toBe(false)
    expect(checkRate('400 (Mix)', 130, CAT)).toMatchObject({ ok: false, suggest: 530 })
    expect(checkRate('tetra पेक', 115, CAT)).toMatchObject({ ok: false, suggest: 300 })                      // nearest of the tetra rows
  })
  it('an unknown item or a missing rate is never queried', () => {
    expect(checkRate('100 (Mix)', 99999, CAT)).toMatchObject({ ok: true, known: false })
    expect(checkRate('A.F', null, CAT).ok).toBe(true)
    expect(checkRate('A.F', 0, CAT).ok).toBe(true)
  })
})

describe('flags for a slip, and the manager confirming a line', () => {
  const slip = { items: [{ item: 'Sting', rate: 520 }, { item: 'hoo (Mix)', rate: 525 }, { item: 'A.F', rate: 110 }] } as never
  it('flags only the wrong line, with the list price to take', () => {
    const f = priceFlags(slip, CAT)
    expect(f).toHaveLength(1)
    expect(f[0]).toMatchObject({ code: 'price_list', line: 2, suggest: 140 })
    expect(f[0].msg).toContain('price list says ₹140 (Aquafina 1L) or ₹180 / ₹190, written ₹110')
  })
  it('a line the manager confirmed as written is not queried again', () => {
    expect(priceFlags(slip, CAT, [2])).toEqual([])
  })
})


describe('per-piece rates', () => {
  const CAT2 = [{ variant_id: 'can', label: 'Pepsi 300ml Can', trade_paise: 77500, units: 24 }]
  it('a can written at its piece price is not queried; a wrong price still is', () => {
    expect(checkRate('Can (M-P) pepsi', 32, CAT2).ok).toBe(true)
    expect(checkRate('pepsi can', 400, CAT2).ok).toBe(false)
  })
})
