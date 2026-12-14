import { useTranslation } from 'react-i18next'
import { DateField } from '../../shared/ui/DateField'
import { addDays, bankChoices, chequeProblem, type ChequeDraft } from './cheque'
import { useCheques } from './chequeData'

/** Cheque number, bank, date and name on the cheque. Used by the parchi form and Khata "receive payment" (owner, 14 Dec 2026).
 *  Phone first: the bank is one tap (the shop's own banks first), the date is one tap for the usual post-dated gaps. */
export function ChequeFields({ value, onChange, shopId, today, showErrors }: {
  /** Gets only the changed fields; the parent merges them into its latest draft (two quick taps must not undo each other). */
  value: ChequeDraft; onChange: (patch: Partial<ChequeDraft>) => void; shopId?: string | null; today: string; showErrors?: boolean
}) {
  const { t, i18n } = useTranslation()
  const list = useCheques()
  const banks = bankChoices(list.data ?? [], shopId)
  const set = onChange
  const problem = chequeProblem(value, today)
  const quick = [0, 7, 15, 30]
  const nice = new Date(`${value.date}T00:00:00`).toLocaleDateString(i18n.language === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  return (
    <div className="card stack" style={{ gap: 10, padding: 12 }} data-testid="cheque-fields">
      <div className="form-grid">
        <label className="field"><span>{t('cheque.no')}</span>
          <input inputMode="numeric" maxLength={6} value={value.no} placeholder="000000" data-testid="cheque-no"
            aria-invalid={showErrors && problem === 'cheque.err.no'} onChange={(e) => set({ no: e.target.value.replace(/\D/g, '').slice(0, 6) })} /></label>
        <label className="field"><span>{t('cheque.bank')}</span>
          <input list="cheque-banks" maxLength={60} value={value.bank} data-testid="cheque-bank" placeholder={t('cheque.bankHint')}
            aria-invalid={showErrors && problem === 'cheque.err.bank'} onChange={(e) => set({ bank: e.target.value })} />
          <datalist id="cheque-banks">{banks.all.map((b) => <option key={b} value={b} />)}</datalist></label>
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} role="group" aria-label={t('cheque.bank')}>
        {banks.all.slice(0, banks.own.length ? Math.max(4, banks.own.length) : 5).map((b) => (
          <button key={b} type="button" className="btn-sm" aria-pressed={value.bank.toLowerCase() === b.toLowerCase()} onClick={() => set({ bank: b })}>{b}</button>))}
      </div>
      <div className="stack" style={{ gap: 6 }}>
        <span className="cell-sub">{t('cheque.date')}</span>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          {quick.map((n) => { const d = addDays(today, n); return (
            <button key={n} type="button" className="btn-sm" aria-pressed={value.date === d} onClick={() => set({ date: d })}>{n === 0 ? t('cheque.today') : `+${n} ${t('cheque.days')}`}</button>) })}
          <DateField id="cheque-date" label={t('cheque.date')} value={value.date} min={addDays(today, -90)} max={addDays(today, 180)} onChange={(d) => set({ date: d })} testId="cheque-date" style={{ width: 'auto', minWidth: 160 }} />
        </div>
        {value.date > today && <span className="badge badge-blue" style={{ alignSelf: 'flex-start' }}>{t('cheque.postDated', { d: nice })}</span>}
      </div>
      <label className="field"><span>{t('cheque.party')} <span className="hint">({t('common.optional')})</span></span>
        <input maxLength={80} value={value.party} onChange={(e) => set({ party: e.target.value })} /></label>
      {showErrors && problem && <p className="cell-sub text-warn" style={{ margin: 0 }} data-testid="cheque-problem">{t(problem)}</p>}
    </div>
  )
}
