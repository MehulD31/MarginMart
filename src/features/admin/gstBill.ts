// KD Foods GST bill (tax invoice) from a parchi (owner, 14 Dec 2026). Pure: no database import, unit-tested in gstBill.test.ts.
// The tax split comes from the vendored gst2.0 engine (src/shared/gst, MIT): parchi prices include GST, so each line is
// computed "tax included" and the bill adds up to the parchi total (plus round-off to the rupee). Amount in words: to-words.
// The printed layout follows the owner's "Invoice Format KD Foods.xlsx" (Table 2).
import { ToWords } from 'to-words'
import { computeInvoice, type Invoice } from '../../shared/gst/tax-engine.js'
import { stateNameOf } from '../../shared/gst/states.js'

export interface GstLine { item: string; hsn: string; rate: number; qty: number; price_paise: number; units?: number }
export interface GstBill {
  id: string; number: string; fy: string; cash_sale_id: string | null; parchi_no: string; shop_id: string | null; issued_on: string
  kind: 'B2B' | 'B2C'; buyer: { name: string; address: string | null; gstin: string | null; phone: string | null; state_code: string }
  place_of_supply: string; vehicle_no: string | null; lines: GstLine[]; discount_paise: number; total_paise: number
  status: 'issued' | 'cancelled'; cancel_reason: string | null; auto: boolean; created_at: string
}
export interface Seller {
  name: string; gstin: string; address: string; contact: string | null; phone: string | null; email: string | null
  state_code: string; state_name: string; terms: string | null
  bank: { bank: string; branch: string; name: string; account: string; ifsc: string } | null
  /** stamp + signature PNG as a data URL (gst_signature table, staff only) */
  signature?: string | null
}

const rupees = (paise: number) => (paise / 100).toFixed(2)

/** Bill discount spread over the lines by value (the last line takes the remainder), in paise. */
export function spreadDiscount(lines: GstLine[], discount: number) {
  const gross = lines.map((l) => Math.round(l.qty * l.price_paise))
  const all = gross.reduce((a, b) => a + b, 0)
  if (!discount || !all) return gross.map(() => 0)
  let left = discount
  return gross.map((g, i) => { if (i === gross.length - 1) return left; const d = Math.floor((discount * g) / all); left -= d; return d })
}

/** The bill worked out by the GST engine. Throws if the engine finds a problem it cannot accept (bad GSTIN on a B2B bill). */
export function computeBill(b: Pick<GstBill, 'kind' | 'buyer' | 'place_of_supply' | 'lines' | 'discount_paise' | 'number' | 'issued_on'>, sellerGstin: string): Invoice {
  const disc = spreadDiscount(b.lines, b.discount_paise)
  return computeInvoice({
    invoiceNumber: b.number, invoiceDate: b.issued_on, invoiceType: b.kind, supplierGstin: sellerGstin,
    recipientGstin: b.buyer.gstin ?? undefined, recipientName: b.buyer.name, recipientRegistered: b.kind === 'B2B',
    placeOfSupply: b.place_of_supply,
    lines: b.lines.map((l, i) => ({ description: l.item, hsn: l.hsn, uqc: 'BOX', quantity: String(l.qty), unitPrice: rupees(l.price_paise),
      rate: l.rate, taxIncluded: true, ...(disc[i] ? { discount: rupees(disc[i]), discountType: 'amount' as const } : {}) })),
  })
}

const words = new ToWords({ localeCode: 'en-IN', converterOptions: { currency: true, ignoreDecimal: false, ignoreZeroCurrency: false } })
/** "NINETEEN THOUSAND RUPEES ONLY", as on the sample. */
export const amountInWords = (paise: number) => words.convert(paise / 100).toUpperCase()

/** Indian grouping, 2 decimals: 13571.42 -> 13,571.42 */
export const inr = (paise: number | bigint) => (Number(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const day = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
const qtyText = (q: number) => (Number.isInteger(q) ? String(q) : q.toFixed(2))

/** One printable A4 page per copy (Original for Recipient, Duplicate for Transporter), same blocks as the owner's sample. */
export function invoiceHtml(b: GstBill, s: Seller, copies: string[] = ['ORIGINAL FOR RECIPIENT', 'DUPLICATE FOR TRANSPORTER']) {
  const inv = computeBill(b, s.gstin)
  const intra = inv.classification === 'intra'
  const t = inv.totals
  const pos = `${stateNameOf(b.place_of_supply) ?? ''} ( ${b.place_of_supply} )`
  const rows = inv.lines.map((l, i) => {
    const rate = l.quantity ? Number(l.taxableValuePaise) / l.quantity : 0
    return `<tr><td class="c">${i + 1}</td><td>${esc(b.lines[i].item)}</td><td class="c">${esc(l.hsn)}</td><td class="r">${qtyText(l.quantity)}</td>
      <td class="r">${inr(Math.round(rate))}</td><td class="r">${inr(l.taxableValuePaise)}</td>
      ${intra ? `<td class="r">${l.rate / 2}</td><td class="r">${inr(l.cgstPaise)}</td><td class="r">${l.rate / 2}</td><td class="r">${inr(l.sgstPaise)}</td>`
    : `<td class="r">${l.rate}</td><td class="r" colspan="3">${inr(l.igstPaise)}</td>`}
      <td class="r">${inr(l.totalPaise)}</td></tr>`
  }).join('')
  const qty = inv.lines.reduce((a, l) => a + l.quantity, 0)
  const bank = s.bank
  const page = (copy: string) => `<section class="page">
  <table class="box head"><tr><td class="seller"><div class="name">${esc(s.name)}</div><div>${esc(s.address)}</div></td>
    <td class="contact">${s.contact ? `Name : ${esc(s.contact)}<br>` : ''}${s.phone ? `Phone : ${esc(s.phone)}<br>` : ''}${s.email ? `Email : ${esc(s.email)}` : ''}</td></tr></table>
  <table class="box bar"><tr><td><b>GSTIN :</b> ${esc(s.gstin)}</td><td class="c title">TAX INVOICE</td><td class="r">${esc(copy)}</td></tr></table>
  <table class="box party"><tr>
    <td class="half"><div class="lbl">Details of Buyer | Billed to :</div>
      <div><b>Name</b> ${esc(b.buyer.name)}</div><div><b>Address</b> ${esc(b.buyer.address ?? '-')}</div><div><b>Phone</b> ${esc(b.buyer.phone ?? '-')}</div>
      <div><b>GSTIN</b> ${esc(b.buyer.gstin ?? 'Unregistered')}</div>${b.buyer.gstin ? `<div><b>PAN</b> ${esc(b.buyer.gstin.slice(2, 12))}</div>` : ''}
      <div><b>Place of Supply</b> ${esc(pos)}</div></td>
    <td class="half"><div class="lbl">Invoice</div><div><b>Invoice No.</b> ${esc(b.number)}</div><div><b>Invoice Date</b> ${day(b.issued_on)}</div>
      ${b.vehicle_no ? `<div><b>Vehicle Number</b> ${esc(b.vehicle_no)}</div>` : ''}<div><b>Parchi No.</b> ${esc(b.parchi_no)}</div>
      ${b.status === 'cancelled' ? `<div class="cancel">CANCELLED: ${esc(b.cancel_reason ?? '')}</div>` : ''}</td></tr></table>
  <table class="box items"><thead><tr><th rowspan="2">Sr.<br>No.</th><th rowspan="2">Name of Product / Service</th><th rowspan="2">HSN / SAC</th><th rowspan="2">Qty</th>
    <th rowspan="2">Rate</th><th rowspan="2">Taxable Value</th>${intra ? '<th colspan="2">CGST</th><th colspan="2">SGST</th>' : '<th colspan="4">IGST</th>'}<th rowspan="2">Total</th></tr>
    <tr>${intra ? '<th>%</th><th>Amount</th><th>%</th><th>Amount</th>' : '<th>%</th><th colspan="3">Amount</th>'}</tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td colspan="3" class="r"><b>Total</b></td><td class="r"><b>${qtyText(qty)}</b></td><td></td><td class="r"><b>${inr(t.taxableValuePaise)}</b></td>
      ${intra ? `<td></td><td class="r"><b>${inr(t.cgstPaise)}</b></td><td></td><td class="r"><b>${inr(t.sgstPaise)}</b></td>` : `<td></td><td class="r" colspan="3"><b>${inr(t.igstPaise)}</b></td>`}
      <td class="r"><b>${inr(t.taxableValuePaise + t.totalTaxPaise)}</b></td></tr></tfoot></table>
  <table class="box sum"><tr><td class="half"><div class="lbl">Total in words</div><div>${esc(amountInWords(Number(t.grandTotalPaise)))}</div>
      ${bank ? `<div class="lbl" style="margin-top:8px">Bank Details</div><div>Name : ${esc(bank.bank)}</div><div>Branch : ${esc(bank.branch)}</div>
      <div>Acc. Name : ${esc(bank.name)}</div><div>Acc. Number : ${esc(bank.account)}</div><div>IFSC : ${esc(bank.ifsc)}</div>` : ''}
      ${s.terms ? `<div class="terms">${esc(s.terms)}</div>` : ''}</td>
    <td class="half"><table class="tot"><tr><td>Taxable Amount</td><td class="r">${inr(t.taxableValuePaise)}</td></tr>
      ${intra ? `<tr><td>Add : CGST</td><td class="r">${inr(t.cgstPaise)}</td></tr><tr><td>Add : SGST</td><td class="r">${inr(t.sgstPaise)}</td></tr>`
    : `<tr><td>Add : IGST</td><td class="r">${inr(t.igstPaise)}</td></tr>`}
      <tr><td>Total Tax</td><td class="r">${inr(t.totalTaxPaise)}</td></tr><tr><td>Round Off</td><td class="r">${inr(t.roundOffPaise)}</td></tr>
      <tr class="grand"><td>Total Amount After Tax</td><td class="r">&#8377;${inr(t.grandTotalPaise)}</td></tr></table>
      <div class="c small">(E &amp; O.E.)</div><div class="small">Certified that the particulars given above are true and correct.</div>
      <div class="sign">For ${esc(s.name)}${s.signature && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s.signature)
    ? `<br><img class="stamp" src="${s.signature}" alt="Stamp and signature">` : '<br><br><br>'}<br>Authorised Signatory</div></td></tr></table>
</section>`
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(b.number)} · ${esc(b.buyer.name)}</title><style>
@page { size: A4; margin: 10mm; }
* { box-sizing: border-box; } body { font: 11px/1.35 Arial, Helvetica, sans-serif; color: #111; margin: 0; }
.page { page-break-after: always; } .page:last-child { page-break-after: auto; }
table { width: 100%; border-collapse: collapse; } .box { border: 1px solid #333; border-top: 0; } .box.head { border-top: 1px solid #333; }
td, th { padding: 4px 6px; vertical-align: top; } .items th, .items td { border: 1px solid #333; } .items th { background: #eef3f7; font-size: 10px; }
.c { text-align: center; } .r { text-align: right; } .half { width: 50%; border-right: 1px solid #333; } .half:last-child { border-right: 0; }
.name { font-size: 20px; font-weight: 700; } .contact { text-align: right; white-space: nowrap; } .title { font-size: 14px; font-weight: 700; letter-spacing: 1px; }
.bar td { border-top: 1px solid #333; } .lbl { font-weight: 700; margin-bottom: 4px; } .party b, .tot td:first-child { display: inline-block; min-width: 108px; }
.tot td { padding: 3px 0; } .grand td { font-weight: 700; font-size: 13px; border-top: 1px solid #333; } .small { font-size: 9.5px; }
.sign { text-align: right; margin-top: 14px; font-weight: 700; } .stamp { height: 80px; width: auto; margin: 4px 0; } .terms { margin-top: 10px; font-weight: 700; } .cancel { color: #b91c1c; font-weight: 700; margin-top: 6px; }
</style></head><body>${copies.map(page).join('')}</body></html>`
}

/** A short WhatsApp message for the shop with the bill's key numbers. */
export function shareText(b: GstBill, sellerGstin: string) {
  const t = computeBill(b, sellerGstin).totals
  return `KD Foods GST bill ${b.number} (${day(b.issued_on)})\n${b.buyer.name}${b.buyer.gstin ? ` · GSTIN ${b.buyer.gstin}` : ''}\n`
    + `Taxable ₹${inr(t.taxableValuePaise)} + GST ₹${inr(t.totalTaxPaise)} = ₹${inr(t.grandTotalPaise)}\nParchi ${b.parchi_no}`
}
