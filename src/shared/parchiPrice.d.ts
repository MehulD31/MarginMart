import type { ScanFlag, ScanSlip } from './parchiScan.js'
export interface PriceRow { variant_id?: string; label: string; trade_paise: number; units?: number }
export const BAND: { below: number; above: number }
export function candidates(text: string, catalog: PriceRow[]): PriceRow[]
export function checkRate(text: string, rate: number | null | undefined, catalog: PriceRow[]): { ok: boolean; known: boolean; suggest?: number; others?: number[]; label?: string }
export function priceFlags(slip: Pick<ScanSlip, 'items'>, catalog: PriceRow[], okLines?: number[]): (ScanFlag & { suggest: number; others: number[] })[]
