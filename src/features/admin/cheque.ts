// Cheques (owner, 14 Dec 2026). Pure helpers, unit-tested in cheque.test.ts; the rules match cheque_receive() in
// supabase/migrations/20261214000100_cheques.sql so the form says what the database would refuse before saving.
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../shared/api/supabase'
import { must } from '../../shared/api/db'

export type PayMode = 'cash' | 'upi' | 'cheque'
export type ChequeStatus = 'in_hand' | 'deposited' | 'cleared' | 'bounced' | 'returned'
export interface ChequeDraft { no: string; bank: string; date: string; party: string }
export interface Cheque {
  id: string; shop_id: string; shop: string; locality: string | null; phone: string | null; amount_paise: number
  cheque_no: string; bank: string; cheque_date: string; party: string | null; status: ChequeStatus; bill: string | null; account: string | null
  received_at: string; deposited_at: string | null; cleared_at: string | null; closed_at: string | null; reason: string | null; days: number; shop_bounces: number
}

export const emptyCheque = (today: string): ChequeDraft => ({ no: '', bank: '', date: today, party: '' })

/** Banks seen most on cheques around Bhilai; the shop's own banks come first in the form. */
export const COMMON_BANKS = ['SBI', 'HDFC', 'ICICI', 'Axis', 'PNB', 'Bank of Baroda', 'Canara', 'Union Bank', 'Kotak', 'IDBI', 'Bank of India', 'CG Gramin']

/** Day + n days, as YYYY-MM-DD (dates are plain calendar days, no time zone). */
export function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5)

/** i18n key of the first problem, or null. Same limits as the database: 6 digits, a bank, date within -90..+180 days. */
export function chequeProblem(c: ChequeDraft, today: string): string | null {
  if (!/^\d{6}$/.test(c.no.trim())) return 'cheque.err.no'
  if (c.bank.trim().length < 2) return 'cheque.err.bank'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date)) return 'cheque.err.date'
  const d = daysBetween(today, c.date)
  if (d < -90) return 'cheque.err.old'
  if (d > 180) return 'cheque.err.far'
  return null
}

/** What the row should say about the date: overdue / today / in n days, and how urgent it is. */
export function dateState(ch: Pick<Cheque, 'status' | 'days'>): { key: string; n: number; tone: 'red' | 'amber' | 'blue' | 'grey' } {
  if (ch.status !== 'in_hand') return { key: `cheque.status.${ch.status}`, n: 0, tone: ch.status === 'bounced' ? 'red' : 'grey' }
  if (ch.days < -80) return { key: 'cheque.d.expiring', n: -ch.days, tone: 'red' }
  if (ch.days < 0) return { key: 'cheque.d.overdue', n: -ch.days, tone: 'red' }
  if (ch.days === 0) return { key: 'cheque.d.today', n: 0, tone: 'red' }
  if (ch.days <= 2) return { key: 'cheque.d.soon', n: ch.days, tone: 'amber' }
  return { key: 'cheque.d.later', n: ch.days, tone: 'blue' }
}

export type ChequeTab = 'due' | 'upcoming' | 'deposited' | 'bounced' | 'cleared'
/** Which tab a cheque belongs to. Returned cheques show with bounced (both went back to the shop). */
export function tabOf(ch: Pick<Cheque, 'status' | 'days'>): ChequeTab {
  if (ch.status === 'in_hand') return ch.days <= 0 ? 'due' : 'upcoming'
  if (ch.status === 'deposited') return 'deposited'
  if (ch.status === 'cleared') return 'cleared'
  return 'bounced'
}

/** Banks this shop paid with before (most used first), then the common list, no repeats. */
export function bankChoices(cheques: Pick<Cheque, 'shop_id' | 'bank'>[], shopId: string | null | undefined) {
  const count = new Map<string, number>()
  for (const c of cheques) if (c.shop_id === shopId) count.set(c.bank, (count.get(c.bank) ?? 0) + 1)
  const own = [...count].sort((a, b) => b[1] - a[1]).map(([b]) => b)
  return { own, all: [...own, ...COMMON_BANKS.filter((b) => !own.some((o) => o.toLowerCase() === b.toLowerCase()))] }
}

export const CHEQUE_KEYS = ['cheques', 'ledger', 'credit-status', 'khata-list', 'khata-open', 'counter-sales']
export const useCheques = (refetch = false) => useQuery({
  queryKey: ['cheques'],
  queryFn: () => must<Cheque[]>(supabase.rpc('cheques_list')),
  refetchInterval: refetch ? 120_000 : false,
  staleTime: 30_000,
})
