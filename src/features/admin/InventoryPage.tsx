import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Boxes, Download } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { lowIds, must, useStockWatch } from '../../shared/api/db'
import { useStockRows, type StockRow } from './stockRows'
import type { TripDetail } from './trips'
import { useAuth } from '../../shared/api/auth'
import { formatPaise } from '../../shared/money'
import { errorMessage } from '../../shared/ui/errors'
import { Alert, Empty, PageHeader, Sheet, Skeleton, type Msg } from '../../shared/ui/kit'
import { Pager } from '../../shared/ui/Pager'
import { useRemembered } from '../../shared/ui/draft'
import { casesNum, qtyText } from '../../shared/cases'
import { usePaged } from '../../shared/ui/paging'

interface Move { id: number; qty: number; kind: string; reason: string | null; balance_after: number; at: string; cash_sale_id: string | null; route_day_plan_id: string | null }

export default function InventoryPage() {
  const { t } = useTranslation()
  const { profile } = useAuth()
  const isAdmin = profile?.role === 'admin'
  const { rows, isLoading } = useStockRows()
  const [q, setQ] = useRemembered('view:inventory:q', '')
  const [filter, setFilter] = useRemembered<'all' | 'low' | 'loaded'>('view:inventory:filter', 'all')
  const [open, setOpen] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)

  const watch = useStockWatch().data
  const lowSet = lowIds(watch)
  const isLow = (r: StockRow) => lowSet.has(r.variant_id)
  const days = new Map((watch ?? []).map((w) => [w.variant_id, w.days_left]))
  // Active vehicle loads (status in loaded/out and not yet unloaded): subtracted from godown on_hand while on the vehicle.
  const activeLoads = useQuery({
    queryKey: ['inventory-vehicle-loads'],
    refetchInterval: 30_000,
    queryFn: async () => {
      const plans = await must<{ id: string; vehicle: { name: string } | null }[]>(
        supabase.from('route_day_plan').select('id, vehicle:vehicle_id(name)').in('status', ['loaded', 'out']).is('unloaded_at', null),
      )
      const byVar = new Map<string, { qty: number; vehicles: string[] }>()
      if (!plans.length) return byVar
      const details = await Promise.all(plans.map((p) => must<TripDetail>(supabase.rpc('trip_detail', { p_plan: p.id }))))
      for (let i = 0; i < plans.length; i++) {
        const vName = details[i]?.plan?.vehicle || plans[i]?.vehicle?.name || 'Vehicle'
        for (const it of details[i]?.items ?? []) {
          if ((it.left ?? 0) <= 0) continue
          const cur = byVar.get(it.variant_id) ?? { qty: 0, vehicles: [] }
          cur.qty += it.left
          cur.vehicles.push(vName)
          byVar.set(it.variant_id, cur)
        }
      }
      return byVar
    },
  })
  const loadedMap = activeLoads.data ?? new Map<string, { qty: number; vehicles: string[] }>()
  const isLoaded = (r: StockRow) => (loadedMap.get(r.variant_id)?.qty ?? 0) > 0
  const list = rows.filter((r) => r.name.toLowerCase().includes(q.toLowerCase()) && (filter === 'all' || (filter === 'low' ? isLow(r) : isLoaded(r))))
  const low = rows.filter(isLow).length
  const loadedCount = rows.filter(isLoaded).length
  const value = rows.reduce((a, r) => a + Math.max(r.on_hand, 0) * r.avg_cost_paise, 0)
  const cases = rows.reduce((a, r) => a + Math.max(r.on_hand, 0), 0)
  const current = rows.find((r) => r.variant_id === open)
  const fmtQty = (n: number, units: number) => Number.isInteger(n) ? String(n) : qtyText(n, units, { case: t('qty.case'), cases: t('qty.cases'), pcs: t('qty.pcs') })
  // Cases that came back and stayed on a truck: still part of on-hand, but not in the godown.
  const carry = useQuery({
    queryKey: ['vehicle-carry'],
    queryFn: () => must<{ variant_id: string; qty: number }[]>(supabase.from('vehicle_carry').select('variant_id, qty')),
  })
  const onTruck = new Map<string, number>()
  for (const c of carry.data ?? []) onTruck.set(c.variant_id, (onTruck.get(c.variant_id) ?? 0) + c.qty)

  const pg = usePaged(list)

  const exportExcel = async () => {
    setExporting(true)
    try {
      const ExcelJS = (await import('exceljs')).default
      const wb = new ExcelJS.Workbook()
      const rs = (p: number) => Number((p / 100).toFixed(2))
      const styleHead = (ws: InstanceType<typeof ExcelJS.Workbook>['worksheets'][number], cols: { header: string; key: string; width: number }[]) => {
        ws.columns = cols
        const head = ws.getRow(1)
        head.font = { bold: true, color: { argb: 'FFFFFFFF' } }
        head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF15803D' } }
        ws.views = [{ state: 'frozen', ySplit: 1 }]
        ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } }
      }
      const cols = [
        { header: 'Item', key: 'item', width: 32 },
        { header: 'Variant', key: 'sub', width: 18 },
        { header: 'On Hand (Cases)', key: 'onHand', width: 16 },
        { header: 'Carry on Truck', key: 'carry', width: 14 },
        { header: 'Loaded in Vehicle', key: 'loaded', width: 16 },
        { header: 'Vehicles', key: 'vehicles', width: 18 },
        { header: 'Low Threshold', key: 'threshold', width: 14 },
        { header: 'Days Left', key: 'daysLeft', width: 11 },
        { header: 'Status', key: 'status', width: 12 },
        { header: 'Avg Cost (₹)', key: 'avgCost', width: 14 },
        { header: 'Stock Value (₹)', key: 'val', width: 16 },
        { header: 'Active', key: 'active', width: 9 },
      ]
      const mapRow = (r: StockRow) => {
        const ld = loadedMap.get(r.variant_id)
        const dLeft = days.get(r.variant_id)
        const status = r.on_hand < 0 ? 'Negative' : isLow(r) ? 'Low' : 'OK'
        return {
          item: r.name,
          sub: r.sub ?? '',
          onHand: Number(r.on_hand),
          carry: onTruck.get(r.variant_id) ?? 0,
          loaded: ld?.qty ?? 0,
          vehicles: ld ? [...new Set(ld.vehicles)].join(', ') : '',
          threshold: r.low_threshold || 0,
          daysLeft: dLeft != null ? Math.floor(dLeft) : '',
          status,
          avgCost: r.avg_cost_paise ? rs(r.avg_cost_paise) : 0,
          val: rs(Math.max(r.on_hand, 0) * r.avg_cost_paise),
          active: r.active ? 'Yes' : 'No',
        }
      }

      const wsAll = wb.addWorksheet('Stock')
      styleHead(wsAll, cols)
      const allMapped = list.map(mapRow)
      wsAll.addRows(allMapped)
      if (allMapped.length) {
        const tot = wsAll.addRow({
          item: `TOTAL (${allMapped.length} items)`,
          sub: '',
          onHand: Number(allMapped.reduce((s, x) => s + Math.max(x.onHand, 0), 0).toFixed(2)),
          carry: Number(allMapped.reduce((s, x) => s + x.carry, 0).toFixed(2)),
          loaded: Number(allMapped.reduce((s, x) => s + x.loaded, 0).toFixed(2)),
          vehicles: '',
          threshold: '',
          daysLeft: '',
          status: `${low} low`,
          avgCost: '',
          val: Number(allMapped.reduce((s, x) => s + x.val, 0).toFixed(2)),
          active: '',
        })
        tot.font = { bold: true }
      }

      const lowRows = rows.filter((r) => r.on_hand < 0 || isLow(r)).map(mapRow)
      const wsLow = wb.addWorksheet('Low Stock')
      styleHead(wsLow, cols)
      wsLow.addRows(lowRows)

      const buf = await wb.xlsx.writeBuffer()
      const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `KD-Foods-inventory-${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}.xlsx`
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    } finally {
      setExporting(false)
    }
  }

  return (
    <section className="stack-lg">
      <PageHeader title={t('inventory.title')} sub={t('inventory.sub', { cases: casesNum(cases), value: formatPaise(value), low })}
        actions={<button type="button" onClick={() => void exportExcel()} disabled={exporting || !rows.length}><Download size={18} aria-hidden="true" />{exporting ? t('common.loading') : 'Export Excel'}</button>} />
      {!isAdmin && <Alert msg={{ kind: 'warn', text: t('catalog.readOnly') }} />}
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <input type="search" aria-label={t('common.search')} placeholder={t('catalog.searchLabel')} value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 360 }} />
        <label className="chip"><input type="radio" name="inv-filter" checked={filter === 'all'} onChange={() => setFilter('all')} />{t('common.all')}</label>
        <label className="chip"><input type="radio" name="inv-filter" checked={filter === 'low'} onChange={() => setFilter('low')} />{t('inventory.lowOnly', { n: low })}</label>
        {loadedCount > 0 && <label className="chip"><input type="radio" name="inv-filter" checked={filter === 'loaded'} onChange={() => setFilter('loaded')} />{t('inventory.loadedOnly', { n: loadedCount })}</label>}
      </div>
      {isLoading ? <Skeleton rows={6} /> : list.length === 0 ? (
        <div className="card"><Empty icon={<Boxes size={26} />} title={t('common.noMatches')} /></div>
      ) : (
        <div className="table-wrap"><table className="table-stack">
          <thead><tr><th scope="col">{t('inventory.item')}</th><th scope="col">{t('inventory.onHand')}</th><th scope="col">{t('inventory.threshold')}</th><th scope="col">{t('inventory.avgCost')}</th><th scope="col">{t('inventory.value')}</th><th scope="col"><span className="sr-only">{t('common.edit')}</span></th></tr></thead>
          <tbody>{pg.rows.map((r) => (
            <tr key={r.variant_id} className={r.active ? '' : 'dim'}>
              <td className="lead"><div className="cell-title">{r.name}</div>{r.sub && <div className="cell-sub">{r.sub}</div>}</td>
              <td data-label={t('inventory.onHand')} className="num"><strong>{Number.isInteger(r.on_hand) ? r.on_hand : qtyText(r.on_hand, r.units, { case: t('qty.case'), cases: t('qty.cases'), pcs: t('qty.pcs') })}</strong>{' '}
                {r.on_hand < 0 ? <span className="badge badge-red">{t('inventory.negative')}</span> : isLow(r) && <span className="badge badge-amber">{t('inventory.low')}</span>}
                {(onTruck.get(r.variant_id) ?? 0) > 0 && <div className="cell-sub" data-testid="inv-on-truck">{t('inventory.onTruck', { n: onTruck.get(r.variant_id), g: r.on_hand - (onTruck.get(r.variant_id) ?? 0) })}</div>}
                {(() => {
                  const ld = loadedMap.get(r.variant_id)
                  if (!ld || ld.qty <= 0) return null
                  return <div className="cell-sub" data-testid="inv-loaded-vehicle"><span className="badge badge-blue">{t('inventory.loadedInVehicle', { n: fmtQty(ld.qty, r.units), v: [...new Set(ld.vehicles)].join(', '), total: fmtQty(r.on_hand + ld.qty, r.units) })}</span></div>
                })()}
                {days.get(r.variant_id) != null && <div className="cell-sub">{t('inventory.lasts', { d: Math.floor(days.get(r.variant_id)!) })}</div>}</td>
              <td data-label={t('inventory.threshold')} className="num">{r.low_threshold || '—'}</td>
              <td data-label={t('inventory.avgCost')} className="num">{r.avg_cost_paise ? formatPaise(r.avg_cost_paise) : '—'}</td>
              <td data-label={t('inventory.value')} className="num">{formatPaise(Math.max(r.on_hand, 0) * r.avg_cost_paise)}</td>
              <td className="actions"><button type="button" className="btn-sm" onClick={() => setOpen(r.variant_id)}>{isAdmin ? t('common.edit') : t('common.view')}</button></td>
            </tr>))}
          </tbody>
        </table><Pager p={pg} /></div>
      )}
      <Sheet open={!!current} wide title={current?.name} onClose={() => setOpen(null)}>
        {current && <StockEditor key={current.variant_id} row={current} canEdit={isAdmin} loaded={loadedMap.get(current.variant_id)} />}
      </Sheet>
    </section>
  )
}

function StockEditor({ row, canEdit, loaded }: { row: StockRow; canEdit: boolean; loaded?: { qty: number; vehicles: string[] } }) {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const [mode, setMode] = useState<'count' | 'delta'>('count')
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('')
  const [threshold, setThreshold] = useState(String(row.low_threshold))
  const [msg, setMsg] = useState<Msg>(null)
  const moves = useQuery({
    queryKey: ['stock_move', row.variant_id],
    queryFn: () => must<Move[]>(supabase.from('stock_move').select('id, qty, kind, reason, balance_after, at, cash_sale_id, route_day_plan_id').eq('variant_id', row.variant_id).order('at', { ascending: false }).limit(50)),
  })
  // Manual adjustments can be undone once (an opposite move is added; both stay in the history).
  const undone = new Set((moves.data ?? []).map((m) => m.reason?.match(/^Undo: #(\d+)$/)?.[1]).filter(Boolean).map(Number))
  const canUndo = (m: Move) => canEdit && m.kind === 'adjust' && !m.cash_sale_id && !m.route_day_plan_id && !m.reason?.startsWith('Undo:') && !undone.has(m.id)
  const undo = async (m: Move) => {
    try { await must(supabase.rpc('undo_stock_adjust', { p_move: m.id })); setMsg({ kind: 'success', text: t('inventory.undone', { n: m.qty > 0 ? `+${m.qty}` : m.qty }) }); refresh() }
    catch (err) { setMsg({ kind: 'error', text: errorMessage(t, err) }) }
  }
  const refresh = () => { void qc.invalidateQueries({ queryKey: ['stock'] }); void qc.invalidateQueries({ queryKey: ['stock_move', row.variant_id] }) }
  const loc = i18n.language === 'hi' ? 'hi-IN' : 'en-IN'

  const adjust = async (e: FormEvent) => {
    e.preventDefault(); setMsg(null)
    try {
      await must(supabase.rpc('adjust_stock', { p_variant_id: row.variant_id, p_mode: mode, p_qty: Number(qty), p_reason: reason.trim() }))
      setQty(''); setReason(''); setMsg({ kind: 'success', text: t('common.saved') }); refresh()
    } catch (err) { setMsg({ kind: 'error', text: errorMessage(t, err) }) }
  }
  const saveThreshold = async (e: FormEvent) => {
    e.preventDefault(); setMsg(null)
    try {
      await must(supabase.rpc('set_stock_threshold', { p_variant_id: row.variant_id, p_threshold: Number(threshold) }))
      setMsg({ kind: 'success', text: t('common.saved') }); refresh()
    } catch (err) { setMsg({ kind: 'error', text: errorMessage(t, err) }) }
  }
  const qtyOk = qty.trim() !== '' && Number.isInteger(Number(qty)) && (mode === 'delta' ? Number(qty) !== 0 : Number(qty) >= 0)

  return (
    <div className="stack-lg">
      <div className="stats">
        <div className="stat"><div className="label">{t('inventory.onHand')}</div><div className="value num">{row.on_hand}</div></div>
        {loaded && loaded.qty > 0 && <>
          <div className="stat"><div className="label">{t('inventory.loadedLabel')} ({[...new Set(loaded.vehicles)].join(', ')})</div><div className="value num">{loaded.qty}</div></div>
          <div className="stat"><div className="label">{t('inventory.totalWithVehicle')}</div><div className="value num">{row.on_hand + loaded.qty}</div></div>
        </>}
        <div className="stat"><div className="label">{t('inventory.avgCost')}</div><div className="value num">{row.avg_cost_paise ? formatPaise(row.avg_cost_paise) : '—'}</div></div>
      </div>
      <Alert msg={msg} />
      {canEdit && <>
        <form className="stack" onSubmit={saveThreshold} noValidate>
          <h3>{t('inventory.threshold')}</h3>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <label className="field grow"><span>{t('inventory.thresholdHint')}</span><input type="number" inputMode="numeric" min={0} value={threshold} onChange={(e) => setThreshold(e.target.value)} /></label>
            <button type="submit" disabled={!(Number(threshold) >= 0) || threshold.trim() === ''}>{t('common.save')}</button>
          </div>
        </form>
        <form className="stack" onSubmit={adjust} noValidate>
          <h3>{t('inventory.adjust')}</h3>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <label className="chip"><input type="radio" name="adj-mode" checked={mode === 'count'} onChange={() => setMode('count')} />{t('inventory.modeCount')}</label>
            <label className="chip"><input type="radio" name="adj-mode" checked={mode === 'delta'} onChange={() => setMode('delta')} />{t('inventory.modeDelta')}</label>
          </div>
          <div className="form-grid">
            <label className="field"><span>{mode === 'count' ? t('inventory.countedCases') : t('inventory.deltaCases')}</span>
              <input type="number" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></label>
            <label className="field"><span>{t('inventory.reason')}</span>
              <input maxLength={200} placeholder={t('inventory.reasonPh')} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          </div>
          <div className="row"><button type="submit" className="primary" disabled={!qtyOk || reason.trim().length < 2}>{t('inventory.saveAdjust')}</button></div>
        </form>
      </>}
      <div className="stack">
        <h3>{t('inventory.history')}</h3>
        {moves.isLoading ? <Skeleton rows={3} /> : !moves.data?.length ? <p className="muted">{t('inventory.noMoves')}</p> : (
          <div className="table-wrap"><table className="table-stack">
            <thead><tr><th scope="col">{t('audit.when')}</th><th scope="col">{t('inventory.kind')}</th><th scope="col">{t('inventory.change')}</th><th scope="col">{t('inventory.balance')}</th></tr></thead>
            <tbody>{moves.data.map((m) => (
              <tr key={m.id}>
                <td className="lead num nowrap">{new Date(m.at).toLocaleString(loc, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</td>
                <td data-label={t('inventory.kind')}>{t(`inventory.kinds.${m.kind}`)}{m.reason && <div className="cell-sub">{m.reason}</div>}</td>
                <td data-label={t('inventory.change')} className="num"><span className={`badge ${m.qty > 0 ? 'badge-green' : 'badge-red'}`}>{m.qty > 0 ? `+${m.qty}` : m.qty}</span></td>
                <td data-label={t('inventory.balance')} className="num">{m.balance_after}</td>
                <td className="actions">{canUndo(m) && <button type="button" className="btn-sm" data-testid="undo-adjust" onClick={() => void undo(m)}>{t('inventory.undo')}</button>}</td>
              </tr>))}
            </tbody>
          </table></div>
        )}
      </div>
    </div>
  )
}
