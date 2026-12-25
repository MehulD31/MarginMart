import { useQuery } from '@tanstack/react-query'
import { supabase } from './supabase'

export interface Route { id: string; name: string; visit_days: number[]; active: boolean }
export interface Vehicle { id: string; name: string; reg_no: string | null; capacity_cases: number; active: boolean }
export interface Pack {
  id: string; brand_id: string; name_en: string; name_hi: string | null; units_per_case: number
  mrp_paise: number; hsn: string | null; gst_rate_bp: number; cess_rate_bp: number
  is_returnable: boolean; sort: number; active: boolean; source_name: string | null
}
export interface Variant {
  id: string; pack_id: string; flavour_en: string; flavour_hi: string | null
  image_path: string | null; sort: number; active: boolean
}
export interface PriceList {
  id: string; name: string; effective_from: string; price_includes_gst: boolean
  status: 'draft' | 'active' | 'archived'; activated_at: string | null; created_at: string
}
export interface PriceListItem {
  id: string; price_list_id: string; pack_id: string; trade_price_paise: number
  scheme_value_paise: number; scheme_type: 'net_rate' | 'bogo_on_mrp'; net_rate_paise: number; remarks: string | null
}
export interface Shop {
  id: string; code: string | null; name: string; owner_name: string | null; phone: string | null
  alt_phone: string | null; address: string | null; gstin: string | null; route_id: string; stop_seq: number
  credit_limit_paise: number; credit_days: number; active: boolean
  locality: string | null; lat: number | null; lng: number | null; channel: string | null; sub_channel: string | null
  outlet_type: string | null; has_cooler: boolean | null; cooler: string | null; visit_freq: string | null
}

/** Google Maps directions to a shop: GPS when known, else the address text. */
export const mapsUrl = (s: { lat?: number | null; lng?: number | null; address?: string | null; name?: string }) =>
  s.lat != null && s.lng != null
    ? `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}`
    : s.address ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${s.name ?? ''} ${s.address}`.trim())}` : null

/** Throws the Supabase error so React Query / errorMessage can show it. */
export async function must<T>(p: PromiseLike<{ data: unknown; error: unknown }>): Promise<T> {
  const { data, error } = await p
  if (error) throw error
  return data as T
}

export { mustAll } from './paged'
export const useRoutes = () => useQuery({
  queryKey: ['route'],
  queryFn: () => must<Route[]>(supabase.from('route').select('*').order('name')),
})
export const useVehicles = () => useQuery({
  queryKey: ['vehicle'],
  queryFn: () => must<Vehicle[]>(supabase.from('vehicle').select('*').order('name')),
})
export const usePacks = () => useQuery({
  queryKey: ['pack'],
  queryFn: () => must<Pack[]>(supabase.from('pack').select('*').order('sort').order('name_en')),
})
export const useVariants = () => useQuery({
  queryKey: ['variant'],
  queryFn: () => must<Variant[]>(supabase.from('variant').select('*').order('sort').order('flavour_en')),
})

export interface Stock { variant_id: string; on_hand: number; low_threshold: number; avg_cost_paise: number; updated_at: string }
/** Warehouse stock per flavour, in cases. Flavours never stocked have no row (treat as 0). */
// Costs are admin-only in the database (owner, 13 Nov 2026): other logins can't read stock.avg_cost_paise, so they get 0.
export const useStock = () => useQuery({
  queryKey: ['stock'],
  queryFn: async () => {
    const rows = await must<Omit<Stock, 'avg_cost_paise'>[]>(supabase.from('stock').select('variant_id,on_hand,low_threshold,updated_at'))
    const { data: costs } = await supabase.rpc('admin_stock_costs')
    const cost = new Map(((costs ?? []) as { variant_id: string; avg_cost_paise: number }[]).map((c) => [c.variant_id, Number(c.avg_cost_paise)]))
    return rows.map((r) => ({ ...r, avg_cost_paise: cost.get(r.variant_id) ?? 0 })) as Stock[]
  },
})

const SETTINGS_COLS = 'id,loading_paise_per_case,cash_discount_paise,on_time_pct,default_margin_paise,truck_capacity,trips_per_day,working_days,on_season_months,planned_cases_off,planned_cases_on,slabs,updated_at,spend_line,reorder_lead_days,reorder_cycle_days'
/** Business settings; salaries/fixed costs only for admins (others get an empty list). */
export async function loadBusinessSettings<T>(): Promise<T> {
  const s = await must<Record<string, unknown>>(supabase.from('business_settings').select(SETTINGS_COLS).eq('id', 1).single())
  const { data: fixed } = await supabase.rpc('admin_fixed_costs')
  return { ...s, fixed_costs: Array.isArray(fixed) ? fixed : [] } as T
}
/** Low when at or below its threshold (only if a threshold is set), or below zero. */
export const isLowStock = (s: Pick<Stock, 'on_hand' | 'low_threshold'>) => s.on_hand < 0 || (s.low_threshold > 0 && s.on_hand <= s.low_threshold)
/** Bought items only (never the whole catalogue): selling speed, days of stock left, and whether it is low.
 *  Low = below zero, or it sells and runs out within 3 days / is at its alert level. */
export interface StockWatch { variant_id: string; on_hand: number; low_threshold: number; per_day: number; days_left: number | null; low: boolean }
export const useStockWatch = () => useQuery({
  queryKey: ['stock', 'watch'],
  queryFn: () => must<StockWatch[]>(supabase.rpc('stock_watch')),
  refetchInterval: 120_000,
})
export const lowIds = (w?: StockWatch[]) => new Set((w ?? []).filter((x) => x.low).map((x) => x.variant_id))

export const imageUrl = (path: string | null) =>
  path ? supabase.storage.from('product-images').getPublicUrl(path).data.publicUrl : null

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const
