import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Boxes, Scale, Wallet, ClipboardList, IndianRupee, Package, Phone, Store, Truck, TrendingUp } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { must, usePacks, useVariants, useVehicles, type Shop } from '../../shared/api/db'
import { useAuth } from '../../shared/api/auth'
import { formatPaise } from '../../shared/money'
import { casesNum } from '../../shared/cases'
import { Empty, Skeleton } from '../../shared/ui/kit'
import { Pager } from '../../shared/ui/Pager'
import { usePaged } from '../../shared/ui/paging'
import { ProductImage } from '../../shared/ui/ProductImage'
import { initials } from '../../shared/ui/util'
import { lowIds, useStockWatch } from '../../shared/api/db'
import { useStockRows } from './stockRows'
import { Insights } from './Insights'
import { DayPnlCard } from './KharchaPage'
import { useInsights } from './useInsights'
import { isLive, linesCases, linesTotal, planDates, useLocaleDate, useOrdersFor, usePlans, todayIST, addDays } from './opsData'
import { type SalesReport } from '../../shared/salesReport.js'

type Handover = { expected_cash_paise: number; handed_cash_paise: number; stock_diff: unknown[]; received_at: string | null }

/** Money at a glance: today's payments (IST), what shops owe, overdue shops and closings with differences. */
const useMoney = () => useQuery({
  queryKey: ['dash-money'],
  queryFn: async () => {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    const since = new Date(`${today}T00:00:00+05:30`).toISOString()
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString()
    const [pays, bills, bal, hand] = await Promise.all([
      must<{ amount_paise: number; payment_mode: string }[]>(supabase.from('ledger_entry').select('amount_paise, payment_mode').eq('type', 'payment').gte('created_at', since)),
      // counter + truck bills are paid in full on the spot, so they are money collected today too
      must<{ cash_in_paise: number; payment_mode: string }[]>(supabase.from('cash_sale').select('cash_in_paise, payment_mode').is('voided_at', null).gte('created_at', since)),
      must<{ balance_paise: number; overdue_paise: number }[]>(supabase.from('v_shop_balance').select('balance_paise, overdue_paise').gt('balance_paise', 0)),
      must<Handover[]>(supabase.from('cash_handover').select('expected_cash_paise, handed_cash_paise, stock_diff, received_at').gte('closed_at', weekAgo)),
    ])
    const paid = (m?: string) => pays.filter((p) => !m || p.payment_mode === m).reduce((a, p) => a - p.amount_paise, 0)
      + bills.filter((b) => !m || b.payment_mode === m).reduce((a, b) => a + b.cash_in_paise, 0)
    const flagged = hand.filter((h) => h.handed_cash_paise !== h.expected_cash_paise || (h.stock_diff?.length ?? 0) > 0)
    const overdue = bal.filter((b) => b.overdue_paise > 0)
    return {
      collected: paid(), cash: paid('cash'), upi: paid('upi'),
      outstanding: bal.reduce((a, b) => a + b.balance_paise, 0), owing: bal.length,
      overdueN: overdue.length, overdueAmt: overdue.reduce((a, b) => a + b.overdue_paise, 0),
      flaggedN: flagged.length, awaiting: hand.filter((h) => !h.received_at).length,
    }
  },
})

/** Ticks every minute so the cutoff countdown stays current. */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(id) }, [])
  return now
}

export default function DashboardPage() {
  const { t, i18n } = useTranslation()
  const { profile } = useAuth()
  const fmt = useLocaleDate()
  const now = useNow()
  const plans = usePlans()
  const money = useMoney()
  const packs = usePacks()
  const variants = useVariants()
  const vehicles = useVehicles()
  const day = planDates(plans.data ?? [])[0]
  const dayPlans = (plans.data ?? []).filter((p) => p.date === day)
  const orders = useOrdersFor(dayPlans.map((p) => p.id))
  const shops = useQuery({
    queryKey: ['shop', 'by-route', dayPlans.map((p) => p.route_id)],
    enabled: dayPlans.length > 0,
    queryFn: () => must<Shop[]>(supabase.from('shop').select('*').in('route_id', dayPlans.map((p) => p.route_id)).eq('active', true).order('stop_seq')),
  })
  const hi = i18n.language === 'hi'
  const stockRows = useStockRows()
  const watch = useStockWatch().data
  const low = lowIds(watch)
  const daysLeft = new Map((watch ?? []).map((w) => [w.variant_id, w.days_left]))
  const lowStock = stockRows.rows.filter((r) => r.active && low.has(r.variant_id)).sort((a, b) => (daysLeft.get(a.variant_id) ?? 999) - (daysLeft.get(b.variant_id) ?? 999))

  const [vehPeriod, setVehPeriod] = useState<'today' | 'week'>('today')
  const vehFrom = vehPeriod === 'today' ? todayIST() : addDays(todayIST(), -7)
  const vehReport = useQuery({
    queryKey: ['sales_report_veh', vehFrom, todayIST()],
    queryFn: () => must<SalesReport>(supabase.rpc('sales_report', { p_from: vehFrom, p_to: todayIST() })),
    refetchInterval: 120_000,
  })

  const live = useMemo(() => (orders.data ?? []).filter(isLive), [orders.data])
  // Counter + truck bills are orders too: they count in 'Most ordered' and in the shop / case / value boxes.
  const ins = useInsights().data
  const boughtToday = useMemo(() => new Set((ins?.shops ?? []).filter((x) => x.since === 0).map((x) => x.id)), [ins])
  const top = useMemo(() => {
    const qty = new Map<string, number>()
    for (const o of live) for (const l of o.order_line) qty.set(l.variant_id, (qty.get(l.variant_id) ?? 0) + l.qty_ordered)
    for (const i of ins?.items ?? []) if (i.cases7) qty.set(i.id, (qty.get(i.id) ?? 0) + i.cases7)
    const pk = new Map(packs.data?.map((p) => [p.id, p]))
    return [...qty.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id, n]) => {
      const v = variants.data?.find((x) => x.id === id); const p = v && pk.get(v.pack_id)
      const pn = (hi && p?.name_hi) || p?.name_en || ''
      return { id, n, img: v?.image_path, name: v && v.flavour_en !== p?.name_en ? `${(hi && v.flavour_hi) || v.flavour_en} · ${pn}` : pn }
    })
  }, [live, ins, packs.data, variants.data, hi])

  if (plans.isLoading) return <Skeleton rows={6} />

  const hour = Number(new Date(now).toLocaleString('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Asia/Kolkata' }))
  const greet = t(hour < 12 ? 'dash.morning' : hour < 17 ? 'dash.afternoon' : 'dash.evening', { name: profile?.name.split(' ')[0] ?? '' })
  const total = shops.data?.length ?? 0
  const topShops = (ins?.shops ?? []).map((x) => {
    return { id: x.id, name: x.name, owner: x.owner, cases: x.cases7, top: x.likely.slice(0, 2).map((l) => `${l.label} ×${l.qty}`).join(', ') }
  }).filter((x) => x.cases > 0).sort((a, b) => b.cases - a.cases).slice(0, 6)
  const orderedShops = new Set([...live.map((o) => o.shop_id), ...boughtToday])
  const missing = (shops.data ?? []).filter((x) => !orderedShops.has(x.id))
  const cases = live.reduce((a, o) => a + linesCases(o), 0) + (ins?.kpi.today.cases ?? 0)
  const value = live.reduce((a, o) => a + linesTotal(o), 0) + (ins?.kpi.today.value ?? 0)
  // Shops order until midnight before the delivery day (IST).
  const cutoff = day ? new Date(`${day}T00:00:00+05:30`).getTime() - 60_000 : 0
  const left = cutoff - now
  const leftLabel = left <= 0 ? t('dash.cutoffPassed') : t('dash.cutoffIn', { h: Math.floor(left / 3_600_000), m: Math.floor((left % 3_600_000) / 60_000) })
  const maxTop = top[0]?.n ?? 1

  return (
    <section className="stack-lg">
      <section className="hero on-dark" aria-label={t('dash.title')}>
        <div className="grow">
          <p className="hero-kicker">{greet}</p>
          <h1>{day ? fmt(day, true) : t('loading.noPlans')}</h1>
          {ins && <p className="hero-sub">{t('dash.heroSales', { v: formatPaise(Math.round(ins.kpi.today.value / 100) * 100), c: casesNum(ins.kpi.today.cases), b: ins.kpi.today.bills })}</p>}
          {day && live.length > 0 && <p className="hero-sub">{t('dash.heroLine', { routes: dayPlans.map((p) => p.route.name).join(', ') })} · <strong>{leftLabel}</strong></p>}
        </div>
      </section>

      {profile?.role === 'admin' && <DayPnlCard link />}

      <Insights />


      {money.data && (
        <div className="stack">
          <h2>{t('dash.money')}</h2>
          <div className="stats">
            <Kpi icon={<Wallet size={18} />} tone="green" label={t('dash.collectedToday')} value={formatPaise(money.data.collected)} sub={t('dash.cashUpi', { cash: formatPaise(money.data.cash), upi: formatPaise(money.data.upi) })} />
            <Link to="/admin/khata" className="kpi-link"><Kpi icon={<IndianRupee size={18} />} tone="blue" label={t('dash.outstanding')} value={formatPaise(money.data.outstanding)} sub={t('dash.shopsOwe', { n: money.data.owing })} /></Link>
            <Link to="/admin/khata" className="kpi-link"><Kpi icon={<AlertTriangle size={18} />} tone={money.data.overdueN ? 'amber' : 'green'} label={t('dash.overdueShops')} value={`${money.data.overdueN}`} sub={t('dash.overdueAmt', { v: formatPaise(money.data.overdueAmt) })} /></Link>
            <Link to="/admin/closing" className="kpi-link"><Kpi icon={<Scale size={18} />} tone={money.data.flaggedN || money.data.awaiting ? 'amber' : 'green'} label={t('dash.flagged')} value={`${money.data.flaggedN}`} sub={money.data.awaiting ? t('dash.flaggedSub', { n: money.data.awaiting }) : money.data.flaggedN ? t('dash.allReceived') : t('dash.nothingFlagged')} /></Link>
          </div>
        </div>
      )}

      {lowStock.length > 0 && (
        <div className="card stack">
          <div className="row-between"><h2>{t('inventory.dashTitle')}</h2>
            <Link to="/admin/inventory" className="button btn-sm"><Boxes size={16} aria-hidden="true" />{t('inventory.dashOpen', { n: lowStock.length })}</Link></div>
          <ul className="plain-list stack">{lowStock.slice(0, 8).map((r) => (
            <li key={r.variant_id} className="row-between"><span>{r.name}</span>
              <span className={`badge ${r.on_hand < 0 ? 'badge-red' : 'badge-amber'} num`}>{daysLeft.get(r.variant_id) != null ? t('inventory.dashDays', { n: r.on_hand, d: Math.floor(daysLeft.get(r.variant_id)!) }) : t('inventory.dashLeft', { n: r.on_hand, min: r.low_threshold })}</span></li>))}
          </ul>
        </div>
      )}

      {(live.length > 0 || (ins?.kpi.all.bills ?? 0) > 0) && <>
        <div className="stats" data-testid="today-boxes">
          <Kpi icon={<Store size={18} />} tone="green" label={t('dash.orders')} value={`${orderedShops.size}`} sub={total ? t('dash.ofShopsSales', { n: total, s: boughtToday.size }) : t('dash.boughtTodaySub', { n: boughtToday.size, w: ins?.kpi.last7.shops ?? 0 })} />
          <Kpi icon={<Package size={18} />} tone="blue" label={t('orders.cases')} value={casesNum(cases)} sub={t('dash.ordersBills', { o: live.length, b: ins?.kpi.today.bills ?? 0 })} />
          <Kpi icon={<IndianRupee size={18} />} tone="violet" label={t('dash.value')} value={formatPaise(value)} sub={cases ? t('dash.perCase', { v: formatPaise(Math.round(value / cases)) }) : '—'} />
          <Kpi icon={<Phone size={18} />} tone={missing.length ? 'amber' : 'green'} label={t('dash.notOrdered')} value={`${missing.length}`} sub={missing.length ? t('dash.callThem') : t('dash.allIn')} />
        </div>

        <div className="dash-grid">
          {live.length > 0 ? <div className="stack">
            <h2>{t('dash.routes')}</h2>
            {dayPlans.map((p) => {
              const os = live.filter((o) => o.route_day_plan_id === p.id)
              const routeShops = (shops.data ?? []).filter((x) => x.route_id === p.route_id).length
              const c = os.reduce((a, o) => a + linesCases(o), 0)
              const veh = vehicles.data?.find((v) => v.id === p.vehicle_id)
              const cap = veh?.capacity_cases ?? 120
              return (
                <Link key={p.id} to="/admin/loading" className="card route-card">
                  <div className="row-between"><div className="row"><span className="icon-tile sm"><Truck size={18} aria-hidden="true" /></span><strong>{p.route.name}</strong>{veh && <span className="cell-sub">({veh.name})</span>}</div>
                    <span className={`badge ${p.status === 'planning' ? 'badge-blue' : 'badge-amber'}`}>{t(`loading.status.${p.status}`)}</span></div>
                  <Meter label={t('dash.shopsOrdered')} value={os.length} max={routeShops} />
                  <Meter label={t('dash.truckFill')} value={c} max={cap} warn />
                  <div className="cell-sub num">{formatPaise(os.reduce((a, o) => a + linesTotal(o), 0))}</div>
                </Link>)
            })}
          </div> : (
          <div className="stack" data-testid="top-shops">
            <h2>{t('dash.topShops7')}</h2>
            <div className="card">
              {!topShops.length ? <Empty icon={<Store size={24} />} title={t('dash.noOrdersYet')} /> : (
                <ul className="plain-list top-list">{topShops.map((x) => (
                  <li key={x.id}><span className="avatar-sm" aria-hidden="true">{initials(x.name)}</span>
                    <div className="grow"><div className="row-between"><span className="cell-title">{x.name}{x.owner ? <span className="muted"> · {x.owner}</span> : null}</span><strong className="num">{x.cases}</strong></div>
                      <div className="bar"><i style={{ width: `${(x.cases / (topShops[0]?.cases || 1)) * 100}%` }} /></div>
                      <div className="cell-sub">{x.top}</div></div></li>))}
                </ul>)}
            </div>
          </div>)}
          <div className="stack" data-testid="most-ordered">
            <h2>{t('dash.topItems7')}</h2>
            <div className="card">
              {top.length === 0 ? <Empty icon={<TrendingUp size={24} />} title={t('dash.noOrdersYet')} /> : (
                <ul className="plain-list top-list">{top.map((x) => (
                  <li key={x.id}><ProductImage path={x.img} name={x.name} size={44} />
                    <div className="grow"><div className="row-between"><span className="cell-title">{x.name}</span><strong className="num">{x.n}</strong></div>
                      <div className="bar"><i style={{ width: `${(x.n / maxTop) * 100}%` }} /></div></div></li>))}
                </ul>
              )}
            </div>
          </div>
        </div>

        <div className="card stack" style={{ gap: 10 }} data-testid="vehicle-sales-card">
          <div className="row-between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 17 }}>{t('dash.vehicleSales', 'Vehicle sales')}</h2>
              <div className="cell-sub">{t('dash.vehicleSalesSub', 'Sales by vehicle & counter')}</div>
            </div>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <div className="segmented" role="tablist">
                <button type="button" role="tab" className="btn-sm" aria-selected={vehPeriod === 'today'} onClick={() => setVehPeriod('today')}>{t('srep.k.today')}</button>
                <button type="button" role="tab" className="btn-sm" aria-selected={vehPeriod === 'week'} onClick={() => setVehPeriod('week')}>{t('srep.k.week')}</button>
              </div>
              <Link to="/admin/report" className="button btn-sm ghost" style={{ textDecoration: 'none' }}>
                <TrendingUp size={15} aria-hidden="true" /> {t('dash.viewReport', 'Full report')}
              </Link>
            </div>
          </div>
          {vehReport.isLoading ? <Skeleton rows={3} /> : (() => {
            const list = vehReport.data?.by_vehicle ?? []
            const totalGross = Math.max(1, Number(vehReport.data?.totals?.gross_paise ?? 0))
            if (!list.length) {
              return (
                <div className="muted" style={{ padding: '8px 0', fontSize: 13 }}>
                  {t('dash.noVehicleSales', 'No sales recorded for this period.')}
                  {vehPeriod === 'today' && (
                    <button type="button" className="btn-sm" style={{ marginLeft: 8 }} onClick={() => setVehPeriod('week')}>
                      {t('dash.week', 'Last 7 days')}
                    </button>
                  )}
                </div>
              )
            }
            return (
              <ul className="plain-list stack" style={{ gap: 8 }}>
                {list.map((v) => {
                  const pct = (Number(v.amount_paise) / totalGross) * 100
                  return (
                    <li key={v.vehicle} className="stack" style={{ gap: 3 }}>
                      <div className="row-between cell-sub" style={{ gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, color: 'var(--text, #0f172a)' }}>
                          <Truck size={14} style={{ verticalAlign: 'middle', marginRight: 5 }} />
                          {v.vehicle}
                        </span>
                        <span className="num">
                          {v.cases} {t('srep.casesShort')} · {formatPaise(v.amount_paise)}
                          <span className="muted" style={{ marginLeft: 6 }}>({v.bills} {t('srep.billsShort')})</span>
                        </span>
                      </div>
                      <div className="srep-bar">
                        <i style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
                      </div>
                    </li>
                  )
                })}
              </ul>
            )
          })()}
        </div>

        {total > 0 && <div className="stack">
          <div className="row-between"><h2>{t('dash.callList', { n: missing.length })}</h2>
            <Link to="/admin/orders" className="button btn-sm"><ClipboardList size={16} aria-hidden="true" />{t('orders.new')}</Link></div>
          {missing.length === 0 ? <p className="muted">{t('dash.allOrdered')}</p> : <CallShops shops={missing} />}
        </div>}
        <InviteShops />
      </>}
    </section>
  )
}

/** Route shops that have not ordered yet: searchable, 20 at a time. */
function CallShops({ shops }: { shops: Shop[] }) {
  const { t } = useTranslation()
  const [q, setQ] = useState('')
  const ql = q.trim().toLowerCase()
  const list = ql ? shops.filter((x) => `${x.name} ${x.owner_name ?? ''} ${x.phone ?? ''} ${x.locality ?? ''}`.toLowerCase().includes(ql)) : shops
  const pg = usePaged(list, 20)
  return (
    <div className="stack" data-testid="call-shops">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('ins.shops.search')} aria-label={t('ins.shops.search')} style={{ maxWidth: 420 }} />
      <div className="table-wrap"><table className="table-stack"><tbody>{pg.rows.map((x) => (
        <tr key={x.id}><td className="lead"><div className="row"><span className="avatar-sm" aria-hidden="true">{initials(x.name)}</span>
          <div><div className="cell-title">{x.name}</div><div className="cell-sub">{[x.owner_name, x.locality, x.phone].filter(Boolean).join(' · ')}</div></div></div></td>
          <td className="actions">{x.phone && <a className="button btn-sm" href={`tel:+91${x.phone}`}><Phone size={16} aria-hidden="true" />{t('shops.call')}</a>}</td></tr>))}
        {!list.length && <tr><td className="muted">{t('common.noMatches')}</td></tr>}
      </tbody></table><Pager p={pg} /></div>
    </div>
  )
}

const GROUP_LINK = 'https://chat.whatsapp.com/L2oweV0q01131uUae2RpLu'
type Invite = { id: string; name: string; owner_name: string | null; phone: string; locality: string | null; bought: boolean; left_count: number }

/** WhatsApp community: up to 50 shops a day to send the group link to. Buyers first, then by area. */
function InviteShops() {
  const { t } = useTranslation()
  const [sent, setSent] = useState<Set<string>>(new Set())
  const [failed, setFailed] = useState(false)
  const me = useAuth().profile?.name.split(' ')[0] ?? ''
  const q = useQuery({ queryKey: ['invite-batch'], queryFn: () => must<Invite[]>(supabase.rpc('invite_batch', { p_limit: 50 })) })
  const rows = q.data ?? []
  const pg = usePaged(rows, 10)
  if (q.isLoading) return null
  const left = Math.max(0, (rows[0]?.left_count ?? 0) - sent.size)
  const send = (x: Invite) => {
    // say who is writing: a bare "K.D. Foods se" got "kon ho bhai?" replies
    const text = t(x.bought ? 'dash.invite.msgBuyer' : 'dash.invite.msgNew', { owner: x.owner_name || x.name, me: me || 'Mehul', link: GROUP_LINK })
    window.open(`https://wa.me/91${x.phone.replace(/\D/g, '').slice(-10)}?text=${encodeURIComponent(text)}`, '_blank')
    setSent((s) => new Set(s).add(x.id))
    setFailed(false)
    // The request is only sent when something waits for it: `void supabase.rpc(...)` never sent it, so no invite was ever recorded (13 Nov).
    must(supabase.rpc('mark_invited', { p_shop: x.id })).catch(() => {
      setSent((s) => { const n = new Set(s); n.delete(x.id); return n })   // not recorded: show it again instead of pretending it was saved
      setFailed(true)
    })
  }
  return (
    <div className="stack" data-testid="invite-shops">
      <h2>{t('dash.invite.title', { n: left })}</h2>
      <p className="muted">{t('dash.invite.hint')}</p>
      {failed && <p role="alert" className="muted" style={{ color: '#b91c1c' }}>{t('dash.invite.saveFailed')}</p>}
      {rows.length === 0 ? <p className="muted">{t('dash.invite.done')}</p> : (
        <div className="table-wrap"><table className="table-stack"><tbody>{pg.rows.map((x) => (
          <tr key={x.id}><td className="lead"><div className="row"><span className="avatar-sm" aria-hidden="true">{initials(x.name)}</span>
            <div><div className="cell-title">{x.name}{x.bought ? ' ★' : ''}</div><div className="cell-sub">{[x.owner_name, x.locality, x.phone].filter(Boolean).join(' · ')}</div></div></div></td>
            <td className="actions">{sent.has(x.id) ? <span className="muted">{t('dash.invite.sent')}</span>
              : <button type="button" className="button btn-sm" onClick={() => send(x)}>{t('dash.invite.send')}</button>}</td></tr>))}
        </tbody></table><Pager p={pg} /></div>
      )}
    </div>
  )
}

function Kpi({ icon, tone, label, value, sub }: { icon: React.ReactNode; tone: string; label: string; value: string; sub: string }) {
  return (
    <div className={`stat kpi kpi-${tone}`}>
      <span className="kpi-icon" aria-hidden="true">{icon}</span>
      <div className="label">{label}</div>
      <div className="value num">{value}</div>
      <div className="cell-sub">{sub}</div>
    </div>
  )
}

function Meter({ label, value, max, warn }: { label: string; value: number; max: number; warn?: boolean }) {
  const pct = max ? Math.min(100, Math.round((value / max) * 100)) : 0
  const over = warn && value > max
  return (
    <div className="meter">
      <div className="row-between cell-sub"><span>{label}</span><span className="num">{value} / {max}</span></div>
      <div className={`bar${over ? ' bar-over' : ''}`} role="progressbar" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}><i style={{ width: `${pct}%` }} /></div>
    </div>
  )
}
