import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../shared/api/supabase'
import { must } from '../../shared/api/db'
import { invoiceHtml, type GstBill, type Seller } from './gstBill'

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
  w.onload = () => { w.focus(); w.print() }
  setTimeout(() => { try { w.focus(); w.print() } catch { /* closed */ } }, 600)
  return true
}
