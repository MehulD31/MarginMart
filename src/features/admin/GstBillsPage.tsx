import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { FileText, MessageCircle, Printer } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { errorMessage } from '../../shared/ui/errors'
import { DateField } from '../../shared/ui/DateField'
import { Alert, Empty, PageHeader, Skeleton, type Msg } from '../../shared/ui/kit'
import { computeBill, inr, shareText, type GstBill, type Seller } from './gstBill'
import { GST_KEYS, printBill, useGstBills, useGstSeller } from './gstBillData'
import { todayIST } from './opsData'

// GST bills (owner, 14 Dec 2026): every KD Foods tax invoice made from a parchi. Print (Save as PDF), WhatsApp the shop,
// or cancel with a reason (the number stays used, shown as cancelled). Made from Counter sales ("GST bill" on a parchi),
// or by themselves for shops with a GSTIN (events job, 30 minutes after the parchi, Telegram note).
export default function GstBillsPage() {
  const { t } = useTranslation()
  const today = todayIST()
  const [from, setFrom] = useState(today.slice(0, 8) + '01')
  const [to, setTo] = useState(today)
  const bills = useGstBills(from, to)
  const seller = useGstSeller()
  const list = bills.data ?? []
  const issued = list.filter((b) => b.status === 'issued')
  const sum = (f: (b: GstBill) => bigint) => issued.reduce((a, b) => a + f(b), 0n)
  const totals = seller.data ? {
    taxable: sum((b) => computeBill(b, seller.data!.gstin).totals.taxableValuePaise),
    tax: sum((b) => computeBill(b, seller.data!.gstin).totals.totalTaxPaise),
  } : null
  return (
    <section className="stack-lg">
      <PageHeader title={t('gst.title')} sub={t('gst.sub')} />
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <label className="stack" style={{ gap: 2 }}><span className="cell-sub">{t('srep.from')}</span><DateField value={from} max={today} onChange={setFrom} label={t('srep.from')} /></label>
        <label className="stack" style={{ gap: 2 }}><span className="cell-sub">{t('srep.to')}</span><DateField value={to} max={today} onChange={setTo} label={t('srep.to')} /></label>
      </div>
      {bills.isError && <Alert msg={{ kind: 'error', text: errorMessage(t, bills.error) }} />}
      <div className="stats" data-testid="gst-stats">
        <div className="stat"><div className="label">{t('gst.bills')}</div><div className="value num">{issued.length}</div>
          <div className="cell-sub">{t('gst.b2bB2c', { b: issued.filter((b) => b.kind === 'B2B').length, c: issued.filter((b) => b.kind === 'B2C').length })}</div></div>
        <div className="stat"><div className="label">{t('gst.taxable')}</div><div className="value num">₹{totals ? inr(totals.taxable) : '—'}</div></div>
        <div className="stat"><div className="label">{t('gst.tax')}</div><div className="value num">₹{totals ? inr(totals.tax) : '—'}</div></div>
      </div>
      {bills.isLoading ? <Skeleton rows={4} /> : !list.length ? <Empty icon={<FileText size={24} />} title={t('gst.empty')}><p>{t('gst.emptyHint')}</p></Empty>
        : <ul className="plain-list stack" style={{ gap: 10 }} data-testid="gst-list">{list.map((b) => <Row key={b.id} b={b} seller={seller.data} />)}</ul>}
    </section>)
}

function Row({ b, seller }: { b: GstBill; seller?: Seller }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const tot = seller ? computeBill(b, seller.gstin).totals : null
  const cancel = async () => {
    setBusy(true); setMsg(null)
    const { error } = await supabase.rpc('gst_invoice_cancel', { p_id: b.id, p_reason: reason.trim() })
    setBusy(false)
    if (error) { setMsg({ kind: 'error', text: errorMessage(t, error) }); return }
    setCancelling(false)
    for (const k of GST_KEYS) void qc.invalidateQueries({ queryKey: [k] })
  }
  const phone = (b.buyer.phone ?? '').replace(/\D/g, '').slice(-10)
  return (
    <li className={`card stack ${b.status === 'cancelled' ? 'dim' : ''}`} style={{ gap: 8 }} data-testid="gst-row">
      <div className="row-between" style={{ gap: 8, alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <b>{b.number}</b> · {b.buyer.name}
          <div className="cell-sub">{b.issued_on} · {t('gst.parchi', { n: b.parchi_no })} · {b.buyer.gstin ?? t('gst.unregistered')}{b.auto ? ` · ${t('gst.auto')}` : ''}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <b className="num">₹{tot ? inr(tot.grandTotalPaise) : inr(b.total_paise)}</b>
          {tot && <div className="cell-sub num">{t('gst.split', { tx: inr(tot.taxableValuePaise), g: inr(tot.totalTaxPaise) })}</div>}
          <span className={`badge ${b.status === 'cancelled' ? 'badge-red' : b.kind === 'B2B' ? 'badge-green' : ''}`}>{b.status === 'cancelled' ? t('gst.cancelled') : b.kind}</span>
        </div>
      </div>
      {b.status === 'cancelled' && b.cancel_reason && <p className="cell-sub" style={{ margin: 0 }}>{t('gst.cancelledWhy', { r: b.cancel_reason })}</p>}
      {!cancelling && <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="btn-sm" disabled={!seller} onClick={() => seller && printBill(b, seller)}><Printer size={16} aria-hidden="true" />{t('gst.printPdf')}</button>
        {seller && <a className="btn-sm" href={`https://wa.me/${phone ? `91${phone}` : ''}?text=${encodeURIComponent(shareText(b, seller.gstin))}`} target="_blank" rel="noreferrer">
          <MessageCircle size={16} aria-hidden="true" />WhatsApp</a>}
        {b.status === 'issued' && <button type="button" className="btn-sm ghost" onClick={() => setCancelling(true)}>{t('gst.cancel')}</button>}
      </div>}
      {cancelling && <div className="stack" style={{ gap: 6 }}>
        <label className="field"><span>{t('gst.cancelWhy')}</span><input maxLength={200} value={reason} autoFocus placeholder={t('gst.cancelHint')} onChange={(e) => setReason(e.target.value)} /></label>
        <p className="cell-sub" style={{ margin: 0 }}>{t('gst.cancelNote')}</p>
        <div className="row" style={{ gap: 6 }}>
          <button type="button" className="btn-sm danger" disabled={busy || !reason.trim()} onClick={() => void cancel()}>{t('gst.cancelConfirm')}</button>
          <button type="button" className="btn-sm ghost" onClick={() => { setCancelling(false); setReason('') }}>{t('common.cancel')}</button>
        </div></div>}
      <Alert msg={msg} />
    </li>)
}
