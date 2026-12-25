export interface SearchableShop { name?: string | null; owner_name?: string | null; locality?: string | null; code?: string | null; address?: string | null; phone?: string | null }
export const skeleton: (w: string) => string
export function distance(a: string, b: string, max: number): number
export function wordLike(q: string, w: string): boolean
export function shopRank(shop: SearchableShop, q: string): number
export function searchShops<T>(items: T[], q: string, opts?: { get?: (x: T) => SearchableShop; limit?: number; keepOrder?: boolean }): T[]
