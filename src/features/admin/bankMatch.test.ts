import { describe, expect, it } from 'vitest'
import { billHint, suggestShop, type BillLite } from './bankStatement'

// The 20 Dec 2026 statements: a cheque entered on the bill as "cash received in full" must not be struck off the khata a second time.
const bill = (number: string, shop_id: string, total: number, received: number, day: string): BillLite =>
  ({ id: number, number, shop_id, total_paise: total * 100, cash_in_paise: received * 100, payment_mode: 'cash', created_at: `${day}T08:00:00Z` })
const shops = [
  { id: 'om', name: 'Om Juice', owner_name: 'Manoj' }, { id: 'maa', name: 'Maa Bamleshwari Kirana', owner_name: 'Premshankar Mishra' },
  { id: 'kal', name: 'Kalpna Icecream', owner_name: 'Sonal' }, { id: 'jal', name: 'Jalaram Sweets', owner_name: 'Dipesh Kumar Nathvani' },
  { id: 'newjal', name: 'New Jalaram Sweets', owner_name: 'Chahat' }, { id: 'mir', name: 'Miral Super Bazar', owner_name: 'Virendra' },
]
const bills = new Map<string, BillLite[]>([
  ['om', [bill('KD-00114', 'om', 6440, 6440, '2026-11-16'), bill('KD-00502', 'om', 8640, 0, '2026-12-07')]],
  ['maa', [bill('KD-00323', 'maa', 2640, 2640, '2026-11-25'), bill('KD-00614', 'maa', 2588, 0, '2026-12-11')]],
  ['kal', [bill('KD-00540', 'kal', 3162, 0, '2026-12-09')]],
  ['jal', [bill('KD-00174', 'jal', 12568, 12568, '2026-11-18')]],
  ['mir', [bill('KD-00380', 'mir', 2384, 2384, '2026-11-28')]],
])
const due = new Map([['om', 864000], ['maa', 258800], ['kal', 316200]])

describe('cheque against the shop\'s bills', () => {
  it('an unpaid bill of the same amount is paid by the cheque', () => {
    expect(billHint(bills.get('om'), 864000, '2026-12-16', 864000)).toMatchObject({ kind: 'open', bill: { number: 'KD-00502' } })
    expect(suggestShop('CLG/MANOJ KUMAR BARIK/652665/SBI/15.12.2026', 864000, shops, due, bills, '2026-12-16')).toMatchObject({ shopId: 'om', confident: true })
    expect(suggestShop('CLG/KALPANA ICE CREAM PARLO/002916/UCO/18.12.2026', 316200, shops, due, bills, '2026-12-18')).toMatchObject({ shopId: 'kal', confident: true })
  })
  it('a bill saved as paid in cash is flagged, never pre-selected', () => {
    const s = suggestShop('CLG/PREM SHANKAR MISHRA/000259/UCO/10.12.2026', 264000, shops, due, bills, '2026-12-14')
    expect(s).toMatchObject({ shopId: 'maa', confident: false, hint: { kind: 'paid', bill: { number: 'KD-00323' } } })
    expect(suggestShop('CLG/MIRAL SUPER BAZAR/079327/CAB/30.11.2026', 238400, shops, due, bills, '2026-12-01')).toMatchObject({ shopId: 'mir', confident: false, hint: { kind: 'paid' } })
    expect(suggestShop('CLG/MANOJ KUMAR BARIK/652657/SBI/27.11.2026', 644000, shops, due, bills, '2026-11-27')).toMatchObject({ shopId: 'om', confident: false, hint: { kind: 'paid' } })
  })
  it('a cheque is never matched to a bill made after it', () => {
    expect(billHint(bills.get('om'), 864000, '2026-12-01', 864000)).toBeNull()
  })
  it('prefers the shop whose bill has this amount over a look-alike name', () => {
    const s = suggestShop('CLG/NEW JALARAM SWEETS/006477/HDF/27.11.2026', 1256800, shops, due, bills, '2026-11-27')
    expect(s?.hint?.bill.number).toBe('KD-00174')
    expect(s?.shopId).toBe('jal')
  })
  it('does not pay the unpaid bill of another amount (the 2,588 bill of Maa Bamleshwari)', () => {
    expect(billHint(bills.get('maa'), 264000, '2026-12-14', 258800)?.kind).toBe('paid')
    expect(billHint(bills.get('maa'), 258800, '2026-12-14', 258800)).toMatchObject({ kind: 'open', bill: { number: 'KD-00614' } })
  })
})
