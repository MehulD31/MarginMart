import { describe, expect, it } from 'vitest'
import { AUTO_BOOK_FROM, bookedText, reconcileText } from './oms-sync.mjs'

describe('auto-booked Pepsi bill message', () => {
  it('booked: cases, total with GST, and items not in the catalogue', () => {
    const s = bookedText({ status: 'booked', invoice_no: '5348045685', on: '2026-12-05', cases: 608, total_paise: 14873700,
      missing: [{ description: 'CB MILK PISTA 180ML PET24 RS30', qty: 30 }] }, [])
    expect(s).toContain('Pepsi bill 5348045685')
    expect(s).toContain('608 peti')
    expect(s).toContain('₹1,48,737')
    expect(s).toContain('CB MILK PISTA 180ML PET24 RS30: 30 peti')
  })
  it('booked with nothing missing has no warning', () => {
    expect(bookedText({ status: 'booked', invoice_no: '1', cases: 5, total_paise: 100000, missing: [] }, [])).not.toContain('⚠️')
  })
  it('error: tells to enter it by hand, with the case count from the bill', () => {
    const s = bookedText({ status: 'error', invoice_no: '77', error: 'boom <x>' }, [{ invoice_no: '77', qty: 4 }, { invoice_no: '77', qty: 6 }])
    expect(s).toContain('10 peti')
    expect(s).toContain('haath se')
    expect(s).toContain('boom &lt;x&gt;')
  })
  // the 10 Dec bill: typed in by hand as RV0001603707, portal number 5348045739, three lines different
  const fix10 = { status: 'fixed', invoice_no: 'RV0001603707 / 5348045739', total_paise: 39711100, changes: [
    { item: 'Pepsi Black 330ml Can', from: 0, to: 5, cost_from: null, cost_to: 80900 },
    { item: 'Sting 200ml RGB CSD', from: 0, to: 5, cost_from: null, cost_to: 23300 },
    { item: 'Pepsi 330ml Can', from: 5, to: 0, cost_from: 80900, cost_to: null }] }
  it('same_as: already typed in by hand, not booked again, entry corrected to the bill', () => {
    const s = bookedText({ status: 'same_as', invoice_no: '5348045739', typed_as: 'RV0001603707', fix: fix10 }, [])
    expect(s).toContain('pehle se Purchases me hai')
    expect(s).toContain('RV0001603707')
    expect(s).toContain('dobara add nahi kiya')
    expect(s).toContain('bill ke hisaab se entry theek kar di')
    expect(s).toContain('Pepsi 330ml Can: 5 → <b>0</b> peti')
    expect(s).toContain('₹3,97,111')
    expect(bookedText({ status: 'same_as', invoice_no: '1', typed_as: 'X', fix: { status: 'same' } }, [])).toContain('Saari lines bill se milti hain')
    expect(bookedText({ status: 'same_as', invoice_no: '1', typed_as: 'X', fix: { status: 'missing', missing: [{ description: 'NEW SKU', qty: 3 }] } }, []))
      .toContain('NEW SKU: 3 peti')
  })
  it('reconcile: a purchase different from its Pepsi bill, made equal', () => {
    const s = reconcileText({ ...fix10, changes: [{ item: 'Sting PET 250ml (Red)', from: 640, to: 645, cost_from: 47000, cost_to: 47800 }] })
    expect(s).toContain('Purchases RV0001603707 / 5348045739')
    expect(s).toContain('640 → <b>645</b> peti (rate ₹470 → ₹478)')
  })
  it('only bills from the K.D. Foods switch are booked', () => { expect(AUTO_BOOK_FROM).toBe('2026-12-02') })
})
