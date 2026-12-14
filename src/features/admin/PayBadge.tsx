import { useTranslation } from 'react-i18next'
import { formatPaise } from '../../shared/money'
import type { PayMode } from './cheque'
/** How a bill was paid: cash / UPI when fully paid, otherwise "Not paid" or "Part paid". A cheque bill says "Cheque": nothing came
 *  in cash, the cheque is a khata payment that the Cheques page follows until it clears. */
export function PayBadge({ total, paid, mode }: { total: number; paid?: number; mode: PayMode }) {
  const { t } = useTranslation()
  if (mode === 'cheque') return <span className="badge badge-blue" data-testid="pay-badge">{t('cheque.mode')}</span>
  const got = paid ?? total
  if (got >= total) return <span className={`badge ${mode === 'upi' ? 'badge-blue' : 'badge-green'}`}>{mode === 'upi' ? 'UPI' : t('driver.cash')}</span>
  if (got <= 0) return <span className="badge badge-red" data-testid="pay-badge">{t('sales.form.notPaid', { due: formatPaise(total) })}</span>
  return <span className="badge badge-amber" data-testid="pay-badge">{t('sales.form.partPaid', { paid: formatPaise(got), due: formatPaise(total - got) })}</span>
}
