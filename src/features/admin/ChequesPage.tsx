import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Landmark } from 'lucide-react'
import { supabase } from '../../shared/api/supabase'
import { formatPaise } from '../../shared/money'
import { errorMessage } from '../../shared/ui/errors'
import { useRemembered } from '../../shared/ui/draft'
import { Alert, Empty, PageHeader, Skeleton, type Msg } from '../../shared/ui/kit'
import { CHEQUE_KEYS, dateState, tabOf, type Cheque, type ChequeTab } from './cheque'
import { useCheques } from './chequeData'
import { MONEY_KEYS, useMoneyAccounts } from './money'

// Cheques (owner, 14 Dec 2026): every cheque from a parchi or a khata payment, from received to cleared. One tap moves it on:
// in hand -> Deposited (which bank) -> Cleared, or Bounced / Returned with a reason (the amount goes back on the shop's khata).
// Telegram: the morning report lists what to bank today, dates coming up and cheques not marked cleared; a bounce alerts at once.
const TABS: ChequeTab[] = ['due', 'upcoming', 'deposited', 'bounced', 'cleared']
const TONE = { red: 'badge-red', amber: 'badge-amber', blue: 'badge-blue', grey: '' } as const

export default function ChequesPage() {
  const { t, i18n } = useTranslation()
  const list = useCheques(true)
  const [tab, setTab] = useRemembered<ChequeTab>('view:cheques:tab', 'due')
  const all = list.data ?? []
  const count = (k: ChequeTab) => all.filter((c) => tabOf(c) === k).length
  const inHand = all.filter((c) => c.status === 'in_hand')
  const week = inHand.filter((c) => c.days <= 7)
  const bounced = all.filter((c) => c.status === 'bounced')
  const sum = (xs: Cheque[]) => xs.reduce((a, c) => a + Number(c.amount_paise), 0)
  const rows = all.filter((c) => tabOf(c) === tab)
  const loc = i18n.language === 'hi' ? 'hi-IN' : 'en-IN'
  const day = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString(loc, { day: 'numeric', month: 'short' })
  return (
    <section className="stack-lg">
      <PageHeader title={t('cheque.title')} sub={t('cheque.sub')} />
      {list.isError && <Alert msg={{ kind: 'error', text: errorMessage(t, list.error) }} />}
      <div className="stats" data-testid="cheque-stats">
        <div className="stat"><div className="label">{t('cheque.inHand')}</div><div className="value num">{formatPaise(sum(inHand))}</div><div className="cell-sub">{t('cheque.n', { count: inHand.length })}</div></div>
        <div className="stat"><div className="label">{t('cheque.thisWeek')}</div><div className="value num">{formatPaise(sum(week))}</div><div className="cell-sub">{t('cheque.n', { count: week.length })}</div></div>
        <div className="stat"><div className="label">{t('cheque.bounced')}</div><div className="value num">{formatPaise(sum(bounced))}</div><div className="cell-sub">{t('cheque.n', { count: bounced.length })}</div></div>
      </div>
      <div className="segmented" role="tablist" aria-label={t('cheque.title')} style={{ flexWrap: 'wrap' }}>
        {TABS.map((k) => <button key={k} type="button" role="tab" className="btn-sm" aria-selected={tab === k} onClick={() => setTab(k)} data-testid={`cheque-tab-${k}`}>
          {t(`cheque.tab.${k}`)}{count(k) ? ` (${count(k)})` : ''}</button>)}
      </div>
      {list.isLoading ? <Skeleton rows={4} />
        : !rows.length ? <Empty icon={<Landmark size={24} />} title={t(`cheque.empty.${tab}`)} />
          : <ul className="plain-list stack" style={{ gap: 10 }} data-testid="cheque-list">{rows.map((c) => <Row key={c.id} c={c} day={day} />)}</ul>}
      <p className="muted">{t('cheque.how')}</p>
    </section>
  )
}

function Row({ c, day }: { c: Cheque; day: (d: string) => string }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const accounts = useMoneyAccounts()
  const banks = (accounts.data ?? []).filter((a) => a.active && a.kind !== 'cash')
  const [acting, setActing] = useState<null | 'deposited' | 'bounced' | 'returned'>(null)
  const [account, setAccount] = useState('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const s = dateState(c)
  const go = async (status: 'deposited' | 'cleared' | 'bounced' | 'returned') => {
    setBusy(true); setMsg(null)
    const { error } = await supabase.rpc('cheque_set', { p_id: c.id, p_status: status, p_account: account || null, p_reason: reason.trim() || null })
    setBusy(false)
    if (error) { setMsg({ kind: 'error', text: errorMessage(t, error) }); return }
    setActing(null); setReason('')
    for (const k of [...CHEQUE_KEYS, ...MONEY_KEYS]) void qc.invalidateQueries({ queryKey: [k] })
  }
  return (
    <li className="card stack" style={{ gap: 8 }} data-testid="cheque-row">
      <div className="row-between" style={{ gap: 8, alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <b>{c.shop}</b>{c.shop_bounces > 0 && <span className="badge badge-red" style={{ marginLeft: 6 }}>{t('cheque.shopBounced', { count: c.shop_bounces })}</span>}
          <div className="cell-sub">{c.bank} · {c.cheque_no}{c.party ? ` · ${c.party}` : ''}{c.bill ? ` · ${t('cheque.bill', { n: c.bill })}` : ''}</div>
        </div>
        <b className="num" style={{ whiteSpace: 'nowrap' }}>{formatPaise(c.amount_paise)}</b>
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <span className={`badge ${TONE[s.tone]}`}>{t(s.key, { n: s.n })}</span>
        <span className="cell-sub">{t('cheque.dated', { d: day(c.cheque_date) })} · {t('cheque.got', { d: day(c.received_at) })}
          {c.deposited_at ? ` · ${t('cheque.depositedOn', { d: day(c.deposited_at), a: c.account ?? '' })}` : ''}
          {c.cleared_at ? ` · ${t('cheque.clearedOn', { d: day(c.cleared_at) })}` : ''}{c.reason ? ` · ${c.reason}` : ''}</span>
      </div>
      {(c.status === 'in_hand' || c.status === 'deposited') && !acting && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {c.status === 'in_hand' && <button type="button" className="btn-sm primary" disabled={busy} onClick={() => setActing('deposited')} data-testid="cheque-deposit">{t('cheque.act.deposit')}</button>}
          <button type="button" className="btn-sm" disabled={busy} onClick={() => void go('cleared')} data-testid="cheque-clear">{t('cheque.act.clear')}</button>
          <button type="button" className="btn-sm" disabled={busy} onClick={() => setActing('bounced')} data-testid="cheque-bounce">{t('cheque.act.bounce')}</button>
          {c.status === 'in_hand' && <button type="button" className="btn-sm ghost" disabled={busy} onClick={() => setActing('returned')}>{t('cheque.act.return')}</button>}
          {c.phone && <a className="btn-sm ghost" href={`tel:${c.phone}`}>{t('cheque.call')}</a>}
        </div>)}
      {acting === 'deposited' && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="field" style={{ minWidth: 200 }}><span>{t('cheque.intoBank')}</span>
            <select value={account || banks[0]?.id || ''} onChange={(e) => setAccount(e.target.value)}>{banks.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <button type="button" className="btn-sm primary" disabled={busy} onClick={() => void go('deposited')}>{t('cheque.act.depositConfirm')}</button>
          <button type="button" className="btn-sm ghost" onClick={() => setActing(null)}>{t('common.cancel')}</button>
        </div>)}
      {(acting === 'bounced' || acting === 'returned') && (
        <div className="stack" style={{ gap: 6 }}>
          <label className="field"><span>{t(acting === 'bounced' ? 'cheque.bounceReason' : 'cheque.returnReason')}</span>
            <input maxLength={200} value={reason} autoFocus placeholder={t(acting === 'bounced' ? 'cheque.bounceHint' : 'cheque.returnHint')} onChange={(e) => setReason(e.target.value)} /></label>
          <p className="cell-sub" style={{ margin: 0 }}>{t('cheque.backOnKhata', { v: formatPaise(c.amount_paise) })}</p>
          <div className="row" style={{ gap: 6 }}>
            <button type="button" className="btn-sm danger" disabled={busy || !reason.trim()} onClick={() => void go(acting)}>{t(acting === 'bounced' ? 'cheque.act.bounceConfirm' : 'cheque.act.returnConfirm')}</button>
            <button type="button" className="btn-sm ghost" onClick={() => { setActing(null); setReason('') }}>{t('common.cancel')}</button>
          </div>
        </div>)}
      <Alert msg={msg} />
    </li>
  )
}
