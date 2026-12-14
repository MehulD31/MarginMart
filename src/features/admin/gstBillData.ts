import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../shared/api/supabase'
import { must } from '../../shared/api/db'
import { invoiceHtml, shareText, type GstBill, type Seller } from './gstBill'

/** WhatsApp link for a GST bill: opens a chat with the shop (if it has a phone) with the bill's numbers filled in. */
export function gstWhatsAppLink(b: GstBill, sellerGstin: string) {
  const phone = (b.buyer.phone ?? '').replace(/\D/g, '').slice(-10)
  return `https://wa.me/${phone.length === 10 ? `91${phone}` : ''}?text=${encodeURIComponent(shareText(b, sellerGstin))}`
}

export const GST_KEYS = ['gst-bills']
export const useGstBills = (from: string, to: string, enabled = true) => useQuery({
  queryKey: ['gst-bills', from, to],
  enabled: enabled && !!from && !!to && from <= to,
  queryFn: () => must<GstBill[]>(supabase.rpc('gst_invoices', { p_from: from, p_to: to })),
})
export const useGstSeller = () => useQuery({
  queryKey: ['gst-seller'],
  queryFn: () => must<Seller>(supabase.rpc('gst_seller')),
  staleTime: 10 * 60_000,
})

/** Open the bill in a new tab and print it (Save as PDF from the print dialog), like the Sales report PDF. */
export function printBill(b: GstBill, s: Seller) {
  const w = window.open('', '_blank')
  if (!w) return false
  w.document.write(invoiceHtml(b, s))
  w.document.close()
  // print once: onload and the fallback timer both fire on some browsers, which opened the dialog twice (owner, 14 Dec 2026)
  let done = false
  const go = () => { if (done) return; done = true; try { w.focus(); w.print() } catch { /* tab closed */ } }
  w.onload = go
  setTimeout(go, 600)
  return true
}
