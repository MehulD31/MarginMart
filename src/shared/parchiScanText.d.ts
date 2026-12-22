export interface ScanBatchRow { day: string; vehicle?: string | null; trip_note?: string | null; pages: number; slips: number; total_paise: number; cash_paise?: number; online_paise?: number; credit_paise?: number; cheque_paise?: number; matched: number; edited: number; extra_bills?: { number?: string; shop?: string; total_paise?: number }[] | null }
export interface ScanSlipRow { status: 'match' | 'amount' | 'missing' | 'unread'; outcome?: 'matched' | 'corrected' | 'made' | null; shop_text?: string | null; shop_roman?: string | null; total_paise?: number | null; bill_no?: string | null
  bill_number?: string | null; bill_total_paise?: number | null }
export function scanSummaryText(batch: ScanBatchRow, slips: ScanSlipRow[]): string
