import { describe, expect, it } from 'vitest'
import { amountInWords, computeBill, invoiceHtml, spreadDiscount, type GstBill, type Seller } from './gstBill'
import { validateGstin } from '../../shared/gst/gstin.js'

const seller: Seller = { name: 'KD Foods', gstin: '22CLYPD2589N1ZC', address: 'Plot No. 10/C-1, Heavy Industrial Area, Hathkhoj, Bhilai', contact: 'Shobhit Deshlahra',
  phone: '96300 12636', email: null, state_code: '22', state_name: 'Chhattisgarh', terms: 'SUBJECT TO DURG JURISDICTION',
  bank: { bank: 'ICICI BANK (Current Account)', branch: 'Padmanabhpur, Durg', name: 'KD FOODS', account: '437205500216', ifsc: 'ICIC0004372' } }
const bill = (o: Partial<GstBill> = {}): GstBill => ({ id: '1', number: 'KD/26-27/0001', fy: '26-27', cash_sale_id: 'c', parchi_no: 'KD-00511', shop_id: 's',
  issued_on: '2026-12-09', kind: 'B2B', buyer: { name: 'Jai Shri Ram Marketing', address: 'Nandini Road, Bhilai', gstin: '22ALVPC4085H2ZZ', phone: null, state_code: '22' },
  place_of_supply: '22', vehicle_no: 'CG07DJ1091', lines: [{ item: 'Sting PET 250ml (Red)', hsn: '22029999', rate: 40, qty: 38, price_paise: 50000 }],
  discount_paise: 0, total_paise: 1900000, status: 'issued', cancel_reason: null, auto: false, created_at: '', ...o })

describe('GST bill', () => {
  it("the owner's sample: 38 Sting at Rs 500 = taxable 13,571.42 + 20% CGST + 20% SGST = Rs 19,000", () => {
    const inv = computeBill(bill(), seller.gstin)
    expect(inv.valid).toBe(true)
    expect(inv.classification).toBe('intra')
    expect(inv.lines[0].taxableValue).toBe(13571.42)
    expect(inv.lines[0].cgst).toBe(2714.29)
    expect(inv.totals.grandTotalPaise).toBe(1900000n)
  })
  it('mixed rates (Gandhi Paan KD-00511): totals add up to the parchi', () => {
    const inv = computeBill(bill({ lines: [{ item: 'Sting', hsn: '22029999', rate: 40, qty: 100, price_paise: 49300 }, { item: 'Nimbooz', hsn: '22029929', rate: 5, qty: 10, price_paise: 51500 }] }), seller.gstin)
    expect(Number(inv.totals.grandTotalPaise)).toBe(5445000)
    expect(Number(inv.totals.taxableValuePaise + inv.totals.totalTaxPaise)).toBe(5445000)
    expect(inv.lines[1].cgst).toBeCloseTo(122.62, 2)
  })
  it('a bill discount is spread over the lines and lowers the taxable value', () => {
    expect(spreadDiscount([{ item: 'a', hsn: '1', rate: 40, qty: 1, price_paise: 30000 }, { item: 'b', hsn: '2', rate: 5, qty: 1, price_paise: 10000 }], 1001)).toEqual([750, 251])
    const inv = computeBill(bill({ discount_paise: 100000 }), seller.gstin)
    expect(Number(inv.totals.grandTotalPaise)).toBe(1800000)
  })
  it('another state gets IGST', () => {
    const inv = computeBill(bill({ place_of_supply: '27', buyer: { ...bill().buyer, gstin: '27AAACV2678L1Z0', state_code: '27' } }), seller.gstin)
    expect(inv.classification).toBe('inter')
    expect(inv.lines[0].igst).toBe(5428.57)
    expect(inv.lines[0].cgst).toBe(0)
    expect(inv.totals.grandTotalPaise).toBe(1900000n)
  })
  it('an unregistered buyer is B2C', () => { expect(computeBill(bill({ kind: 'B2C', buyer: { ...bill().buyer, gstin: null } }), seller.gstin).valid).toBe(true) })
  it('amount in words, as on the sample', () => {
    expect(amountInWords(1900000)).toBe('NINETEEN THOUSAND RUPEES ONLY')
    expect(amountInWords(5445000)).toBe('FIFTY FOUR THOUSAND FOUR HUNDRED FIFTY RUPEES ONLY')
  })
  it('printout: seller, buyer, both copies, totals, bank, KD Foods signature (not Fortifit)', () => {
    const h = invoiceHtml(bill(), seller)
    expect(h).toContain('22CLYPD2589N1ZC')
    expect(h).toContain('ORIGINAL FOR RECIPIENT')
    expect(h).toContain('DUPLICATE FOR TRANSPORTER')
    expect(h).toContain('13,571.42')
    expect(h).toContain('&#8377;19,000.00')
    expect(h).toContain('437205500216')
    expect(h).toContain('For KD Foods')
    expect(h).not.toContain('Fortifit')
    expect(h).toContain('Chhattisgarh ( 22 )')
    expect(invoiceHtml(bill({ status: 'cancelled', cancel_reason: 'wrong shop' }), seller)).toContain('CANCELLED: wrong shop')
    // stamp + signature when there is one; anything that is not a PNG data URL is ignored
    expect(invoiceHtml(bill(), { ...seller, signature: 'data:image/png;base64,iVBORw0KGgo=' })).toContain('<img class="stamp" src="data:image/png;base64,iVBORw0KGgo="')
    expect(invoiceHtml(bill(), { ...seller, signature: 'javascript:alert(1)' })).not.toContain('<img')
    expect(h).not.toContain('<img')
  })
  it('GSTIN check digit (vendored validator)', () => {
    expect(validateGstin('22CLYPD2589N1ZC').valid).toBe(true)
    expect(validateGstin('22CLYPD2589N1ZD').valid).toBe(false)
  })
})
