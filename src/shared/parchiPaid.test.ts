import { describe, expect, it } from 'vitest'
import { cleanSlip, paidBal, paySplit } from './parchiScan.js'
import { candidates } from './parchiPrice.js'

const item = { item: 'x', qty: 1, rate: 530, amount: 530 }

describe('Paid and Bal. boxes', () => {
  it('bill 629: Total 530, +280 in Paid, 810 in Bal. is a scratch addition, so full paid', () => {
    expect(paidBal(810, 280, 810)).toEqual({ paidAmount: null, balance: null })
    const s = cleanSlip({ shop: 'Gopal Ji', items: [item], total: 810, paid_amount: 280, balance: 810, payment: 'credit' })
    expect(s.paidAmount).toBeNull(); expect(s.balance).toBeNull(); expect(s.payment).toBeNull()
    const p = paySplit(s)
    expect(p).toMatchObject({ mode: 'cash', cash: 810, credit: 0 })
  })
  it('a real part payment adds up and stays', () => {
    expect(paidBal(810, 500, 310)).toEqual({ paidAmount: 500, balance: 310 })
    const p = paySplit(cleanSlip({ shop: 'a', items: [item], total: 810, paid_amount: 500, balance: 310 }))
    expect(p).toMatchObject({ cash: 500, credit: 310 })
  })
  it('Bal. = total with Paid empty is a fully unpaid bill', () => {
    expect(paidBal(810, null, 810)).toEqual({ paidAmount: null, balance: 810 })
    expect(paySplit(cleanSlip({ shop: 'a', items: [item], total: 810, balance: 810 }))).toMatchObject({ mode: 'credit', credit: 810 })
  })
  it('the word baki still means credit', () => {
    expect(paySplit(cleanSlip({ shop: 'a', items: [item], total: 810, payment: 'credit', balance_text: 'baki' }))).toMatchObject({ mode: 'credit', credit: 810 })
  })
})

describe('Tetra written by hand', () => {
  const cat = [{ variant_id: 't', label: 'Slice Tetra 125ml', trade_paise: 31500 }, { variant_id: 'a', label: 'Aquafina 1L', trade_paise: 14000 }]
  it('a misread "टेंड्श पेय" still finds the Tetra pack', () => expect(candidates('टेंड्श पेय', cat).map((c) => c.variant_id)).toEqual(['t']))
})
