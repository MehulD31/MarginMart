// Types for parchiScan.js (plain JS so the Vercel function api/scan-parchi.js can import it too).
export interface ScanLine { item: string; qty: number | null; unit: string | null; rate: number | null; amount: number | null; doubt: boolean; variantId?: string | null }
export interface ScanFlag { code: string; line?: number; msg: string; suggest?: number }
export interface ScanSlip {
  billNo: string | null; date: string | null; paidAmount: number | null; balance: number | null; payment: 'cash' | 'online' | 'credit' | 'cheque' | 'mixed' | null
  shop: string; shopRoman: string | null; items: ScanLine[]; total: number | null; paid: 'paid' | 'unpaid' | 'part' | null; note: string | null; doubt: string[]
  flags: ScanFlag[]; alt?: { payment?: 'cash' | 'online' | 'credit' | null; shop?: string; billNo?: string | null; paidAmount?: number | null; total?: number | null; lines?: number; items?: Record<number, { qty?: number | null; rate?: number | null; amount?: number | null }> } | null; fromB?: boolean
}
export type ScanBill = { id: string; number: string; shop: string; total_paise: number; shop_id?: string | null }
export function num(v: unknown): number | null
export function cleanSlip(raw: unknown): Omit<ScanSlip, 'flags' | 'alt'>
export function checkSlip(s: Omit<ScanSlip, 'flags' | 'alt'>): ScanFlag[]
export function lineSum(s: Pick<ScanSlip, 'items'>): number | null
export function nameScore(a: string, b: string): number
export function mergeReadings(a: unknown[] | undefined, b: unknown[] | undefined): { slips: ScanSlip[]; notes: string[] }
export function confidence(slip: Pick<ScanSlip, 'flags'>): 'ok' | 'check' | 'bad'
export function matchBills<T extends ScanBill>(slips: (Pick<ScanSlip, 'shop' | 'total'> & { shopRoman?: string | null; shopId?: string | null })[], bills: T[]): {
  rows: { status: 'match' | 'amount' | 'missing' | 'unread'; bill: T | null }[]; extra: T[] }
export interface ReaderInfo { reader: 'a' | 'b'; ok: boolean; model?: string; ms?: number; status?: number; error?: string; tries: number }
export function readPage(post: (reader: 'a' | 'b', image: string) => Promise<{ status: number; json: Record<string, unknown> & { data?: { slips?: unknown[]; unreadable?: unknown[]; page_total?: unknown }; model?: string; ms?: number; error?: string } }>, image: string,
  opts?: { delays?: number[]; wait?: (ms: number) => Promise<void>; onStatus?: (msg: string) => void }): Promise<{
  slips: ScanSlip[]; notes: string[]; readers: ReaderInfo[]; unreadable: string[]; page_total: number | null }>
export function usualRates(slips: Pick<ScanSlip, 'items'>[]): Map<string, { rate: number; n: number; share: number }>
export function rateFlags(slip: Pick<ScanSlip, 'items'>, usual: Map<string, { rate: number; n: number; share: number }>): ScanFlag[]
export type PaySplit = { mode: 'cash' | 'online' | 'credit' | 'cheque' | 'mixed'; cash: number; online: number; credit: number; cheque: number }
export function paySplit(s: Pick<ScanSlip, 'total' | 'paidAmount' | 'balance' | 'paid' | 'payment'>): PaySplit
export function dayPay(slips: Pick<ScanSlip, 'total' | 'paidAmount' | 'balance' | 'paid' | 'payment'>[]): { cash: number; online: number; credit: number; cheque: number; bills: { cash: number; online: number; credit: number; cheque: number } }
export function paidBal(total: number | null, paid: number | null, balance: number | null): { paidAmount: number | null; balance: number | null }
