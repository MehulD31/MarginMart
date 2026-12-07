import { describe, expect, it } from 'vitest'
import { AUTO_BOOK_FROM, bookedText } from './oms-sync.mjs'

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
  it('only bills from the K.D. Foods switch are booked', () => { expect(AUTO_BOOK_FROM).toBe('2026-12-02') })
})
