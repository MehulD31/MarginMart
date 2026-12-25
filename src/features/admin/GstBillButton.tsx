import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { FileText, MessageCircle, Printer } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { must } from '../../shared/api/db'
import { errorMessage } from '../../shared/ui/errors'
import { Alert, Sheet, type Msg } from '../../shared/ui/kit'
import { validateGstin } from '../../shared/gst/gstin.js'
import type { GstinDetails } from '../../shared/gst/gstinLookup.js'
import type { GstBill } from './gstBill'
import { GST_KEYS, gstWhatsAppLink, printBill, useGstSeller } from './gstBillData'

/** On a parchi: "GST bill" when it has none (asks GSTIN, name, address), or the bill's number to print it + WhatsApp (owner, 14 Dec 2026). */
export function GstBillButton({ saleId, shopId, bill }: { saleId: string; shopId: string; bill?: GstBill }) {
  const { t } = useTranslation()
  const seller = useGstSeller()
  const [open, setOpen] = useState(false)
  if (bill) return <>
    <button type="button" className="btn-sm" data-testid="gst-print" disabled={!seller.data} onClick={() => seller.data && printBill(bill, seller.data)}>
      <Printer size={16} aria-hidden="true" />{t('gst.print', { n: bill.number })}</button>
    {seller.data && <a className="btn-sm" data-testid="gst-whatsapp" href={gstWhatsAppLink(bill, seller.data.gstin)} target="_blank" rel="noreferrer">
      <MessageCircle size={16} aria-hidden="true" />WhatsApp</a>}
  </>
  return <>
    <button type="button" className="btn-sm" data-testid="gst-make" onClick={() => setOpen(true)}><FileText size={16} aria-hidden="true" />{t('gst.make')}</button>
    <Sheet open={open} title={t('gst.makeTitle')} onClose={() => setOpen(false)}>
      {open && <MakeForm saleId={saleId} shopId={shopId} onDone={() => setOpen(false)} />}
    </Sheet>
  </>
}

type LookupAnswer = { status: 'ok'; source: 'cache' | 'live' | 'stale'; fetchedAt: string; details: GstinDetails } | { status: 'nokey' | 'notfound' | 'nocredits' | 'badkey' | 'busy' | 'invalid' | 'error'; error?: string }

/** The buyer's real details from the GST number (owner, 25 Dec 2026): the server looks the GSTIN up (api/gstin-lookup.js) and keeps the answer for 30 days. */
async function lookupGstin(gstin: string, refresh: boolean): Promise<LookupAnswer> {
  const { data } = await supabase.auth.getSession()
  const r = await fetch('/api/gstin-lookup', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session?.access_token ?? ''}` },
    body: JSON.stringify({ gstin, refresh }), signal: AbortSignal.timeout(25_000) }).catch(() => null)
  const j = (await r?.json().catch(() => null)) as LookupAnswer | null
  return j && typeof j === 'object' && 'status' in j ? j : { status: 'busy' }
}
const LOOKUP_NOTE: Record<string, string> = {
  nokey: 'The buyer\'s details are not fetched yet: the GST lookup service is not connected. Type the name and address by hand.',
  notfound: 'This GST number is not in the GST database. Check the number.',
  nocredits: 'The GST lookup service has no credits left. Type the name and address by hand.',
  badkey: 'The GST lookup key is not accepted. Type the name and address by hand.',
  busy: 'Could not reach the GST network just now. Try "Fetch again", or type the details.',
  invalid: 'This GST number is not valid.', error: 'Could not fetch the details. Type them by hand.',
}

function MakeForm({ saleId, shopId, onDone }: { saleId: string; shopId: string; onDone: () => void }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const seller = useGstSeller()
  const shop = useQuery({ queryKey: ['shop-gst', shopId], queryFn: () => must<{ name: string; gstin: string | null; address: string | null; locality: string | null }>(
    supabase.from('shop').select('name,gstin,address,locality').eq('id', shopId).single()) })
  // the truck this bill was sold from: its registration fills the Vehicle number box (owner, 25 Dec 2026); a counter bill starts empty
  const truck = useQuery({ queryKey: ['gst-truck', saleId], queryFn: async () => {
    const [sale] = await must<{ route_day_plan_id: string | null }[]>(supabase.from('cash_sale').select('route_day_plan_id').eq('id', saleId))
    if (!sale?.route_day_plan_id) return ''
    const [plan] = await must<{ vehicle_id: string | null }[]>(supabase.from('route_day_plan').select('vehicle_id').eq('id', sale.route_day_plan_id))
    if (!plan?.vehicle_id) return ''
    const [veh] = await must<{ reg_no: string | null }[]>(supabase.from('vehicle').select('reg_no').eq('id', plan.vehicle_id))
    return veh?.reg_no ?? ''
  } })
  const [edit, setEdit] = useState<{ gstin?: string; name?: string; address?: string; vehicle?: string }>({})
  const [tick, setTick] = useState(0)   // "Fetch again" asks the GST network afresh
  const [force, setForce] = useState(false)   // a cancelled / suspended registration: the bill is made only when ticked
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const [missing, setMissing] = useState<string[]>([])
  const s = shop.data
  const gstin = (edit.gstin ?? s?.gstin ?? '').toUpperCase().replace(/\s/g, '')
  const check0 = gstin ? validateGstin(gstin) : null
  const lookup = useQuery({ queryKey: ['gstin-lookup', gstin, tick], enabled: !!check0?.valid, staleTime: 5 * 60_000, retry: false, queryFn: () => lookupGstin(gstin, tick > 0) })
  const det = lookup.data?.status === 'ok' ? lookup.data.details : null
  // what the GST network says wins over the shop's everyday name in the app (it is the registered buyer); anything typed wins over both
  const name = edit.name ?? det?.name ?? s?.name ?? ''
  const address = edit.address ?? (det?.address || [s?.address, s?.locality].filter(Boolean).join(', '))
  const notActive = !!det && !det.active
  const vehicle = (edit.vehicle ?? truck.data ?? '').toUpperCase()
  // GSTIN is required (owner, 14 Dec 2026: a bill went out as "Unregistered" because the box was skipped)
  const check = gstin ? validateGstin(gstin) : null
  const ok = !!check?.valid
  const make = async () => {
    if (!ok) return
    setBusy(true); setMsg(null); setMissing([])
    const { data, error } = await supabase.rpc('gst_invoice_make', { p_cash_sale: saleId, p_gstin: gstin, p_name: name || null, p_address: address || null, p_auto: false, p_vehicle: vehicle.trim() || null })
    setBusy(false)
    if (error) { setMsg({ kind: 'error', text: errorMessage(t, error) }); return }
    const r = data as (GstBill & { status: 'issued' }) | { status: 'missing'; items?: string[] }
    if (r.status === 'missing') { setMissing(r.items ?? []); return }
    for (const k of [...GST_KEYS, 'shop-gst', 'shops', 'trip-bill-shops']) void qc.invalidateQueries({ queryKey: [k] })
    if (seller.data) printBill(r, seller.data)
    onDone()
  }
  if (shop.isLoading || truck.isLoading) return <p className="muted">{t('common.loading')}</p>
  return (
    <div className="stack-lg">
      <p className="muted" style={{ margin: 0 }}>{t('gst.makeHint')}</p>
      <label className="field"><span>{t('gst.gstin')} *</span>
        <input value={gstin} maxLength={15} data-testid="gst-gstin" aria-invalid={!!check && !ok} aria-required="true" autoFocus placeholder="22ABCDE1234F1Z5"
          onChange={(e) => setEdit({ ...edit, gstin: e.target.value })} /></label>
      {!gstin && <p className="cell-sub" style={{ margin: 0 }}>{t('gst.gstinNeed')}</p>}
      {check && !ok && <p className="cell-sub text-warn" style={{ margin: 0 }}>{t('gst.gstinBad')}</p>}
      {ok && <span className="badge badge-green" style={{ alignSelf: 'flex-start' }}>{t('gst.gstinOk', { state: check!.stateName ?? check!.stateCode ?? '' })}</span>}
      {ok && (
        <div className="card stack" style={{ gap: 6, padding: 12 }} data-testid="gst-lookup" role="status">
          {lookup.isLoading ? <span className="cell-sub">Fetching the buyer's details from the GST network…</span>
            : det ? <>
              <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                <b data-testid="gst-legal">{det.legalName || det.tradeName}</b>
                <span className={`badge ${det.active ? 'badge-green' : 'badge-red'}`} data-testid="gst-status">{det.status || 'Status unknown'}</span>
              </div>
              {det.tradeName && det.tradeName !== det.legalName && <span className="cell-sub">Trade name: {det.tradeName}
                {name !== det.tradeName && <button type="button" className="btn-sm" style={{ marginLeft: 8 }} onClick={() => setEdit({ ...edit, name: det.tradeName })} data-testid="gst-use-trade">Use the trade name</button>}</span>}
              {det.address && <span className="cell-sub">{det.address}</span>}
              <span className="cell-sub">{[det.taxpayerType, det.registeredOn && `registered ${det.registeredOn}`, det.cancelledOn && `cancelled ${det.cancelledOn}`, det.blocked && 'BLOCKED'].filter(Boolean).join(' · ')}
                {lookup.data?.status === 'ok' && ` · ${lookup.data.source === 'live' ? 'just fetched' : lookup.data.source === 'stale' ? 'saved earlier (could not refresh)' : 'saved earlier'}`}
                <button type="button" className="btn-sm" style={{ marginLeft: 8 }} disabled={lookup.isFetching} onClick={() => setTick((n) => n + 1)} data-testid="gst-refetch">Fetch again</button></span>
              {notActive && <>
                <p className="alert alert-error" style={{ margin: 0 }} role="alert" data-testid="gst-inactive">This registration is {det.status || 'not active'}{det.cancelledOn ? ` (since ${det.cancelledOn})` : ''}. A GST bill to it can be refused later.</p>
                <label className="chip"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} data-testid="gst-force" />Make the bill anyway</label></>}
            </>
            : <span className="cell-sub" data-testid="gst-lookup-note">{LOOKUP_NOTE[lookup.data?.status ?? 'busy']}
              {lookup.data && (lookup.data.status === 'busy' || lookup.data.status === 'error') && <button type="button" className="btn-sm" style={{ marginLeft: 8 }} onClick={() => setTick((n) => n + 1)}>Fetch again</button>}</span>}
        </div>)}
      <label className="field"><span>{t('gst.name')}</span><input value={name} maxLength={120} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
      <label className="field"><span>{t('gst.address')}</span><textarea rows={2} value={address} maxLength={300} onChange={(e) => setEdit({ ...edit, address: e.target.value })} /></label>
      <label className="field"><span>{t('gst.vehicle')}</span><input value={vehicle} maxLength={20} data-testid="gst-vehicle" placeholder="CG07DJ1091" onChange={(e) => setEdit({ ...edit, vehicle: e.target.value })} />
        <span className="hint">{t('gst.vehicleHint')}</span></label>
      {missing.length > 0 && <Alert msg={{ kind: 'error', text: t('gst.missing', { items: missing.join(', ') }) }} />}
      <Alert msg={msg} />
      <div className="sheet-foot">
        <button type="button" onClick={onDone}>{t('common.cancel')}</button>
        <button type="button" className="primary" disabled={busy || !ok || !name.trim() || (notActive && !force)} onClick={() => void make()} data-testid="gst-make-confirm">
          <FileText size={18} aria-hidden="true" />{busy ? t('common.loading') : t('gst.makeConfirm')}</button>
      </div>
    </div>)
}
